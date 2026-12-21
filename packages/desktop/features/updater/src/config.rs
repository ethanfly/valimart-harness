//! Valimart stable updates from the connected enterprise gateway.
use std::sync::{Arc, RwLock};
use std::time::Duration;

use rune_update::config::{
    DEFAULT_CHECK_INTERVAL, DEFAULT_INITIAL_DELAY, DEFAULT_MANIFEST_TIMEOUT,
    UpdaterConfig as RuneUpdaterConfig,
};
use rune_update::feed::{CheckCtx, Feed, FeedOutcome, StaticJsonFeed, allowed_update_url};
use rune_update::hooks::{ExternalOpen, ProfileLease, UpdateHooks};
use rune_update::model::BuildChannel;
use rune_update::model::UpdateError;
use rune_update::trust::{MacTeamPolicy, SignatureMode, TrustPolicy, WindowsPublisherPolicy};

#[cfg(target_os = "linux")]
use crate::config_os::{linux_package_name, linux_wm_class};

/// Channel bundle IDs eligible for macOS team updates (`packages/desktop/src/main/identity.ts`).
pub const TEAM_BUNDLE_ID: &str = match option_env!("OPENCODE_RUNE_BUILD_CHANNEL") {
    Some(ch) if matches!(ch.as_bytes(), b"stable") => "net.valimart.harness",
    Some(ch) if matches!(ch.as_bytes(), b"beta") => "anomaly.opencode-rune.beta",
    _ => "ai.opencode.desktop.dev",
};

pub(crate) const LEGACY_ENV_PREFIX: &str = "OPENCODE_UPDATE";
const HELPER_PREFIX: &str = "opencode-update-helper-";

pub(crate) const GUI_EXE_NAMES: &[&str] = &[
    "Valimart Harness",
    "OpenCode",
    "OpenCode Dev",
    "opencode-desktop",
    "opencode-dev",
    "opencode-dev-local",
    "opencode-rune",
];

pub(crate) const EXCLUDED_SIBLING_BINARIES: &[&str] = &[
    "opencode-cli",
    "opencode-pty",
    "opencode-browser-engine",
    "opencode-office-engine",
];

#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) const PREWARM_DATA_FILES: &[&str] = &[
    "opencode.sqlite",
    "opencode.sqlite-wal",
    "opencode.sqlite-shm",
    "opencode.sqlite-boot",
    "opencode.sqlite-handoff",
];

/// A trimmed non-empty environment variable value.
#[allow(clippy::disallowed_methods)]
pub(crate) fn env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_owned())
        .filter(|v| !v.is_empty())
}

