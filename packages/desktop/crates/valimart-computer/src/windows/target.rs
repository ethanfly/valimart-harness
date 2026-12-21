use super::{Error, Window, controller::Permit, message};
use std::{mem::size_of, ptr::null_mut};
use uuid::Uuid;
use windows_sys::Win32::{
    Foundation::{CloseHandle, FILETIME, HANDLE, HWND, LPARAM, RECT},
    Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute},
    Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_STATISTICS, TokenStatistics},
    System::{StationsAndDesktops::*, Threading::*},
    UI::{HiDpi::*, Input::KeyboardAndMouse::IsWindowEnabled, WindowsAndMessaging::*},
};

pub(super) struct Dpi(DPI_AWARENESS_CONTEXT);

impl Dpi {
    pub(super) fn physical() -> Result<Self, Error> {
        let previous =
            // SAFETY: The OS-defined DPI context applies only to this thread and the guard restores it.
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if previous.is_null() {
            Err(Error::Unavailable)
        } else {
            Ok(Self(previous))
        }
    }
}

impl Drop for Dpi {
    fn drop(&mut self) {
        // SAFETY: The previous context came from the successful call on this thread.
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

pub(super) fn interactive(thread: u32) -> Result<bool, Error> {
    let mut input = 0i32;
    // SAFETY: The desktop handle is borrowed from the OS for this query.
    let desk = unsafe { GetThreadDesktop(thread) };
    if desk.is_null()
        // SAFETY: UOI_IO writes a BOOL to a live, correctly sized buffer.
        || unsafe {
            GetUserObjectInformationW(
                desk,
                UOI_IO,
                (&raw mut input).cast(),
                size_of::<i32>() as u32,
                null_mut(),
            )
        } == 0
    {
        return Err(Error::Blocked);
    }
    Ok(input != 0)
}

pub(super) fn owner(hwnd: HWND) -> Result<(u32, u32), Error> {
    let mut pid = 0;
    // SAFETY: pid is a writable DWORD. The OS checks the opaque window handle.
    let tid = unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
    if pid == 0 || tid == 0 {
        Err(Error::Stale)
    } else {
        Ok((pid, tid))
    }
}

pub(super) fn class(hwnd: HWND) -> Result<String, Error> {
    let mut buf = [0u16; 256];
    // SAFETY: The length is the capacity of the live UTF-16 output buffer.
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) } as usize;
    if n == 0 || n >= buf.len() - 1 {
        return Err(Error::Blocked);
    }
    String::from_utf16(&buf[..n]).map_err(|_| Error::Blocked)
}

pub(super) fn title(hwnd: HWND) -> Result<String, Error> {
    let mut buf = [0u16; 192];
    // SAFETY: The title buffer lives through the call and its capacity includes the terminator.
    let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) } as usize;
    if n == 0 || n >= buf.len() - 1 {
        return Err(Error::Blocked);
    }
    let name = String::from_utf16(&buf[..n]).map_err(|_| Error::Blocked)?;
    if name.trim().is_empty() || name.chars().any(super::forbidden_char) {
        return Err(Error::Blocked);
    }
    Ok(name)
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: Handle uniquely owns a real handle from OpenProcess or OpenProcessToken.
        unsafe { CloseHandle(self.0) };
    }
}

// Only query process identity. No write, input attachment or privilege changes.
fn login(process: HANDLE) -> Result<(i32, u32), Error> {
    let mut token = null_mut();
    // SAFETY: The token output is live and immediately wrapped on success.
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err(Error::Blocked);
    }
    let token = Handle(token);
    let mut info = TOKEN_STATISTICS::default();
    let mut length = 0;
    // SAFETY: TokenStatistics receives an aligned struct of exactly the supplied size.
    if unsafe {
        GetTokenInformation(
            token.0,
            TokenStatistics,
            (&raw mut info).cast(),
            size_of::<TOKEN_STATISTICS>() as u32,
            &mut length,
        )
    } == 0
    {
        return Err(Error::Blocked);
    }
    Ok((
        info.AuthenticationId.HighPart,
        info.AuthenticationId.LowPart,
    ))
}

