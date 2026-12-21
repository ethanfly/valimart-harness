//! Native Windows computer use. Keep the grant on the UI thread and move the controller
//! to a worker for each operation. Dropping the grant permanently revokes that controller.
#![cfg(windows)]

mod windows;
pub use windows::{Computer, Grant};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Window {
    pub id: String,
    pub title: String,
}

#[derive(Clone)]
pub struct Snapshot {
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub png: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Key {
    Left,
    Right,
    Up,
    Down,
    Home,
    End,
    PageUp,
    PageDown,
    Backspace,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    Click {
        x: u32,
        y: u32,
    },
    /// One already selected item in a focused, standard, single-selection Windows list box.
    DoubleClick {
        x: u32,
        y: u32,
    },
    /// One vertical wheel message. Positive steps scroll up.
    Scroll {
        x: u32,
        y: u32,
        steps: i32,
    },
    /// One horizontal wheel message. Positive steps scroll right.
    ScrollX {
        x: u32,
        y: u32,
        steps: i32,
    },
    Text(String),
    Key(Key),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("Computer control is not supported on this platform")]
    Unsupported,
    #[error("Another window operation is in progress")]
    Busy,
    #[error("The window did not respond or could not be captured")]
    Unavailable,
    #[error("Select the window again or request a new screenshot")]
    Stale,
    #[error("The foreground window changed or activation was denied")]
    Focus,
    #[error("This target or control cannot be used")]
    Blocked,
    #[error("The requested input is outside the supported range")]
    Invalid,
    #[error(
        "Part of the double-click may have been sent. Request a new screenshot to check the result."
    )]
    PartialClick,
}
