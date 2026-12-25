use std::env;
use std::io;
use std::process::{self, Command};

fn run() -> io::Result<i32> {
    let launcher = env::current_exe()?;
    let root = launcher
        .parent()
        .and_then(std::path::Path::parent)
        .ok_or_else(|| io::Error::other("无法定位桌面客户端目录"))?;
    let status = Command::new(root.join("opencode-cli.exe"))
        .args(env::args_os().skip(1))
        .status()?;
    Ok(status.code().unwrap_or(1))
}

fn main() {
    match run() {
        Ok(code) => process::exit(code),
        Err(error) => {
            eprintln!("无法启动 Valimart 终端，请修复桌面安装。{error}");
            process::exit(1);
        }
    }
}
