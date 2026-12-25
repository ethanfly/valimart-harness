use super::{Product, ru, same_path};
use std::os::windows::fs::MetadataExt;
use std::path::Path;
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, LPARAM, WPARAM};
use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
use windows::Win32::System::Environment::ExpandEnvironmentStringsW;
use windows::Win32::UI::WindowsAndMessaging::{
    HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
};
use windows::core::{HRESULT, HSTRING, w};
use windows_registry::{CURRENT_USER, Key, Transaction, Type};

const PRODUCT: &str = "net.valimart.harness";
const OWNED_PATH: &str = "ValimartTuiPath";

pub(super) fn path_entry(bin: &Path) -> Result<&str, String> {
    let directory = bin.to_str().ok_or("终端目录编码无效。")?;
    if directory.contains(';') || !equivalent(directory, bin, true) {
        return Err("安装目录不能作为单个 PATH 项，请更换目录。".into());
    }
    Ok(directory)
}

pub(super) fn register(product: &Product, root: &Path) -> Result<(), String> {
    if product.id() != PRODUCT {
        return Ok(());
    }
    let bin = root.join("bin");
    for path in [
        &bin,
        &bin.join("valimart.exe"),
        &root.join("opencode-cli.exe"),
    ] {
        let meta = path
            .symlink_metadata()
            .map_err(|error| format!("终端安装文件缺失。{error}"))?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0
            || (if path == &bin {
                !meta.is_dir()
            } else {
                !meta.is_file()
            })
        {
            return Err("终端安装文件无效，请重新安装。".into());
        }
    }
    change(root, true).map_err(|error| format!("无法配置当前用户的终端命令。{error}"))
}

pub(super) fn unregister(product: &Product, root: &Path) -> Vec<String> {
    if product.id() == PRODUCT
        && let Err(error) = change(root, false)
    {
        return vec![format!("无法移除终端 PATH 项。{error}")];
    }
    Vec::new()
}

fn read(key: &Key, name: &str) -> Result<Option<(String, Type)>, String> {
    match key.get_value(name) {
        Ok(value) => {
            let ty = value.ty();
            let text = String::try_from(value).map_err(|error| error.to_string())?;
            if text.contains('\0') {
                return Err(format!("注册表值 {name} 包含无效字符。"));
            }
            Ok(Some((text, ty)))
        }
        Err(error) if error.code() == HRESULT::from_win32(ERROR_FILE_NOT_FOUND.0) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[allow(unsafe_code)]
fn equivalent(entry: &str, bin: &Path, expandable: bool) -> bool {
    let path = entry.trim().trim_matches('"').replace('/', "\\");
    if !expandable || !path.contains('%') {
        return same_path(Path::new(&path), bin);
    }
    let source = HSTRING::from(path);
    let mut buffer = vec![0u16; 32768];
    // SAFETY: 输入由 HSTRING 保持有效，系统按切片长度写入，返回长度含结尾的 NUL。
    let len = unsafe { ExpandEnvironmentStringsW(&source, Some(&mut buffer)) } as usize;
    len > 0
        && len <= buffer.len()
        && same_path(
            Path::new(&String::from_utf16_lossy(&buffer[..len - 1])),
            bin,
        )
}

fn change(root: &Path, install: bool) -> Result<(), String> {
    let transaction = Transaction::new().map_err(|error| error.to_string())?;
    let registration = CURRENT_USER
        .options()
        .read()
        .write()
        .transaction(&transaction)
        .open(format!(r"{}\{PRODUCT}", ru::UNINSTALL_KEY))
        .map_err(|error| error.to_string())?;
    let location = registration
        .get_string("InstallLocation")
        .map_err(|error| error.to_string())?;
    if !same_path(Path::new(&location), root) {
        return if install {
            Err("安装目录已变更。".into())
        } else {
            Ok(())
        };
    }
    let owned = read(&registration, OWNED_PATH)?.map(|(path, _)| path);
    let bin = root.join("bin");
    if !install
        && !owned
            .as_ref()
            .is_some_and(|path| same_path(Path::new(path), &bin))
    {
        return Ok(());
    }
    let environment = CURRENT_USER
        .options()
        .read()
        .write()
        .create()
        .transaction(&transaction)
        .open("Environment")
        .map_err(|error| error.to_string())?;
    let (path, ty) = read(&environment, "Path")?.unwrap_or((String::new(), Type::ExpandString));
    let expandable = ty == Type::ExpandString;
    // 变量展开、引号和大小写只用于去重。卸载仅移除安装器记录且仍保持原样的项。
    let mut entries: Vec<_> = path.split_terminator(';').collect();
    if let Some(previous) = &owned {
        let previous_path = Path::new(previous);
        if !previous_path.is_absolute()
            || previous_path.file_name().is_none_or(|name| name != "bin")
        {
            return Err("终端安装记录无效。".into());
        }
        if let Some(index) = entries.iter().rposition(|entry| *entry == previous) {
            if install && same_path(previous_path, &bin) {
                return Ok(());
            }
            entries.remove(index);
        }
        registration
            .remove_value(OWNED_PATH)
            .map_err(|error| error.to_string())?;
    }
    if install
        && !entries
            .iter()
            .any(|entry| equivalent(entry, &bin, expandable))
    {
        let directory = path_entry(&bin)?;
        entries.push(directory);
        registration
            .set_string(OWNED_PATH, directory)
            .map_err(|error| error.to_string())?;
    }
    let mut updated = entries.join(";");
    if !entries.is_empty() && path.ends_with(';') {
        updated.push(';');
    }
    if updated != path {
        if install && updated.encode_utf16().count() >= 32767 {
            return Err("当前用户的 PATH 过长，请清理后重试。".into());
        }
        if updated.is_empty() {
            environment.remove_value("Path")
        } else if expandable {
            environment.set_expand_string("Path", &updated)
        } else {
            environment.set_string("Path", &updated)
        }
        .map_err(|error| error.to_string())?;
    }
    drop(environment);
    drop(registration);
    transaction.commit().map_err(|error| error.to_string())?;
    if updated != path {
        broadcast();
    }
    Ok(())
}

#[allow(unsafe_code)]
fn broadcast() {
    // SAFETY: 消息参数指向静态、以 NUL 结尾的宽字符串，广播超时后仍然有效。
    unsafe {
        let _ = SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            WPARAM(0),
            LPARAM(w!("Environment").as_ptr().addr() as isize),
            SMTO_ABORTIFHUNG,
            1000,
            None,
        );
    }
}