pub(crate) fn debug_feed() -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        env("OPENCODE_RUNE_UPDATE_FEED").or_else(|| env("OPENCODE_RUNE_RELEASE_URL"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        env("OPENCODE_RUNE_UPDATE_FEED")
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn debug_skip_gatekeeper() -> bool {
    cfg!(debug_assertions) && env("OPENCODE_RUNE_SKIP_GATEKEEPER").as_deref() == Some("1")
}

pub(crate) fn harness_opt_in() -> bool {
    let update_feed = env("OPENCODE_RUNE_UPDATE_FEED");
    let release_url = env("OPENCODE_RUNE_RELEASE_URL");
    let allow = env("OPENCODE_RUNE_ALLOW_HARNESS_UPDATES");
    rune_update::policy::opt_in_active(
        cfg!(debug_assertions),
        cfg!(any(target_os = "macos", target_os = "linux")),
        update_feed.as_deref(),
        release_url.as_deref(),
        allow.as_deref(),
    )
}

#[cfg(target_os = "macos")]
const NIX_MACOS_BUNDLE_ID_TAG: &[u8] = b"<string>ai.opencode.desktop.nix</string>";
#[cfg(target_os = "macos")]
const INFO_PLIST_MAX_BYTES: u64 = 16 * 1024;

/// True when `OPENCODE_DISABLE_AUTOUPDATE` is set to `1` or `true` (case-insensitive),
/// matching `packages/cli/src/services/updater.ts`.
pub(crate) fn env_autoupdate_disabled() -> bool {
    env("OPENCODE_DISABLE_AUTOUPDATE").is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

#[cfg(unix)]
fn path_in_nix_store(path: &std::path::Path) -> bool {
    path.to_string_lossy().contains("/nix/store/")
}

#[cfg(target_os = "macos")]
fn has_nix_macos_bundle_id(exe: &std::path::Path) -> bool {
    use std::io::Read as _;

    let Some(plist) = exe
        .parent()
        .and_then(std::path::Path::parent)
        .map(|contents| contents.join("Info.plist"))
    else {
        return false;
    };
    let Ok(file) = std::fs::File::open(plist) else {
        return false;
    };
    let mut buf = Vec::new();
    if file
        .take(INFO_PLIST_MAX_BYTES)
        .read_to_end(&mut buf)
        .is_err()
    {
        return false;
    }
    buf.windows(NIX_MACOS_BUNDLE_ID_TAG.len())
        .any(|window| window == NIX_MACOS_BUNDLE_ID_TAG)
}

/// True when the running executable belongs to a Nix install: under `/nix/store/` directly or
/// after resolving symlinks, or on macOS inside a copied `.app` bundle with the Nix bundle ID.
pub(crate) fn is_nix_install() -> bool {
    #[cfg(unix)]
    {
        let Ok(exe) = std::env::current_exe() else {
            return false;
        };
        if path_in_nix_store(&exe) {
            return true;
        }
        let canonical = std::fs::canonicalize(&exe).ok();
        if canonical.as_deref().is_some_and(path_in_nix_store) {
            return true;
        }
        #[cfg(target_os = "macos")]
        if has_nix_macos_bundle_id(&exe)
            || canonical
                .as_deref()
                .is_some_and(|path| path != exe.as_path() && has_nix_macos_bundle_id(path))
        {
            return true;
        }
        false
    }
    #[cfg(not(unix))]
    {
        false
    }
}

static GATEWAY: RwLock<Option<String>> = RwLock::new(None);
const FEED_PATH: &str = "/client-releases/v5/";

// 首次连接晚于更新器初始化，且允许在运行时切换网关。这里只缓存 HTTPS 源，不传员工凭证。
pub fn set_gateway(origin: Option<&str>) {
    let trusted = origin
        .and_then(|s| url::Url::parse(s).ok())
        .filter(|u| {
            u.scheme() == "https"
                && u.username().is_empty()
                && u.password().is_none()
                && u.path() == "/"
                && u.query().is_none()
                && u.fragment().is_none()
        })
        .map(|u| u.origin().ascii_serialization());
    *GATEWAY.write().unwrap_or_else(|e| e.into_inner()) = trusted;
}

pub(crate) fn active_service_url() -> String {
    debug_feed().unwrap_or_else(|| {
        GATEWAY
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .unwrap_or_default()
    })
}

pub(crate) fn gateway_url(url: &str) -> bool {
    if debug_feed().is_some() {
        return allowed_update_url(url);
    }
    let origin = active_service_url();
    !origin.is_empty()
        && url.starts_with(&format!("{origin}{FEED_PATH}"))
        && allowed_update_url(url)
}

fn initial_delay() -> Duration {
    env("OPENCODE_RUNE_UPDATE_INITIAL_DELAY_MS")
        .and_then(|v| v.parse::<u64>().ok())
        .map_or(DEFAULT_INITIAL_DELAY, Duration::from_millis)
}

fn manifest_timeout() -> Duration {
    #[cfg(debug_assertions)]
    if crate::build_channel() == "local"
        && let Some(ms) =
            env("OPENCODE_RUNE_MANIFEST_TIMEOUT_MS").and_then(|s| s.parse::<u64>().ok())
    {
        return Duration::from_millis(ms.max(50));
    }
    DEFAULT_MANIFEST_TIMEOUT
}

fn bundle_id_for_os() -> String {
    #[cfg(target_os = "macos")]
    {
        TEAM_BUNDLE_ID.to_owned()
    }
    #[cfg(target_os = "linux")]
    {
        linux_wm_class().to_owned()
    }
    #[cfg(windows)]
    {
        crate::windows_product()
            .map(|p| p.id().to_owned())
            .unwrap_or_else(|| TEAM_BUNDLE_ID.to_owned())
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        TEAM_BUNDLE_ID.to_owned()
    }
}

/// Builds OpenCode's `rune_update::config::UpdaterConfig`.
pub(crate) fn build_updater_config() -> RuneUpdaterConfig {
    let build_ch = BuildChannel::parse(crate::build_channel());
    let version = crate::build_version();
    let feed_ch = "stable";
    let user_agent = format!("Valimart-Harness/{version}/desktop");
    let mut cfg = RuneUpdaterConfig::new(crate::build_info().product_name, version)
        .with_channels(build_ch, feed_ch)
        .with_legacy_env_prefix(LEGACY_ENV_PREFIX)
        .with_helper_prefix(HELPER_PREFIX)
        .with_user_agent(user_agent)
        .with_manifest_timeout(manifest_timeout());

    cfg.app_slug = "valimart-harness".to_owned();
    cfg.bundle_id = bundle_id_for_os();
    cfg.initial_delay = initial_delay();
    cfg.check_interval = DEFAULT_CHECK_INTERVAL;
    cfg.auto_check = crate::auto_check_enabled();
    cfg.auto_install_on_ready = env("OPENCODE_RUNE_AUTO_INSTALL_ON_READY").as_deref() == Some("1");
    cfg.install_on_quit = crate::install_on_quit_enabled();
    cfg.updates_dir = crate::updates_dir();
    cfg.gui_exe_names = GUI_EXE_NAMES.iter().map(|s| (*s).to_owned()).collect();
    cfg.excluded_sibling_binaries = EXCLUDED_SIBLING_BINARIES
        .iter()
        .map(|s| (*s).to_owned())
        .collect();

    #[cfg(windows)]
    {
        cfg = cfg.with_companion_dll(win_install::DLL);
    }
    #[cfg(target_os = "macos")]
    {
        cfg.extra_warm_binaries = vec!["Contents/Resources/opencode-cli".to_owned()];
    }
    #[cfg(target_os = "linux")]
    {
        cfg.extra_warm_binaries = vec![format!("share/{}/opencode-cli", linux_package_name())];
    }

    // 发布包由公司独立的 Ed25519 发布密钥签名。Windows 没有上游的代码签名证书。
    cfg.trust = TrustPolicy {
        ed25519_public_keys: vec![[
            92, 11, 204, 161, 195, 101, 77, 2, 96, 167, 13, 234, 191, 117, 176, 35, 28, 16, 48, 35,
            227, 47, 200, 239, 146, 8, 241, 70, 107, 25, 105, 56,
        ]],
        signature_mode: SignatureMode::Required,
        enforce_monotonic_sequence: true,
        mac_team: MacTeamPolicy::Disabled,
        windows_publisher: WindowsPublisherPolicy::Disabled,
    };
    cfg
}

struct GatewayFeed;
impl Feed for GatewayFeed {
    fn id(&self) -> &str {
        "valimart-stable"
    }
    fn check(&self, ctx: &CheckCtx<'_>) -> Result<FeedOutcome, UpdateError> {
        let url = debug_feed()
            .unwrap_or_else(|| format!("{}{FEED_PATH}desktop.json", active_service_url()));
        if !gateway_url(&url) {
            return Err(UpdateError::io("请先连接公司的 HTTPS 网关。"));
        }
        StaticJsonFeed::new(url)
            .with_expected_identity("valimart-harness", "desktop", "stable")
            .with_require_rollout_percent(true)
            .check(ctx)
    }
}

pub(crate) fn build_feed() -> Arc<dyn Feed> {
    Arc::new(GatewayFeed)
}

/// Parses a raw `rune-update` apply-failure string (`"Could not install <ver>: <why>"` on
/// macOS/Linux or `"Failed to install update <ver>: <why>"` on Windows) and formats it once
/// through OpenCode's localized `rune.updater.applyFailed` template.
pub(crate) fn format_raw_apply_error(err: &str) -> Option<String> {
    let rest = err
        .strip_prefix("Could not install ")
        .or_else(|| err.strip_prefix("Failed to install update "))?;
    let (version, why) = rest.split_once(": ")?;
    Some(
        opencode_i18n::t!(
            "rune.updater.applyFailed",
            version = version,
            why = crate::default_plain_error(why)
        )
        .to_string(),
    )
}

/// Formats an apply-failure or updater error string once, preserving already-localized text.
pub(crate) fn format_apply_error(err: &str) -> String {
    format_raw_apply_error(err).unwrap_or_else(|| crate::plain_error(err))
}

/// Host hooks wiring profile lease, URL policy, `harness_log`, and user-facing error formatting.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct OpenCodeUpdateHooks;

impl UpdateHooks for OpenCodeUpdateHooks {
    fn holds_profile(&self) -> ProfileLease {
        match opencode_storage::holds_profile() {
            Some(true) => ProfileLease::Held,
            Some(false) => ProfileLease::NotHeld,
            None => ProfileLease::Unknown,
        }
    }

    fn preflight_external_url(&self, url: &str) -> Result<(), String> {
        if !browser_policy::is_safe_os_external_url(url) || !gateway_url(url) {
            return Err(format!("refusing unsafe external download URL: {url}"));
        }
        Ok(())
    }

    fn open_external_url(&self, url: &str) -> Result<ExternalOpen, String> {
        if harness_log::record("openExternal", &[("url", url)]) {
            Ok(ExternalOpen::Handled)
        } else {
            Ok(ExternalOpen::UseSystemDefault)
        }
    }

    fn format_error(&self, err: &str) -> String {
        format_apply_error(err)
    }
}
