//! The only FFI boundary of this crate. The controller and public API use safe Rust.
#![allow(unsafe_code)]

use super::{Action, Error, Snapshot, Window};
mod controller;
mod frame;
mod input;
mod target;
pub use controller::{Computer, Grant};

fn forbidden_char(c: char) -> bool {
    c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn message(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    w: usize,
    l: isize,
) -> Result<usize, Error> {
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    let mut reply = 0;
    let flags = SMTO_ABORTIFHUNG | SMTO_BLOCK | SMTO_ERRORONEXIT;
    // SAFETY: The reply slot is live for this synchronous send. Pointer arguments are limited to system-marshalled messages with caller-owned buffers.
    if unsafe { SendMessageTimeoutW(hwnd, msg, w, l, flags, 350, &mut reply) } == 0 {
        Err(Error::Unavailable)
    } else {
        Ok(reply)
    }
}
