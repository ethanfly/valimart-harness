use super::{
    Action, Error,
    controller::Permit,
    forbidden_char,
    frame::{Area, Proof},
    message,
    target::{Target, class, enumerate, visible},
};
use crate::Key;
use windows_sys::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::{ClientToScreen, ScreenToClient},
    UI::{
        Controls::{EM_GETPASSWORDCHAR, EM_GETSEL, EM_REPLACESEL},
        Input::KeyboardAndMouse::*,
        WindowsAndMessaging::*,
    },
};

mod double_click;

pub(super) fn validate(action: &Action, (width, height): (u32, u32)) -> Result<(), Error> {
    match action {
        Action::Click { x, y }
        | Action::DoubleClick { x, y }
        | Action::Scroll { x, y, .. }
        | Action::ScrollX { x, y, .. }
            if *x >= width || *y >= height =>
        {
            Err(Error::Invalid)
        }
        Action::Scroll { steps, .. } | Action::ScrollX { steps, .. }
            if !(1..=5).contains(&steps.unsigned_abs()) =>
        {
            Err(Error::Invalid)
        }
        Action::Text(s)
            if s.is_empty()
                || s.len() > 1024
                || s.chars().count() > 256
                || s.chars().any(forbidden_char) =>
        {
            Err(Error::Invalid)
        }
        _ => Ok(()),
    }
}

pub(super) fn map_pixel(v: u32, scaled: u32, actual: u32) -> i32 {
    ((2 * v + 1) * actual / (2 * scaled)) as i32
}

fn safe_edit(hwnd: HWND) -> Result<(), Error> {
    // SAFETY: GWL_STYLE reads an integer from an opaque window handle.
    if unsafe { GetWindowLongW(hwnd, GWL_STYLE) & ES_PASSWORD != 0 }
        || message(hwnd, EM_GETPASSWORDCHAR, 0, 0)? != 0
    {
        return Err(Error::Blocked);
    }
    Ok(())
}

#[derive(PartialEq, Eq)]
pub(super) struct Caret {
    pub(super) left: u32,
    pub(super) top: u32,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) position: u16,
}

fn caret(info: &GUITHREADINFO, area: &Area) -> Option<Caret> {
    let h = info.hwndCaret;
    if h.is_null()
        || h != info.hwndFocus
        || info.flags & GUI_CARETBLINKING == 0
        || !class(h).ok()?.eq_ignore_ascii_case("Edit")
        || !visible(h)
    {
        return None;
    }
    let r = info.rcCaret;
    let width = r.right.checked_sub(r.left)?;
    let height = r.bottom.checked_sub(r.top)?;
    if !(1..=3).contains(&width) || !(1..=64).contains(&height) {
        return None;
    }
    let selection = message(h, EM_GETSEL, 0, 0).ok()?;
    let position = selection as u16;
    if position == u16::MAX || selection >> 16 != usize::from(position) {
        return None;
    }
    let mut origin = POINT {
        x: r.left,
        y: r.top,
    };
    // SAFETY: origin is a live POINT belonging to this stack frame.
    if unsafe { ClientToScreen(h, &mut origin) } == 0 {
        return None;
    }
    let left = u32::try_from(origin.x.checked_sub(area.x)?).ok()?;
    let top = u32::try_from(origin.y.checked_sub(area.y)?).ok()?;
    let (width, height) = (width as u32, height as u32);
    if left + width > area.width || top + height > area.height {
        return None;
    }
    Some(Caret {
        left,
        top,
        width,
        height,
        position,
    })
}

