let _machine = null;
function getMachine() {
    return _machine || (_machine = require("./machine.js"));
}

function create(deps) {
    const {
        I18n,
        Updater,
        Toast,
        App,
        changed,
        shared,
    } = deps;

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
        const [next, effects] = getMachine().transition(shared.window, event);
        shared.window = next;
        changed.Fire();
        for (const effect of effects) {
            runWindow(effect);
        }
    }

    // No updater in this build answers that nothing can check or install.
    function act(name) {
        dispatchWindow({ type: "action.requested", action: name, available: Updater.State() != null });
    }

    return {
        act,
        installed,
        dispatchWindow,
    };
}

module.exports = { create };