fn process_start(pid: u32) -> Result<u64, Error> {
    // SAFETY: Only a PID is supplied. Handle takes ownership on success.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return Err(Error::Blocked);
    }
    let process = Handle(process);
    // SAFETY: The current process pseudo-handle is borrowed and never closed.
    if login(process.0)? != login(unsafe { GetCurrentProcess() })? {
        return Err(Error::Blocked);
    }
    let (mut start, mut end, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    // SAFETY: All four FILETIME outputs are distinct and the process guard is live.
    if unsafe { GetProcessTimes(process.0, &mut start, &mut end, &mut kernel, &mut user) } == 0 {
        return Err(Error::Blocked);
    }
    Ok(u64::from(start.dwHighDateTime) << 32 | u64::from(start.dwLowDateTime))
}

pub(super) fn visible(hwnd: HWND) -> bool {
    // SAFETY: These predicates take only an opaque HWND and accept a vanished window.
    unsafe { IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 && IsWindowEnabled(hwnd) != 0 }
}

fn cloaked(hwnd: HWND) -> Result<bool, Error> {
    let mut flags = 0u32;
    // SAFETY: DWMWA_CLOAKED returns a DWORD in the supplied flags buffer.
    let status = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&raw mut flags).cast(),
            size_of::<u32>() as u32,
        )
    };
    if status < 0 {
        Err(Error::Blocked)
    } else {
        Ok(flags != 0)
    }
}

pub(super) fn enumerate(parent: Option<HWND>) -> Result<Vec<usize>, Error> {
    // SAFETY: Only invoked by the synchronous enumerators below with their stack-local list.
    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> i32 {
        // Both Enum* calls below are synchronous and own `list` for the callback's lifetime.
        let list =
            // SAFETY: Each callback has exclusive access until it returns to EnumWindows.
            unsafe { &mut *(std::ptr::with_exposed_provenance_mut::<Vec<usize>>(data as usize)) };
        if list.len() >= 2048 {
            return 0;
        }
        list.push(hwnd.addr());
        1
    }
    let mut list = Vec::new();
    let data = (&raw mut list).expose_provenance() as LPARAM;
    if let Some(hwnd) = parent {
        if hwnd.is_null() {
            return Err(Error::Stale);
        }
        // SAFETY: The callback and its list outlive this synchronous enumeration.
        unsafe { EnumChildWindows(hwnd, Some(collect), data) };
    // SAFETY: The same callback contract applies to the top-level enumeration.
    } else if unsafe { EnumWindows(Some(collect), data) } == 0 {
        return Err(Error::Unavailable);
    }
    if list.len() >= 2048 {
        return Err(Error::Blocked);
    }
    Ok(list)
}

#[derive(Clone)]
pub(super) struct Approval {
    hwnd: usize,
    thread: u32,
}

#[derive(Clone, PartialEq)]
struct Identity {
    root: usize,
    pid: u32,
    thread: u32,
    started: u64,
    title: String,
    class: String,
}

pub(super) struct Candidate {
    pub(super) id: String,
    identity: Identity,
}

impl Candidate {
    pub(super) fn window(&self) -> Window {
        Window {
            id: self.id.clone(),
            title: self.identity.title.clone(),
        }
    }

    pub(super) fn root(&self) -> usize {
        self.identity.root
    }
}

pub(super) struct Target {
    pub(super) approval: Approval,
    identity: Identity,
    allowed: Vec<usize>,
}

impl Approval {
    pub(super) fn current() -> Result<Self, Error> {
        // SAFETY: This returns the current thread ID without dereferencing any pointers.
        if !interactive(unsafe { GetCurrentThreadId() })? {
            return Err(Error::Blocked);
        }
        // SAFETY: Windows returns a borrowed handle, checked below before use.
        let hwnd = unsafe { GetForegroundWindow() };
        let (pid, thread) = owner(hwnd).map_err(|_| Error::Focus)?;
        if pid != std::process::id() || !visible(hwnd) || !interactive(thread)? {
            return Err(Error::Focus);
        }
        Ok(Self {
            hwnd: hwnd.addr(),
            thread,
        })
    }

