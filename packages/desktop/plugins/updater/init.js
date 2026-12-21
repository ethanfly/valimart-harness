// Desktop's built-in Updater plugin (`packages/gui-plugins/src/updater`, `renderer.tsx`): the
// Update pill in the titlebar or the sidebar's footer while an update is ready or installing,
// Valimart enterprise update preferences.
const plugin = require("@opencode/plugin");
const machine = require("./machine");
let _action = null;
function getAction() {
    return _action || (_action = require("./action.js"));
}
let _view = null;
function getView() {
    return _view || (_view = require("./view.js"));
}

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

    let windowState = machine.initial;

    function requestFailed(message) {
        const opts = { title: I18n.T("common.requestFailed") };
        if (message != null) {
            opts.description = message;
        }
        Toast.Show(opts);
    }

    async function install() {
        const err = await Updater.InstallAsync();
        if (err) {
            requestFailed(err);
        }
    }

    // Update Ready (Restart / Later) or, for a download this install can't put in place by itself
    // (Linux), Update Available (Download OpenCode / Later). One at a time: a newer one replaces it.
    let offer = null;
    function showOffer(version, ready) {
        if (offer) {
            offer.Dismiss();
        }
        offer = Toast.Show({
            title: I18n.T(ready ? "dialog.ready.title" : "dialog.available.title"),
            description: I18n.T(ready ? "dialog.ready.message" : "dialog.available.message", { version }),
            persistent: true,
            actions: [
                {
                    label: I18n.T(ready ? "dialog.restart" : "action.download"),
                    variant: "primary",
                    run() {
                        task.spawn(install);
                    },
                },
                { label: I18n.T("dialog.later"), variant: "secondary" },
            ],
        });
    }

    // A different process placed this version. Withdraw a stale offer and explain why there
    // is nothing to install. A manual check can ask to see the explanation again.
    let installedVersion = null;
    function installed(version, manual) {
        if (offer) {
            offer.Dismiss();
            offer = null;
        }
        if (manual || version !== installedVersion) {
            Toast.Show({
                title: I18n.T("section.title"),
                description: I18n.T("toast.installed.description", { version }),
            });
        }
        installedVersion = version;
    }

    // `actions.tsx` `check`: a loading toast while it runs, then what it found.
    async function check() {
        const checking = Toast.Show({ title: I18n.T("action.checking"), variant: "loading", persistent: true });
        let state;
        try {
            state = await Updater.CheckAsync();
        } finally {
            checking.Dismiss();
        }
        if (state.phase === "disabled") {
            Toast.Show({
                title: I18n.T("action.unavailable"),
                description: I18n.T(state.error === "isolated" ? "check.isolated" : "check.unavailable"),
            });
        } else if (state.phase === "installed") {
            installed(state.version || "", true);
        } else if (state.phase === "up-to-date") {
            Toast.Show({
                title: I18n.T("toast.latest.title"),
                description: I18n.T("toast.latest.description", { version: App.Version }),
                variant: "success",
            });
        } else if (state.phase === "ready" || state.phase === "download-required") {
            // Desktop confirms its one download-required case (Beta moving to Stable) in a
            // dialog; here it is Linux's every update, so it toasts like a ready one.
            showOffer(state.version || "", state.phase === "ready");
        } else if (state.phase === "error") {
            requestFailed(state.error);
        }
    }

    function runWindow(effect) {
        if (effect.type === "toast-failed") {
            requestFailed(effect.message);
            return;
        }
        const attempt = effect.attempt;
        const work = effect.action === "check" ? check : install;
        task.spawn(async () => {
            try {
                await work();
            } catch (err) {
                requestFailed(String(err));
            }
            dispatchWindow({ type: "action.settled", attempt });
        });
    }

    function dispatchWindow(event) {
        const [next, effects] = machine.transition(windowState, event);
        windowState = next;
        changed.Fire();
        for (const effect of effects) {
            runWindow(effect);
        }
    }

    // No updater in this build answers that nothing can check or install.
    function act(name) {
        dispatchWindow({ type: "action.requested", action: name, available: Updater.State() != null });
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
                title: I18n.T(getAction()(state, windowState).label),
                busy: phase === "installing",
            };
        },
        run() {
            act("install");
        },
    });

    const isDesktop = App.Platform !== "web";
    const isMacOrWindows = App.Platform === "macos" || App.Platform === "windows";
    // Match `updater_fallback.rs`: macOS and Windows keep the row visible (disabled while starting,
    // disabled, or `download-required`), while Linux shows it only when the host reports a
    // self-updatable install (`supportsInstallOnQuit`, e.g. writable AppImage).
    function canInstallOnQuit(state) {
        return state != null ? Boolean(state.supportsInstallOnQuit) : isMacOrWindows;
    }
    const settingsEntries = [];
    if (isDesktop) {
        settingsEntries.push({
            id: "settings-auto-check",
            title: I18n.T("autoCheck.title"),
            description: I18n.T("autoCheck.description"),
        });
        // Host `contrib::settings_search` dynamically gates this entry on `supports_install_on_quit`,
        // so writable Linux AppImages waking during `View::Starting` still become searchable once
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

    // A download or staging step under way, in concise words for the Check for updates row:
    // version and transferred MB (or the staging step) without repeating the button's verb or
    // percent. `null` while idle or checking (when the button's spinner carries the status).
    function progressLine(state) {
        if (!state || state.phase === "checking") {
            return null;
        }
        // Behind a ready update, a newer release stages: name that one.
        const staging = state.stagingVersion || state.version || "";
        const versionLabel = staging ? I18n.T("toast.staging.description", { version: staging }) : "";
        const stage = state.stage;
        if (!stage) {
            return state.phase === "downloading" && versionLabel ? versionLabel : null;
        }
        if (stage === "downloading" && state.totalBytes) {
            const mb = (bytes) => (bytes / 1000000).toFixed(1);
            const bytes = I18n.T("row.downloading.bytes", {
                done: mb(state.bytesDownloaded || 0),
                total: mb(state.totalBytes),
            });
            return versionLabel ? `${versionLabel} · ${bytes}` : bytes;
        }
        if (stage === "patching" || stage === "unpacking") {
            return versionLabel ? `${I18n.T("toast.applying.title")} · ${versionLabel}` : I18n.T("toast.applying.title");
        }
        if (stage === "verifying") {
            return versionLabel ? `${I18n.T("toast.verifying.title")} · ${versionLabel}` : I18n.T("toast.verifying.title");
        }
        return null;
    }

    ctx.AddSettingsPage({
        id: "updates",
        page: "general",
        title: I18n.T("section.title"),
        entries: settingsEntries,
        render(v) {
            const state = Updater.State();
            const current = getAction()(state, windowState);
            const line = progressLine(state);
            const busy = state != null && (state.phase === "checking" || state.phase === "downloading" || state.phase === "installing");
            const updaterDisabled = state == null || state.phase === "disabled";
            const showInstallOnQuit = canInstallOnQuit(state);
            const installOnQuitDisabled = updaterDisabled || state.phase === "download-required";
            const autoCheckOn = boolPref(autoCheck.Get(), true);
            const quitOn = boolPref(installOnQuit.Get(), false);
            return v.Memo(
                "updates",
                `${current.label}:${current.description || ""}:${current.run || ""}:${updaterDisabled}:${showInstallOnQuit}:${installOnQuitDisabled}:${autoCheckOn}:${quitOn}:${changed.Version()}:${I18n.Locale().id}:${line || ""}:${busy}`,
                () =>
                    getView().section(I18n, v, {
                        showAutoCheck: isDesktop,
                        showInstallOnQuit,
                        autoCheck: autoCheckOn,
                        autoCheckDisabled: updaterDisabled,
                        installOnQuit: quitOn,
                        installOnQuitDisabled,
                        label: current.label,
                        description: current.description,
                        progressLine: line,
                        busy,
                        // Disabled while the action runs, or with no updater in this build.
                        enabled: current.run != null && state != null,
                        toggleAutoCheck(on) {
                            autoCheck.Set({ enabled: on });
                        },
                        toggleInstallOnQuit(on) {
                            installOnQuit.Set({ enabled: on });
                        },
                        run() {
                            const run = getAction()(Updater.State(), windowState).run;
                            // The host runs a check with its own progress toast, as the app menu's.
                            if (run === "check" && Commands.Run("updater.check")) {
                                return;
                            }
                            if (run) {
                                act(run);
                            }
                        },
                    })
            );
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
            installed(state.version, false);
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
        dispatchWindow({ type: "disposed" });
    });
});
