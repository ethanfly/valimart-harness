// Enterprise update preferences and status.
const ui = require("@opencode/ui");

const view = {};

// Preferences > Updates: Release notes, desktop automatic checks (opencode#68277), desktop
// opt-in Install updates on quit (opencode#66501), and Check for updates.
view.section = function (i18n, v, input) {
    const rows = [];
    if (input.showAutoCheck) {
        rows.push(
            ui.settingsRow(
                {
                    id: "settings-auto-check",
                    title: i18n.T("autoCheck.title"),
                    description: i18n.T("autoCheck.description"),
                },
                ui.switch({
                    key: "auto-check-switch",
                    label: i18n.T("autoCheck.title"),
                    disabled: input.autoCheckDisabled,
                    checked: input.autoCheckDisabled ? false : input.autoCheck,
                    onChange: (event) => {
                        input.toggleAutoCheck(event.checked === true);
                    },
                })
            )
        );
    }
    if (input.showInstallOnQuit) {
        rows.push(
            ui.settingsRow(
                {
                    id: "settings-install-on-quit",
                    title: i18n.T("installOnQuit.title"),
                    description: i18n.T("installOnQuit.description"),
                },
                ui.switch({
                    key: "install-on-quit-switch",
                    label: i18n.T("installOnQuit.title"),
                    disabled: input.installOnQuitDisabled,
                    checked: input.installOnQuitDisabled ? false : input.installOnQuit,
                    onChange: (event) => {
                        input.toggleInstallOnQuit(event.checked === true);
                    },
                })
            )
        );
    }
    // While a check or download runs: the button's loader beside the version and bytes copy.
    const button = ui.button({
        key: "check-updates-button",
        text: i18n.T(input.label),
        disabled: !input.enabled,
        loading: input.busy === true,
        onPress: input.run,
    });
    rows.push(
        ui.settingsRow(
            {
                id: "settings-check-updates",
                title: i18n.T("check.title"),
                description: input.progressLine || i18n.T(input.description || "check.description"),
            },
            button
        )
    );
    return ui.settingsList({ key: "settings-updates", title: i18n.T("section.title") }, rows);
};

module.exports = view;
