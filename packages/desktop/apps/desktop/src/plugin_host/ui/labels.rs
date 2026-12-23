use opencode_i18n::t;

use crate::plugin_host::{Life, Plugin, Tier};

// 同名第三方插件和本地覆盖包必须保留原始名称及说明，不能把它们标成随应用发布的插件。
fn bundled(plugin: &Plugin) -> Option<(&'static str, &'static str)> {
    if plugin.tier != Tier::Bundled {
        return None;
    }
    Some(match plugin.manifest.id.as_str() {
        "browser" => (t!("rune.plugins.builtin.browser.name"), t!("rune.plugins.builtin.browser.description")),
        "btw" => (t!("rune.plugins.builtin.btw.name"), t!("rune.plugins.builtin.btw.description")),
        "context" => (t!("rune.plugins.builtin.context.name"), t!("rune.plugins.builtin.context.description")),
        "debug" => (t!("rune.plugins.builtin.debug.name"), t!("rune.plugins.builtin.debug.description")),
        "details" => (t!("rune.plugins.builtin.details.name"), t!("rune.plugins.builtin.details.description")),
        "file" => (t!("rune.plugins.builtin.file.name"), t!("rune.plugins.builtin.file.description")),
        "goal" => (t!("rune.plugins.builtin.goal.name"), t!("rune.plugins.builtin.goal.description")),
        "media" => (t!("rune.plugins.builtin.media.name"), t!("rune.plugins.builtin.media.description")),
        "microsoft-office" => ("Microsoft Office", t!("rune.plugins.builtin.office.description")),
        "pairing" => (t!("rune.plugins.builtin.pairing.name"), t!("rune.plugins.builtin.pairing.description")),
        "review" => (t!("rune.plugins.builtin.review.name"), t!("rune.plugins.builtin.review.description")),
        "rune-ui" => (t!("rune.plugins.builtin.runeUi.name"), t!("rune.plugins.builtin.runeUi.description")),
        "sources" => (t!("rune.plugins.builtin.sources.name"), t!("rune.plugins.builtin.sources.description")),
        "ssh" => ("SSH", t!("rune.plugins.builtin.ssh.description")),
        "terminal" => (t!("rune.plugins.builtin.terminal.name"), t!("rune.plugins.builtin.terminal.description")),
        "updater" => (t!("rune.plugins.builtin.updater.name"), t!("rune.plugins.builtin.updater.description")),
        "usage" => (t!("rune.plugins.builtin.usage.name"), t!("rune.plugins.builtin.usage.description")),
        "valimart" => (t!("rune.plugins.builtin.valimart.name"), t!("rune.plugins.builtin.valimart.description")),
        "wsl" => ("WSL", t!("rune.plugins.builtin.wsl.description")),
        _ => return None,
    })
}

pub(super) fn name(plugin: &Plugin) -> &str {
    bundled(plugin).map_or(plugin.manifest.name.as_str(), |labels| labels.0)
}

pub(super) fn description(plugin: &Plugin) -> Option<String> {
    match bundled(plugin) {
        Some((_, description)) => Some(description.to_owned()),
        None => plugin.manifest.description.clone(),
    }
}

pub(crate) fn source(tier: Tier) -> &'static str {
    match tier {
        Tier::Bundled => t!("settings.plugins.builtin"),
        Tier::Dev => t!("rune.plugins.source.dev"),
        Tier::Override => t!("rune.plugins.source.override"),
        Tier::User => t!("rune.plugins.source.installed"),
        Tier::Package => t!("rune.plugins.source.package"),
    }
}

pub(super) fn state(life: &Life) -> &'static str {
    match life {
        Life::Discovered => t!("rune.plugins.state.discovered"),
        Life::Refused(_) => t!("rune.plugins.state.refused"),
        Life::AwaitingTrust => t!("rune.plugins.inspector.status.trust"),
        Life::Disabled => t!("rune.plugins.inspector.status.off"),
        Life::Running(_) | Life::Dormant => t!("rune.plugins.inspector.status.on"),
        Life::Loading => t!("rune.plugins.inspector.status.loading"),
        Life::Reloading(_) => t!("rune.plugins.inspector.status.reloading"),
        Life::Errored { .. } => t!("settings.plugins.status.failed"),
    }
}