fn focus(target: &Target) -> Result<GUITHREADINFO, Error> {
    let mut info = GUITHREADINFO {
        cbSize: size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    // SAFETY: info is a correctly sized GUITHREADINFO for the target thread.
    if unsafe { GetGUIThreadInfo(target.thread(), &mut info) } == 0
        || info.flags & !GUI_CARETBLINKING != 0
        || !info.hwndCapture.is_null()
        || !info.hwndMenuOwner.is_null()
        || !info.hwndMoveSize.is_null()
        || (!info.hwndFocus.is_null() && !target.owns(info.hwndFocus))
    {
        return Err(Error::Focus);
    }
    Ok(info)
}

pub(super) fn inspect(target: &Target, area: &Area) -> Result<(usize, Option<Caret>), Error> {
    let mut edits = 0;
    for child in enumerate(Some(target.root()))? {
        let hwnd = std::ptr::without_provenance_mut(child);
        // SAFETY: IsWindowVisible accepts an opaque child handle returned by enumeration.
        if unsafe { IsWindowVisible(hwnd) } == 0 {
            continue;
        }
        if !target.owns(hwnd) {
            return Err(Error::Blocked);
        }
        let name = class(hwnd)?.to_ascii_lowercase();
        if name.contains("password") {
            return Err(Error::Blocked);
        }
        if name == "edit" || name.starts_with("richedit") {
            edits += 1;
            if edits > 32 {
                return Err(Error::Blocked);
            }
            safe_edit(hwnd)?;
        }
    }
    let info = focus(target)?;
    Ok((info.hwndFocus.addr(), caret(&info, area)))
}

fn edit(target: &Target, proof: &Proof) -> Result<HWND, Error> {
    let hwnd: HWND = std::ptr::without_provenance_mut(proof.focus);
    if hwnd.is_null()
        || !target.owns(hwnd)
        || hwnd == target.root()
        || !visible(hwnd)
        || !class(hwnd)?.eq_ignore_ascii_case("Edit")
        // SAFETY: These read-only queries take an HWND and a documented style index.
        || unsafe {
            IsWindowUnicode(hwnd) == 0 || GetWindowLongW(hwnd, GWL_STYLE) & ES_READONLY != 0
        }
    {
        return Err(Error::Blocked);
    }
    safe_edit(hwnd)?;
    if focus(target)?.hwndFocus.addr() != proof.focus {
        return Err(Error::Focus);
    }
    Ok(hwnd)
}

fn pack(p: POINT) -> Result<isize, Error> {
    let x = i16::try_from(p.x).map_err(|_| Error::Invalid)?;
    let y = i16::try_from(p.y).map_err(|_| Error::Invalid)?;
    Ok((i32::from(y) << 16 | i32::from(x as u16)) as isize)
}

fn at_point(target: &Target, proof: &Proof, x: u32, y: u32) -> Result<(HWND, POINT, POINT), Error> {
    let area = &proof.area;
    let screen = POINT {
        x: area.x + map_pixel(x, proof.size.0, area.width),
        y: area.y + map_pixel(y, proof.size.1, area.height),
    };
    let mut hwnd = target.root();
    for _ in 0..32 {
        let mut local = screen;
        // SAFETY: local is a writable copy of the checked screen point.
        if !target.owns(hwnd) || !visible(hwnd) || unsafe { ScreenToClient(hwnd, &mut local) } == 0
        {
            return Err(Error::Blocked);
        }
        // SAFETY: The client point is passed by value and the returned handle is checked on the next iteration.
        let next = unsafe { ChildWindowFromPointEx(hwnd, local, CWP_SKIPINVISIBLE) };
        if next == hwnd {
            let kind = class(hwnd)?.to_ascii_lowercase();
            if kind == "edit" || kind.starts_with("richedit") {
                safe_edit(hwnd)?
            }
            return Ok((hwnd, local, screen));
        }
        if next.is_null() {
            return Err(Error::Invalid);
        }
        hwnd = next;
    }
    Err(Error::Blocked)
}

fn key_value(key: Key) -> u16 {
    match key {
        Key::Left => VK_LEFT,
        Key::Right => VK_RIGHT,
        Key::Up => VK_UP,
        Key::Down => VK_DOWN,
        Key::Home => VK_HOME,
        Key::End => VK_END,
        Key::PageUp => VK_PRIOR,
        Key::PageDown => VK_NEXT,
        Key::Backspace => VK_BACK,
        Key::Delete => VK_DELETE,
    }
}

fn check_target(target: &Target, permit: &Permit, proof: &Proof, hwnd: HWND) -> Result<(), Error> {
    if !target.owns(hwnd) || !visible(hwnd) || proof.area != Area::read(target)? {
        return Err(Error::Stale);
    }
    target.foreground()?;
    proof.fresh()?;
    permit.check()
}

fn unmodified() -> Result<(), Error> {
    if [
        VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON,
    ]
    .into_iter()
    // SAFETY: Only the listed virtual-key codes are queried, without pointer arguments.
    .any(|key| unsafe { GetAsyncKeyState(i32::from(key)) } < 0)
    {
        return Err(Error::Focus);
    }
    Ok(())
}

pub(super) fn dispatch(
    target: &Target,
    permit: &Permit,
    proof: &Proof,
    action: Action,
) -> Result<(), Error> {
    let check = |hwnd: HWND| check_target(target, permit, proof, hwnd);
    // No system-wide input injection. A message can only reach the selected
    // target or a verified same-thread child. Approval never enables a shortcut.
    unmodified()?;
    match action {
        Action::DoubleClick { x, y } => return double_click::dispatch(target, permit, proof, x, y),
        Action::Click { x, y } => {
            let (hwnd, point, _) = at_point(target, proof, x, y)?;
            let point = pack(point)?;
            check(hwnd)?;
            message(hwnd, WM_LBUTTONDOWN, 1, point)?;
            // Complete only this press in the original control. Never find another receiver.
            if !target.owns(hwnd) {
                return Err(Error::Stale);
            }
            message(hwnd, WM_LBUTTONUP, 0, point)?;
        }
        Action::Scroll { x, y, steps } | Action::ScrollX { x, y, steps } => {
            let (hwnd, _, screen) = at_point(target, proof, x, y)?;
            let wheel = if matches!(action, Action::ScrollX { .. }) {
                WM_MOUSEHWHEEL
            } else {
                WM_MOUSEWHEEL
            };
            let amount = (steps * WHEEL_DELTA as i32) as u16;
            check(hwnd)?;
            message(hwnd, wheel, usize::from(amount) << 16, pack(screen)?)?;
        }
        Action::Text(s) => {
            let buffer: Vec<_> = s.encode_utf16().chain([0]).collect();
            let hwnd = edit(target, proof)?;
            check(hwnd)?;
            message(
                hwnd,
                EM_REPLACESEL,
                1,
                buffer.as_ptr().expose_provenance() as isize,
            )?;
        }
        Action::Key(key) => {
            let hwnd = edit(target, proof)?;
            check(hwnd)?;
            let vk = key_value(key) as usize;
            if key == Key::Backspace {
                message(hwnd, WM_CHAR, vk, 1)?;
            } else {
                message(hwnd, WM_KEYDOWN, vk, 1)?;
                if !target.owns(hwnd) {
                    return Err(Error::Stale);
                }
                message(hwnd, WM_KEYUP, vk, 0xc000_0001u32 as i32 as isize)?;
            }
        }
    }
    Ok(())
}
