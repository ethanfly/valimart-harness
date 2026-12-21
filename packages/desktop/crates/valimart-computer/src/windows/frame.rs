use super::{
    Error, Snapshot,
    controller::Permit,
    input::{self, Caret},
    target::Target,
};
use image::{
    ImageBuffer, ImageEncoder, RgbImage, Rgba, buffer::ConvertBuffer, codecs::png::PngEncoder,
    imageops,
};
use sha2::{Digest, Sha256};
use std::{
    ptr::null_mut,
    time::{Duration, Instant},
};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::*,
    UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::GetClientRect},
};

const MAX_EDGE: u32 = 1280;
const MAX_PIXELS: u32 = 10_000_000;

#[derive(PartialEq, Eq)]
pub(super) struct Area {
    pub(super) x: i32,
    pub(super) y: i32,
    pub(super) width: u32,
    pub(super) height: u32,
    dpi: u32,
}

impl Area {
    pub(super) fn read(target: &Target) -> Result<Self, Error> {
        let root = target.root();
        let mut rect = RECT::default();
        let mut origin = POINT::default();
        // SAFETY: The window handle is opaque. A failed query returns zero.
        let dpi = unsafe { GetDpiForWindow(root) };
        if dpi == 0
            // SAFETY: The local RECT and POINT outputs live through the synchronous calls.
            || unsafe {
                GetClientRect(root, &mut rect) == 0 || ClientToScreen(root, &mut origin) == 0
            }
            || !(1..=8192).contains(&rect.right)
            || !(1..=8192).contains(&rect.bottom)
            || rect.right as u32 * rect.bottom as u32 > MAX_PIXELS
        {
            return Err(Error::Unavailable);
        }
        let x = origin.x;
        let y = origin.y;
        let bounds = RECT {
            left: x,
            top: y,
            right: x.checked_add(rect.right).ok_or(Error::Blocked)?,
            bottom: y.checked_add(rect.bottom).ok_or(Error::Blocked)?,
        };
        // SAFETY: bounds is a fully initialized RECT, borrowed only for this call.
        let monitor = unsafe { MonitorFromRect(&bounds, MONITOR_DEFAULTTONULL) };
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if monitor.is_null()
            // SAFETY: cbSize matches the writable MONITORINFO provided here.
            || unsafe { GetMonitorInfoW(monitor, &mut info) } == 0
            || x < info.rcMonitor.left
            || y < info.rcMonitor.top
            || bounds.right > info.rcMonitor.right
            || bounds.bottom > info.rcMonitor.bottom
        {
            return Err(Error::Blocked);
        }
        target.uncovered(bounds)?;
        Ok(Self {
            x,
            y,
            width: rect.right as u32,
            height: rect.bottom as u32,
            dpi,
        })
    }
}

struct Surface {
    root: HWND,
    source: HDC,
    memory: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
}

impl Drop for Surface {
    fn drop(&mut self) {
        // SAFETY: Each non-null resource is owned by this surface. Restore the old selection before destroying the bitmap and DCs.
        unsafe {
            if !self.old.is_null() {
                SelectObject(self.memory, self.old);
            }
            if !self.bitmap.is_null() {
                DeleteObject(self.bitmap);
            }
            if !self.memory.is_null() {
                DeleteDC(self.memory);
            }
            if !self.source.is_null() {
                ReleaseDC(self.root, self.source);
            }
        }
    }
}

fn pixels<T>(
    root: HWND,
    area: &Area,
    consume: impl FnOnce(&[u8]) -> Result<T, Error>,
) -> Result<T, Error> {
    if root.is_null() {
        return Err(Error::Blocked);
    }
    // 只获取窗口客户区的 DC。不能用桌面 DC 兜底，否则遮挡时可能带出另一窗口。
    let mut surface = Surface {
        root,
        // SAFETY: DCX_CACHE does not need a region. Surface releases this DC with its root.
        source: unsafe { GetDCEx(root, null_mut(), DCX_CACHE) },
        memory: null_mut(),
        bitmap: null_mut(),
        old: null_mut(),
    };
    if surface.source.is_null() {
        return Err(Error::Unavailable);
    }
    // SAFETY: The source DC is live and the result is owned by Surface.
    surface.memory = unsafe { CreateCompatibleDC(surface.source) };
    if surface.memory.is_null() {
        return Err(Error::Unavailable);
    }
    let width = area.width as i32;
    let height = area.height as i32;
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = null_mut();
    // SAFETY: The bounded 32-bpp DIB header needs no palette. bits receives the address owned by the bitmap.
    surface.bitmap = unsafe {
        CreateDIBSection(
            surface.source,
            &info,
            DIB_RGB_COLORS,
            &mut bits,
            null_mut(),
            0,
        )
    };
    if surface.bitmap.is_null() || bits.is_null() {
        return Err(Error::Unavailable);
    }
    // SAFETY: The memory DC and DIB belong to this surface on the same thread.
    surface.old = unsafe { SelectObject(surface.memory, surface.bitmap) };
    if surface.old.is_null()
        // SAFETY: Both DCs remain live. The destination DIB matches the checked extent.
        || unsafe {
            BitBlt(
                surface.memory,
                0,
                0,
                width,
                height,
                surface.source,
                0,
                0,
                SRCCOPY,
            ) == 0
                || GdiFlush() == 0
        }
    {
        return Err(Error::Unavailable);
    }
    // The DIB is 32bpp top-down. Dimensions are checked above and the bitmap
    // stays alive through `consume`. GdiFlush completed, and the private memory DC
    // has no other drawing commands or readers. Do not duplicate a full 4K frame.
    let size = (area.width * area.height * 4) as usize;
    // SAFETY: The bounded contiguous top-down DIB above is uniquely borrowed until consume returns.
    let rgba = unsafe { std::slice::from_raw_parts_mut(bits.cast::<u8>(), size) };
    let mut empty = true;
    for p in rgba.as_chunks_mut::<4>().0 {
        empty &= p[0] | p[1] | p[2] == 0;
        p.swap(0, 2);
        p[3] = 255;
    }
    if empty {
        return Err(Error::Unavailable);
    }
    consume(rgba)
}

