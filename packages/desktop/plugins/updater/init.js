// Valimart enterprise update preferences.

const plugin = require("@opencode/plugin");

let _action = null;
function getAction() {
    return _action || (_action = require("./action.js"));
}
let _runtimeMod = null;
function getRuntimeMod() {
    return _runtimeMod || (_runtimeMod = require("./runtime.js"));
}
let _renderMod = null;
function getRenderMod() {
    return _renderMod || (_renderMod = require("./render.js"));
}

const INITIAL_WINDOW_STATE = Object.freeze({ status: "idle", issued: 0 });

module.exports = plugin.defineWindow((ctx) => {
    const I18n = ctx.GetService("I18n");
    const Updater = ctx.GetService("Updater");
    const Store = ctx.GetService("Store");
    const Toast = ctx.GetService("Toast");
    const Contracts = ctx.GetService("Contracts");
    const App = ctx.GetService("App");
    const Commands = ctx.GetService("Commands");
    const autoCheck = Store.Value("autoCheck", { enabled: true });
    const installOnQuit = Store.Value("installOnQuit", { enabled: false });
    const changed = ctx.CreateSignal();

    // Guard against imported or manually edited `null` / non-object store values so setup and
    // Settings › Updates never throw on null dereference.
    function asObject(value) {
        return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
    }

    function boolPref(value, fallback) {
        if (typeof value === "boolean") {
            return value;
        }
        const obj = asObject(value);
        return typeof obj.enabled === "boolean" ? obj.enabled : fallback;
    }

    const shared = {
        window: INITIAL_WINDOW_STATE,
    };

    let _runtime = null;
    function getRuntime() {
        return _runtime || (_runtime = getRuntimeMod().create({
            I18n,
            Updater,
            Toast,
            App,
            changed,
            shared,
        }));
    }

    // No updater in this build answers that nothing can check or install.
    function act(name) {
        getRuntime().act(name);
    }

    // `renderer.tsx`'s TitlebarItem: shown while an update is ready, offered as a download or
    // installing, until the user installs it; its title names what a click does.
    ctx.AddTitlebarItem({
        id: "update",
        show() {
            const state = Updater.State();
            const phase = state && state.phase;
            if (phase !== "ready" && phase !== "download-required" && phase !== "installing") {
                return null;
            }
            return {
                label: I18n.T("status.label"),
                title: I18n.T(getAction()(state, shared.window).label),
                busy: phase === "installing",
            };
        },
        run() {
            act("install");
        },
    });

    const isDesktop = App.Platform !== "web";
    const isMacOrWindows = App.Platform === "macos" || App.Platform === "windows";
    const settingsEntries = [];
    if (isDesktop) {
        settingsEntries.push({
            id: "settings-auto-check",
            title: I18n.T("autoCheck.title"),
            description: I18n.T("autoCheck.description"),
        });
        // Host `contrib::settings_search` dynamically gates this entry on `supports_install_on_quit`,
        // probing finishes, while unsupported installs hide it in both dormant and live search.
        settingsEntries.push({
            id: "settings-install-on-quit",
            title: I18n.T("installOnQuit.title"),
            description: I18n.T("installOnQuit.description"),
        });
    }
    settingsEntries.push({
        id: "settings-check-updates",
        title: I18n.T("check.title"),
        description: I18n.T("check.description"),
    });

    let _render = null;
    function getRender() {
        return _render || (_render = getRenderMod().create({
            I18n,
            Updater,
            Commands,
            autoCheck,
            installOnQuit,
            changed,
            isDesktop,
            isMacOrWindows,
            shared,
            boolPref,
            getAction,
            act,
        }));
    }

    ctx.AddSettingsPage({
        id: "updates",
        page: "general",
        title: I18n.T("section.title"),
        entries: settingsEntries,
        render(v) {
            return getRender().settings(v);
        },
    });

    // In the palette too: the host runs it, with its progress toast (`Commands.Run`).
    ctx.AddCommand({
        id: "check",
        title: I18n.T("menu.check"),
        run() {
            act("check");
        },
    });

    // The app menu's Check for Updates… checks in the focused window (`main.ts`'s beta path).
    let focused = true;
    ctx.FocusChanged.Connect((f) => {
        focused = f;
    });
    Updater.StateChanged.Connect((state) => {
        if (state && state.phase === "installed" && state.version) {
            getRuntime().installed(state.version, false);
        }
    });
    const menu = Contracts.Use("updater");
    let checks = menu.State() === "active" ? menu.Get().checks : 0;
    menu.Changed.Connect(() => {
        if (menu.State() !== "active") {
            return;
        }
        const now = menu.Get().checks;
        if (now !== checks) {
            checks = now;
            if (focused) {
                act("check");
            }
        }
    });

    ctx.Disposing.Connect(() => {
        if (_runtime) {
            _runtime.dispatchWindow({ type: "disposed" });
        } else {
            shared.window = { status: "disposed" };
            changed.Fire();
        }
    });
});
