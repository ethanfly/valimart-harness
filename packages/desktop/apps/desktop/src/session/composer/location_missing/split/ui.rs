//! Visible `LazyView` loading/failure placeholders and Retry/Reload prompts for the split `wasm32`
//! `composer_guards` chunk (`location_missing` and `deep_links`).

#![deny(unsafe_code)]

use opencode_i18n::t;
use opencode_ui::palette::{Elevate, Pal, kit};
use opencode_ui::style::dock_w;
use opencode_ui::widgets::{
    BODY, BODY_MED, DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal,
};
use rune::lazy::{LazyError, LazyState, LazyView};
use rune::split::SplitError;
use rune::{Cx, El, Tx, col, row, text};
use rune_kit::ButtonVariant;

use super::ComposerGuardsSplit;
use super::lazy::retry_load;
use super::pending::SURFACE_NAME;
use crate::App;
use crate::surfaces::split::{reload_browser_page, skeleton_bar, toast_load_failure};

#[derive(Clone, Copy)]
pub(super) enum ErrKind {
    Stale,
    TimedOut,
    Other,
}

impl ErrKind {
    fn from_lazy(err: &LazyError<SplitError>) -> Self {
        match err {
            LazyError::Load(SplitError::Stale { .. }) => Self::Stale,
            LazyError::TimedOut => Self::TimedOut,
            LazyError::Load(_) => Self::Other,
        }
    }
}

#[derive(Clone, Copy)]
struct FailedSpec {
    label: &'static str,
    fail_key: &'static str,
    reload_key: &'static str,
    retry_key: &'static str,
    dismiss: Option<(&'static str, &'static str, fn(&mut App, &mut Tx))>,
}

fn skeleton_lines(p: &Pal, key: &'static str, w1: f32, w2: f32, pad: f32) -> El {
    col()
        .key(key)
        .w_full()
        .padding(pad)
        .gap(8.0)
        .child(skeleton_bar(p, w1, 12.0, 0.7))
        .child(skeleton_bar(p, w2, 10.0, 0.42))
}

fn failed_body(p: &Pal, kind: ErrKind, spec: FailedSpec, pad: f32) -> El {
    let title = match kind {
        ErrKind::Stale => "A new version is available".to_owned(),
        ErrKind::TimedOut | ErrKind::Other => format!("Couldn't load {}", spec.label),
    };
    let detail = match kind {
        ErrKind::Stale => format!("Reload the page to open {} with the latest build.", spec.label),
        ErrKind::TimedOut => "Loading timed out. Check your connection and try again.".to_owned(),
        ErrKind::Other => "Check your connection and try again.".to_owned(),
    };
    let k = &kit(p);
    let primary = match kind {
        ErrKind::Stale => button(t!("rune.plugins.reload"), ButtonVariant::Contrast)
            .on_press(|s: &mut App, tx: &mut Tx| {
                tx.instant();
                if !reload_browser_page() {
                    toast_load_failure(s, SURFACE_NAME, true);
                }
            })
            .build(k)
            .key(spec.reload_key),
        ErrKind::TimedOut | ErrKind::Other => button(t!("common.retry"), ButtonVariant::Contrast)
            .on_press(|s: &mut App, tx: &mut Tx| {
                tx.instant();
                retry_load(s, tx);
            })
            .build(k)
            .key(spec.retry_key),
    };
    let secondary = spec.dismiss.map(|(label, key, on_dismiss)| {
        button(label, ButtonVariant::Neutral)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                tx.instant();
                on_dismiss(s, tx);
            })
            .build(k)
            .key(key)
    });
    col()
        .key(spec.fail_key)
        .w_full()
        .padding(pad)
        .gap(8.0)
        .child(text(title).font(BODY_MED).color(p.text).wrap().w_full())
        .child(text(detail).font(BODY).color(p.muted).wrap().w_full())
        .child(row().gap(8.0).pt(2.0).child(primary).children(secondary))
}

pub(super) fn location_panel(split: &ComposerGuardsSplit, p: &Pal, is_draft: bool) -> El {
    let title = if is_draft {
        t!("home.project.missing.title")
    } else {
        t!("session.location.unavailable")
    };
    let key = if is_draft { "draft-location-missing" } else { "session-location-missing" };
    let spec = FailedSpec {
        label: "location recovery",
        fail_key: "location-split-failed",
        reload_key: "location-split-reload",
        retry_key: "location-split-retry",
        dismiss: None,
    };
    let body = LazyView::new(&split.slot)
        .region("location-split-region", title)
        .region_role("group")
        .placeholder(|| skeleton_lines(p, "location-split-skeleton", 180.0, 260.0, 4.0))
        .failed(|err| failed_body(p, ErrKind::from_lazy(err), spec, 4.0))
        .ready(|_| skeleton_lines(p, "location-split-skeleton", 180.0, 260.0, 4.0))
        .finish()
        .w_full();
    col()
        .key(key)
        .role("group")
        .label_static(title)
        .w_full()
        .max_w(dock_w())
        .padding(12.0)
        .radius(10.0)
        .fill(p.bg_base)
        .elevate(p.raised)
        .child(body)
}

pub(super) fn deep_link_dialog(
    s: &App,
    split: &ComposerGuardsSplit,
    p: &Pal,
    cx: &Cx<App>,
) -> Vec<El> {
    let title = t!("deepLink.open.button");
    let spec = FailedSpec {
        label: "link confirmation",
        fail_key: "deep-link-split-failed",
        reload_key: "deep-link-split-reload",
        retry_key: "deep-link-split-retry",
        dismiss: Some((t!("common.cancel"), "deep-link-split-cancel", |s, tx| {
            crate::deep_links::decline_current(s, tx);
        })),
    };
    let body = LazyView::new(&split.slot)
        .region("deep-link-split-region", title)
        .region_role("group")
        .placeholder(|| skeleton_lines(p, "deep-link-split-skeleton", 180.0, 260.0, 16.0))
        .failed(|err| failed_body(p, ErrKind::from_lazy(err), spec, 16.0))
        .ready(|_| skeleton_lines(p, "deep-link-split-skeleton", 180.0, 260.0, 16.0))
        .finish()
        .w_full();
    let card = dialog_card(p, DialogKind::Form)
        .key("deep-link-card")
        .role("dialog")
        .label_static(title)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| {
            tx.instant();
            crate::deep_links::decline_current(s, tx);
        })
        .child(body);
    sized_modal(
        "deep-link",
        p,
        DialogSize::Normal,
        Fit::Content,
        dialog_window(cx, s.effective_zoom()),
        card,
    )
}