pub(super) struct Proof {
    pub(super) id: String,
    pub(super) size: (u32, u32),
    pub(super) area: Area,
    pub(super) focus: usize,
    caret: Option<Caret>,
    digest: [u8; 32],
    created: Instant,
}

pub(super) fn digest(rgba: &[u8], stride: u32, caret: Option<&Caret>) -> [u8; 32] {
    // 实测标准 Edit 插入光标闪烁会使 1×12 像素黑白互换，导致原图被误判为过期。
    // 仅把系统报告的整个纯黑光标与纯白状态等同，原图不变。局部变化或其他颜色仍比较全图。
    if let Some(c) = caret {
        let row = |y| {
            let offset = (4 * (y * stride + c.left)) as usize;
            offset..offset + 4 * c.width as usize
        };
        let lines = c.top..c.top + c.height;
        if lines.clone().all(|y| {
            rgba[row(y)]
                .as_chunks::<4>()
                .0
                .iter()
                .all(|p| *p == [0, 0, 0, 255])
        }) {
            let mut hash = Sha256::new();
            let mut offset = 0;
            for y in lines {
                let r = row(y);
                hash.update(&rgba[offset..r.start]);
                hash.update(&[255; 12][..r.len()]);
                offset = r.end;
            }
            hash.update(&rgba[offset..]);
            return hash.finalize().into();
        }
    }
    Sha256::digest(rgba).into()
}

struct Frame {
    area: Area,
    focus: usize,
    caret: Option<Caret>,
    digest: [u8; 32],
}

pub(super) fn encode(rgba: &[u8], width: u32, height: u32) -> Result<(u32, u32, Vec<u8>), Error> {
    let source =
        ImageBuffer::<Rgba<u8>, _>::from_raw(width, height, rgba).ok_or(Error::Unavailable)?;
    let edge = width.max(height);
    let image: RgbImage = if edge > MAX_EDGE {
        let scale = |v: u32| ((v * MAX_EDGE + edge / 2) / edge).max(1);
        imageops::thumbnail(&source, scale(width), scale(height)).convert()
    } else {
        source.convert()
    };
    let (width, height) = image.dimensions();
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(
            image.as_raw(),
            width,
            height,
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|_| Error::Unavailable)?;
    Ok((width, height, png))
}

impl Proof {
    fn read<T>(
        target: &Target,
        permit: &Permit,
        consume: impl FnOnce(&[u8], u32, u32) -> Result<T, Error>,
    ) -> Result<(Frame, T), Error> {
        // 首击之后只检查原前台，不能复用激活路径去抢回已被员工切走的窗口。
        permit.check()?;
        target.foreground()?;
        let area = Area::read(target)?;
        let before = input::inspect(target, &area)?;
        permit.check()?;
        target.foreground()?;
        let (digest, result) = pixels(target.root(), &area, |rgba| {
            target.foreground()?;
            if area != Area::read(target)? || before != input::inspect(target, &area)? {
                return Err(Error::Stale);
            }
            permit.check()?;
            let hash = digest(rgba, area.width, before.1.as_ref());
            permit.check()?;
            Ok((hash, consume(rgba, area.width, area.height)?))
        })?;
        Ok((
            Frame {
                area,
                focus: before.0,
                caret: before.1,
                digest,
            },
            result,
        ))
    }

    pub(super) fn capture(target: &Target, permit: &Permit) -> Result<(Snapshot, Self), Error> {
        target.activate(permit)?;
        let (
            Frame {
                area,
                focus,
                caret,
                digest,
            },
            (width, height, png),
        ) = Self::read(target, permit, encode)?;
        let id = Uuid::new_v4().to_string();
        let snapshot = Snapshot {
            id: id.clone(),
            width,
            height,
            png,
        };
        let proof = Self {
            id,
            size: (width, height),
            area,
            focus,
            caret,
            digest,
            created: Instant::now(),
        };
        Ok((snapshot, proof))
    }

    pub(super) fn verify(&self, target: &Target, permit: &Permit) -> Result<(), Error> {
        self.fresh()?;
        // 截图后用户可能已切换窗口，动作不得抢回焦点。
        target.foreground()?;
        self.recheck(target, permit)
    }

    pub(super) fn fresh(&self) -> Result<(), Error> {
        if self.created.elapsed() > Duration::from_secs(120) {
            return Err(Error::Stale);
        }
        Ok(())
    }

    pub(super) fn recheck(&self, target: &Target, permit: &Permit) -> Result<(), Error> {
        self.fresh()?;
        let (
            Frame {
                area,
                focus,
                caret,
                digest,
            },
            (),
        ) = Self::read(target, permit, |_, _, _| Ok(()))?;
        if area != self.area || focus != self.focus || caret != self.caret || digest != self.digest
        {
            return Err(Error::Stale);
        }
        Ok(())
    }
}
