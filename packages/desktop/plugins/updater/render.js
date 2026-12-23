let _view = null;
function getView() {
    return _view || (_view = require("./view.js"));
}

function create(deps) {
    const {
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
    } = deps;

    // Match `updater_fallback.rs`: macOS and Windows keep the row visible (disabled while starting,
    // disabled, or `download-required`), while Linux shows it only when the host reports a
    // self-updatable install (`supportsInstallOnQuit`, e.g. writable AppImage).
    function canInstallOnQuit(state) {
        return state != null ? Boolean(state.supportsInstallOnQuit) : isMacOrWindows;
    }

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

    function settings(v) {
        const state = Updater.State();
        const current = getAction()(state, shared.window);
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
                        const run = getAction()(Updater.State(), shared.window).run;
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
    }

    return {
        settings,
    };
}

module.exports = { create };
