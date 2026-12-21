//! Double-click is a single, reviewed gesture on a selected list item, with no generic click count.
use super::{at_point, check_target, focus, pack, unmodified};
use crate::windows::{
    Error,
    controller::Permit,
    frame::Proof,
    message,
    target::{Target, class},
};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    UI::WindowsAndMessaging::*,
};

pub(in crate::windows) fn list_style(style: i32, class_style: u32) -> bool {
    let excluded = LBS_COMBOBOX
        | LBS_MULTIPLESEL
        | LBS_EXTENDEDSEL
        | LBS_MULTICOLUMN
        | LBS_OWNERDRAWFIXED
        | LBS_OWNERDRAWVARIABLE
        | LBS_NODATA
        | LBS_NOSEL
        | LBS_NOREDRAW;
    class_style & CS_DBLCLKS != 0
        && style as u32 & WS_CHILD != 0
        && style & LBS_NOTIFY != 0
        && style & excluded == 0
}

#[derive(PartialEq, Eq)]
struct SelectedRow {
    hwnd: HWND,
    parent: HWND,
    id: i32,
    point: isize,
    index: usize,
    bounds: [i32; 4],
}

impl SelectedRow {
    fn read(target: &Target, proof: &Proof, x: u32, y: u32) -> Result<Self, Error> {
        let (hwnd, local, _) = at_point(target, proof, x, y)?;
        if hwnd == target.root()
            || hwnd.addr() != proof.focus
            || !class(hwnd)?.eq_ignore_ascii_case("ListBox")
            // SAFETY: The selected control is queried only for its class and window style values.
            || unsafe {
                IsWindowUnicode(hwnd) == 0
                    || !list_style(
                        GetWindowLongW(hwnd, GWL_STYLE),
                        GetClassLongW(hwnd, GCL_STYLE),
                    )
            }
        {
            return Err(Error::Blocked);
        }
        // SAFETY: GetParent returns a borrowed handle checked below.
        let parent = unsafe { GetParent(hwnd) };
        // SAFETY: GetDlgCtrlID reads an integer ID without dereferencing the HWND.
        let id = unsafe { GetDlgCtrlID(hwnd) };
        if !target.owns(parent) || focus(target)?.hwndFocus != hwnd {
            return Err(Error::Focus);
        }
        // LB_ITEMFROMPOINT 在末行下方的空白也可能返回最近一行。高位须为零，
        // 再要求局部点位于真实行框内，并和单选索引相同。全程不读取列表文字。
        let point = pack(local)?;
        let index = message(hwnd, LB_ITEMFROMPOINT, 0, point)?;
        if index > usize::from(u16::MAX) || message(hwnd, LB_GETCURSEL, 0, 0)? != index {
            return Err(Error::Blocked);
        }
        let mut rect = RECT::default();
        if message(
            hwnd,
            LB_GETITEMRECT,
            index,
            (&raw mut rect).expose_provenance() as isize,
        )? as i32
            <= 0
            || !(rect.left..rect.right).contains(&local.x)
            || !(rect.top..rect.bottom).contains(&local.y)
        {
            return Err(Error::Blocked);
        }
        let row = Self {
            hwnd,
            parent,
            id,
            index,
            point,
            bounds: [rect.left, rect.top, rect.right, rect.bottom],
        };
        // 查询控件期间，目标程序仍可能移动、替换控件或将焦点交给其他字段。
        let (hit, current, _) = at_point(target, proof, x, y)?;
        if hit != hwnd
            || pack(current)? != point
            || !row.same_receiver(target)
            || focus(target)?.hwndFocus != hwnd
        {
            return Err(Error::Stale);
        }
        Ok(row)
    }

    fn same_receiver(&self, target: &Target) -> bool {
        target.owns(self.hwnd)
            && target.owns(self.parent)
            // SAFETY: Compare opaque parent and integer control IDs on the same verified window.
            && unsafe { GetParent(self.hwnd) == self.parent && GetDlgCtrlID(self.hwnd) == self.id }
            && class(self.hwnd).is_ok_and(|c| c.eq_ignore_ascii_case("ListBox"))
    }

    fn press(&self, target: &Target, second: bool) -> Result<(), Error> {
        let kind = if second {
            WM_LBUTTONDBLCLK
        } else {
            WM_LBUTTONDOWN
        };
        let down = message(self.hwnd, kind, 1, self.point);
        // 消息超时也不能证明按下未到达。此处只向仍属同一窗口的原控件配对释放，
        // 不重新寻找接收者，也不会因为首击期间撤销而留下未释放的按下。
        if !self.same_receiver(target) {
            return Err(Error::PartialClick);
        }
        message(self.hwnd, WM_LBUTTONUP, 0, self.point)?;
        down.map(|_| ())
    }
}

pub(super) fn dispatch(
    target: &Target,
    permit: &Permit,
    proof: &Proof,
    x: u32,
    y: u32,
) -> Result<(), Error> {
    let first = SelectedRow::read(target, proof, x, y)?;
    unmodified()?;
    check_target(target, permit, proof, first.hwnd)?;
    let gesture = || {
        first.press(target, false)?;
        // 首击已提交，不允许自动激活、重试或改投新控件。再次核对批准的原始画面和同一行。
        proof.recheck(target, permit)?;
        if SelectedRow::read(target, proof, x, y)? != first {
            return Err(Error::Stale);
        }
        unmodified()?;
        check_target(target, permit, proof, first.hwnd)?;
        first.press(target, true)
    };
    gesture().map_err(|_| Error::PartialClick)
}