    /// 完全访问下不要求主程序始终位于前台：优先沿用已验证的主程序窗口，
    /// 否则从本进程的可见顶层窗口里寻找新的锚点。仍只允许本进程窗口作为锚点。
    pub(super) fn full_access(previous: Option<&Approval>) -> Result<Self, Error> {
        if let Some(previous) = previous
            && previous.alive().is_ok()
        {
            return Ok(previous.clone());
        }
        if let Ok(current) = Self::current() {
            return Ok(current);
        }
        // SAFETY: The thread ID is queried without arguments.
        if !interactive(unsafe { GetCurrentThreadId() })? {
            return Err(Error::Blocked);
        }
        for root in enumerate(None)? {
            let hwnd = std::ptr::without_provenance_mut(root);
            let Ok((pid, thread)) = owner(hwnd) else {
                continue;
            };
            if pid != std::process::id()
                || !visible(hwnd)
                || !interactive(thread)?
                // SAFETY: GA_ROOT takes an opaque handle and returns a borrowed handle.
                || unsafe { GetAncestor(hwnd, GA_ROOT) } != hwnd
                // SAFETY: GW_OWNER reads the owner handle without dereferencing application memory.
                || unsafe { !GetWindow(hwnd, GW_OWNER).is_null() }
            {
                continue;
            }
            if class(hwnd).is_ok_and(|name| name == "ConsoleWindowClass") {
                continue;
            }
            return Ok(Self { hwnd: root, thread });
        }
        Err(Error::Focus)
    }

    fn alive(&self) -> Result<(), Error> {
        let hwnd = std::ptr::without_provenance_mut(self.hwnd);
        // SAFETY: The current thread is still running for this query.
        if !interactive(unsafe { GetCurrentThreadId() })?
            || !interactive(self.thread)?
            || owner(hwnd)? != (std::process::id(), self.thread)
            || !visible(hwnd)
        {
            return Err(Error::Focus);
        }
        Ok(())
    }

    fn inspect(&self, hwnd: HWND) -> Result<Identity, Error> {
        let (pid, thread) = owner(hwnd)?;
        if pid == std::process::id()
            || !visible(hwnd)
            // SAFETY: The queries take only opaque handles and documented indices.
            || unsafe {
                GetAncestor(hwnd, GA_ROOT) != hwnd
                    || !GetWindow(hwnd, GW_OWNER).is_null()
                    || IsHungAppWindow(hwnd) != 0
                    || hwnd == GetShellWindow()
                    || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32
                        & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED)
                        != 0
            }
        {
            return Err(Error::Blocked);
        }
        let mut affinity = 0;
        if cloaked(hwnd)?
            // SAFETY: affinity is a writable DWORD and a failed query rejects the window.
            || unsafe { GetWindowDisplayAffinity(hwnd, &mut affinity) } == 0
            || affinity != WDA_NONE
        {
            return Err(Error::Blocked);
        }
        if !interactive(thread)? {
            return Err(Error::Blocked);
        }
        let class = class(hwnd)?;
        if matches!(
            class.as_str(),
            "#32770"
                | "ConsoleWindowClass"
                | "CASCADIA_HOSTING_WINDOW_CLASS"
                | "Credential Dialog Xaml Host"
                | "Shell_TrayWnd"
                | "Progman"
                | "WorkerW"
                | "Windows.UI.Core.CoreWindow"
        ) {
            return Err(Error::Blocked);
        }
        let title = title(hwnd)?;
        let lower = title.to_lowercase();
        if [
            "password",
            "credential",
            "sign in",
            "登录",
            "口令",
            "密码",
            "凭据",
            "验证码",
        ]
        .iter()
        .any(|s| lower.contains(s))
        {
            return Err(Error::Blocked);
        }
        Ok(Identity {
            root: hwnd.addr(),
            pid,
            thread,
            started: process_start(pid)?,
            title,
            class,
        })
    }

    pub(super) fn list(&self, permit: &Permit) -> Result<Vec<Candidate>, Error> {
        self.alive()?;
        let mut choices = Vec::new();
        for root in enumerate(None)? {
            permit.check()?;
            if let Ok(identity) = self.inspect(std::ptr::without_provenance_mut(root)) {
                choices.push(Candidate {
                    id: Uuid::new_v4().to_string(),
                    identity,
                });
                if choices.len() == 64 {
                    break;
                }
            }
        }
        self.alive()?;
        Ok(choices)
    }

    pub(super) fn select(&self, choice: &Candidate, allowed: Vec<usize>) -> Result<Target, Error> {
        self.alive()?;
        let identity = self.inspect(std::ptr::without_provenance_mut(choice.identity.root))?;
        if identity != choice.identity {
            return Err(Error::Stale);
        }
        Ok(Target {
            approval: self.clone(),
            identity,
            allowed,
        })
    }
}

