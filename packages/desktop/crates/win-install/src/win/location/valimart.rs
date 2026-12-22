//! Per-user Valimart setup. The 4.x Electron tree is never a swap destination.
#![allow(unsafe_code)]
use super::*;
use std::fs;
use windows::Win32::Storage::FileSystem::GetDriveTypeW;
use windows::core::PCWSTR;
use windows_registry::{CURRENT_USER, LOCAL_MACHINE};

fn legacy_name(name: &str, version: &str) -> bool {
    // 4.x 的 NSIS 整机安装把版本拼进 DisplayName。只比对裸名称会令 --updated 静默跳过。
    // 后缀必须与同一项的 DisplayVersion 完全相符，避免误认 Preview、Dev 等并行安装。
    let Some(rest) = version.strip_prefix("4.") else {
        return false;
    };
    let mut fields = rest.split('.');
    let number = |v: &str| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit());
    fields.next().is_some_and(number)
        && fields.next().is_some_and(number)
        && fields.next().is_none()
        && (name == "Valimart Harness" || name.strip_prefix("Valimart Harness ") == Some(version))
}

fn legacy_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for hive in [CURRENT_USER, LOCAL_MACHINE] {
        let Ok(key) = hive.open(ru::UNINSTALL_KEY) else {
            continue;
        };
        let Ok(names) = key.keys() else { continue };
        for name in names {
            let Ok(entry) = key.open(&name) else { continue };
            if let Ok(name) = entry.get_string("DisplayName")
                && let Ok(version) = entry.get_string("DisplayVersion")
                && legacy_name(&name, &version)
                && let Ok(path) = entry.get_string("InstallLocation")
            {
                let path = PathBuf::from(path);
                if path.is_absolute()
                    && path.join("Valimart Harness.exe").is_file()
                    && path.join("resources/app.asar").is_file()
                {
                    roots.push(path);
                }
            }
        }
    }
    roots
}

fn existing(p: &Product) -> Option<PathBuf> {
    installed_root(p)
        .filter(|r| r.is_absolute() && r.join(EXE).is_file() && r.join(crate::DLL).is_file())
}

impl InstallLocation {
    /// A 4.x shortcut can still be opened after migration. Honor Electron's relaunch
    /// request only for a verified, stopped, already up-to-date setup installation.
    pub fn updated_launch_root(p: &Product) -> Option<PathBuf> {
        if p.id() != "net.valimart.harness" || legacy_roots().is_empty() {
            return None;
        }
        let root = existing(p)?;
        let spec = p.to_spec();
        let root = ru::checked_path_for(&spec, &root).ok()?;
        validate_location(p, &spec, &root, &InstallMode::SideBySide).ok()?;
        let version = super::super::bundle_version(&root)?;
        (ru::is_superseded_version(p.version(), &version)
            && ru::has_receipt(&spec, &root)
            && ru::running_under(&root).is_empty())
        .then_some(root)
    }
}

fn writable_drives() -> impl Iterator<Item = PathBuf> {
    let system = std::env::var_os("SystemDrive")
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_uppercase();
    ('D'..='Z').chain(['A', 'B']).filter_map(move |letter| {
        if system.starts_with(letter) {
            return None;
        }
        let disk = format!("{letter}:\\");
        let wide: Vec<_> = disk.encode_utf16().chain([0]).collect();
        // SAFETY: NUL-terminated drive root, valid for the entire call. DRIVE_FIXED = 3.
        if unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) } != 3 {
            return None;
        }
        let root = PathBuf::from(disk);
        let probe = root.join(format!(".valimart-setup-{}", std::process::id()));
        fs::create_dir(&probe).ok()?;
        fs::remove_dir(probe).ok()?;
        Some(root)
    })
}

pub(super) fn resolve(
    p: &Product,
    dir: Option<&Path>,
    updated: bool,
) -> Result<Option<InstallLocation>, String> {
    let registered = existing(p);
    // 4.x 的 /D= 指向 Electron，不能作为目标。并存的早期 5.x 也需要升级才能迁移会话。
    if updated {
        if legacy_roots().is_empty() {
            return Ok(None);
        }
        if let Some(root) = &registered {
            let Some(version) = super::super::bundle_version(root) else {
                return Ok(None);
            };
            if !ru::running_under(root).is_empty()
                || ru::is_superseded_version(p.version(), &version)
                || !ru::is_superseded_version(&version, p.version())
            {
                return Ok(None);
            }
        }
    }
    let spec = p.to_spec();
    let checked = |path: &Path| {
        let root = ru::checked_path_for(&spec, path)?;
        let mode = InstallMode::SideBySide;
        validate_location(p, &spec, &root, &mode)?;
        Ok(Some(InstallLocation { root, mode }))
    };
    if let Some(path) = dir.filter(|_| !updated).or(registered.as_deref()) {
        return checked(path);
    }
    for disk in writable_drives() {
        // 常见的旧版已占用 D 盘同名目录，同盘并存比静默升级失败更合适。
        for folder in [p.name(), "Valimart Harness 5"] {
            if let Ok(result) = checked(&disk.join(folder)) {
                return Ok(result);
            }
        }
    }
    Err("没有可用的非系统固定盘，请选择安装目录，或通过 --dir 指定绝对路径。".into())
}

pub(super) fn validate(p: &Product, root: &Path) -> Result<(), String> {
    // 安装器会整体交换目录，绝不能依靠同名文件判断其归属。加锁后再次执行本检查。
    if legacy_roots()
        .iter()
        .any(|old| overlaps_path(old, physical(old).ok().as_deref(), root))
    {
        return Err("请在 4.x 目录之外安装，保留原版程序和数据。".into());
    }
    if let Some(old) = existing(p) {
        let old = physical(&old).unwrap_or(old);
        if same_path(&old, root) {
            return Ok(());
        }
        if inside(root, &old) || inside(&old, root) {
            return Err("安装位置不能与原有安装目录重叠。".into());
        }
    }
    if root.try_exists().map_err(|e| e.to_string())?
        && fs::read_dir(root)
            .map_err(|e| e.to_string())?
            .next()
            .is_some()
    {
        return Err("目标文件夹非空，请选择一个独立的空文件夹。".into());
    }
    Ok(())
}
