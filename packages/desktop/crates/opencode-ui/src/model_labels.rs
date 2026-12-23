use opencode_i18n::t;
use opencode_kit::model;

// 只翻译内置标识的展示文案。选择器和请求仍使用原始标识，自定义名称沿用原有显示规则。
pub fn agent_label(agent: &str) -> String {
    match agent {
        "build" => t!("rune.agent.build"),
        "plan" => t!("rune.agent.plan"),
        "general" => t!("settings.roles.subagent.general.title"),
        "explore" => t!("settings.roles.subagent.explore.title"),
        other => return model::capitalize(other),
    }.to_owned()
}

// 切换通知和速度菜单展示同一名称，未知速度由调用方按原规则显示。
pub fn speed_label(speed: &str) -> Option<&'static str> {
    Some(match speed {
        "fast" => t!("model.speed.fast"),
        "priority" => t!("model.speed.priority"),
        "ultrafast" => t!("model.speed.ultrafast"),
        "flex" => t!("model.speed.flex"),
        "standby" => t!("model.speed.standby"),
        _ => return None,
    })
}

pub fn effort_label(variant: &str) -> String {
    match variant {
        "default" => t!("common.default"),
        "off" => t!("rune.effort.off"),
        "none" => t!("rune.effort.none"),
        "thinking" => t!("rune.effort.thinking"),
        "minimal" => t!("rune.effort.minimal"),
        "low" => t!("rune.effort.low"),
        "medium" => t!("rune.effort.medium"),
        "high" => t!("rune.effort.high"),
        "xhigh" => t!("rune.effort.xhigh"),
        "max" => t!("rune.effort.max"),
        "auto" => t!("rune.effort.auto"),
        "adaptive" => t!("rune.effort.adaptive"),
        other => return model::effort_label(other),
    }.to_owned()
}