impl Target {
    pub(super) fn approval(&self) -> &Approval {
        &self.approval
    }

    pub(super) fn root(&self) -> HWND {
        std::ptr::without_provenance_mut(self.identity.root)
    }
    pub(super) fn thread(&self) -> u32 {
        self.identity.thread
    }

    pub(super) fn owns(&self, hwnd: HWND) -> bool {
        !hwnd.is_null()
            && owner(hwnd) == Ok((self.identity.pid, self.thread()))
            // SAFETY: The OS verifies the handle and returns a borrowed root for comparison.
            && unsafe { GetAncestor(hwnd, GA_ROOT) } == self.root()
    }

    pub(super) fn activate(&self, permit: &Permit) -> Result<(), Error> {
        self.validate()?;
        let root = self.root();
        // SAFETY: Only compare the borrowed foreground HWND or check it through the OS.
        let front = unsafe { GetForegroundWindow() };
        if front != root {
            // 只从宿主或同一批仍可用的普通窗口切换，不抢占授权弹窗和其它桌面。
            if front.addr() != self.approval.hwnd
                && (!self.allowed.contains(&front.addr()) || self.approval.inspect(front).is_err())
            {
                return Err(Error::Focus);
            }
            permit.check()?;
            // SAFETY: The target was revalidated. Windows decides whether activation is allowed.
            if unsafe { SetForegroundWindow(root) } == 0 {
                return Err(Error::Focus);
            }
            // 系统可能异步通知另一个消息队列。一次同步空消息作为屏障，不重试抢焦。
            message(root, WM_NULL, 0, 0)?;
        }
        self.foreground()
    }

    fn validate(&self) -> Result<(), Error> {
        self.approval.alive()?;
        if self.approval.inspect(self.root())? != self.identity {
            return Err(Error::Stale);
        }
        Ok(())
    }

    pub(super) fn foreground(&self) -> Result<(), Error> {
        self.validate()?;
        // SAFETY: Only compare this borrowed HWND with the selected target.
        if unsafe { GetForegroundWindow() } != self.root() {
            return Err(Error::Focus);
        }
        Ok(())
    }

    pub(super) fn uncovered(&self, area: RECT) -> Result<(), Error> {
        // Bound z-order traversal. Any overlapping window above the selected client is unsafe.
        let mut front = self.root();
        for _ in 0..1024 {
            // SAFETY: GW_HWNDPREV returns a borrowed handle or null at the end of the list.
            front = unsafe { GetWindow(front, GW_HWNDPREV) };
            if front.is_null() {
                return Ok(());
            }
            // SAFETY: These queries take only an HWND and do not access client memory.
            if unsafe { IsWindowVisible(front) == 0 || IsIconic(front) != 0 } {
                continue;
            }
            let mut rect = RECT::default();
            // SAFETY: The RECT is live and exclusively borrowed for the call.
            if unsafe { GetWindowRect(front, &mut rect) } == 0 {
                return Err(Error::Focus);
            }
            if rect.left < area.right
                && rect.top < area.bottom
                && rect.right > area.left
                && rect.bottom > area.top
                && !cloaked(front)?
            {
                return Err(Error::Focus);
            }
        }
        Err(Error::Blocked)
    }
}
