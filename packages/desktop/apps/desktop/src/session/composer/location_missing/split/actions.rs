//! Unloaded-state enqueue, cancellation, replay execution, and placeholder-render helpers for the
//! split `wasm32` `composer_guards` chunk.

#![deny(unsafe_code)]

use opencode_kit::servers::ServerKey;
use opencode_ui::palette::Pal;
use rune::machine::Attempt;
use rune::{Cx, El, Tx, el};

use super::super::gone;
use super::super::sync::{Kind, Location};
use super::lazy::{
    is_slot_stale, mark_stale, maybe_schedule_background_load, request_load,
    restore_phase_if_idle, schedule_poll_now,
};
use super::pending::{
    GuardOrigin, PendingDeepLinkDrain, PendingLocationAction, PendingRecover,
    ReplayBatch, SURFACE_NAME, deep_link_surface_is_clear, surface_is_clear,
};
use super::ui;
use super::{COMPOSER_GUARDS_SPLIT, ComposerGuardsModule};
use crate::App;
use crate::project_switcher::WorktreePick;
use crate::surfaces::split::{push_bounded, toast_load_failure};

pub(crate) fn enqueue_location_recover(s: &mut App, location: Location) {
    let target_sid = (location.kind == Kind::Session).then(|| location.id.clone());
    let origin = Box::new(GuardOrigin::capture(
        s,
        Some(ServerKey::new(&location.server)),
        target_sid.as_deref(),
    ));
    let stale = {
        let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
        if is_slot_stale(st) {
            mark_stale(st);
            true
        } else {
            if !st.lazy.pending_recover.iter().any(|i| i.location == location) {
                drop(push_bounded(&mut st.lazy.pending_recover, PendingRecover { origin, location }));
            }
            false
        }
    };
    s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
    if !stale { request_load(s, false, None); }
}

fn enqueue_location_action(
    s: &mut App,
    build: impl FnOnce(Box<GuardOrigin>) -> PendingLocationAction,
    tx: &mut Tx,
) {
    let item = build(Box::new(GuardOrigin::capture(s, None, None)));
    let stale = {
        let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
        if is_slot_stale(st) {
            mark_stale(st);
            true
        } else {
            drop(push_bounded(&mut st.lazy.pending_location, item));
            false
        }
    };
    s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
    if stale { toast_load_failure(s, SURFACE_NAME, true); } else { request_load(s, true, Some(tx)); }
}

pub(crate) fn enqueue_picker_settled(s: &mut App, attempt: Attempt, directory: Option<String>, tx: &mut Tx) {
    enqueue_location_action(s, |origin| PendingLocationAction::PickerSettled { origin, attempt, directory }, tx);
}

pub(crate) fn enqueue_worktree_picked(s: &mut App, pick: WorktreePick, tx: &mut Tx) {
    enqueue_location_action(s, |origin| PendingLocationAction::WorktreePicked { origin, pick }, tx);
}

pub(crate) fn has_pending_deep_link(s: &App) -> bool {
    s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_some_and(|st| st.lazy.pending_deep_link.is_some())
}

pub(crate) fn request_deep_links_drain(s: &mut App, tx: &mut Tx) {
    let has = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_some_and(|st| st.lazy.pending_deep_link.is_some());
    if !has {
        let origin = Box::new(GuardOrigin::capture(s, None, None));
        let queued = {
            let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
            if is_slot_stale(st) {
                false
            } else {
                st.lazy.pending_deep_link = Some(PendingDeepLinkDrain { origin });
                true
            }
        };
        if queued { s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT); }
    }
    request_load(s, false, Some(tx));
}

/// Drops queued guard actions tied to a forgotten or torn-down server (or peer alias).
pub(crate) fn cancel_for_server(s: &mut App, server: &ServerKey) {
    let result = s.kernel.slots.try_get_mut_untracked(&COMPOSER_GUARDS_SPLIT).map(|st| {
        let mut changed = false;
        let before_rec = st.lazy.pending_recover.len();
        st.lazy.pending_recover.retain(|i| !i.belongs_to_server(server));
        changed |= st.lazy.pending_recover.len() != before_rec;
        let before_loc = st.lazy.pending_location.len();
        st.lazy.pending_location.retain(|i| !i.belongs_to_server(server));
        changed |= st.lazy.pending_location.len() != before_loc;
        if st.lazy.pending_deep_link.as_ref().is_some_and(|i| i.belongs_to_server(server)) {
            st.lazy.pending_deep_link = None;
            changed = true;
        }
        if changed { restore_phase_if_idle(st); }
        changed
    });
    if result == Some(true) {
        s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
    }
}

pub(crate) fn render_location_panel(s: &App, p: &Pal) -> El {
    let Some((kind, ..)) = gone(s) else { return el() };
    let split = s.kernel.slots.get(&COMPOSER_GUARDS_SPLIT);
    maybe_schedule_background_load(s);
    if split.slot.value().is_some() { schedule_poll_now(s); }
    ui::location_panel(split, p, kind == Kind::Draft)
}

pub(crate) fn render_deep_link_dialog(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let split = s.kernel.slots.get(&COMPOSER_GUARDS_SPLIT);
    maybe_schedule_background_load(s);
    if split.slot.value().is_some() { schedule_poll_now(s); }
    ui::deep_link_dialog(s, split, p, cx)
}

pub(super) fn execute_batch(s: &mut App, module: ComposerGuardsModule, batch: ReplayBatch, tx: &mut Tx) -> bool {
    match batch {
        ReplayBatch::LocationRecover(item) => {
            if !item.is_valid(s) { return false; }
            (module.location_recover)(s, &item.location);
            true
        }
        ReplayBatch::LocationAction(item) => {
            if !item.is_valid(s) { return false; }
            if !surface_is_clear(s) {
                s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT).lazy.pending_location.push_front(item);
                return false;
            }
            let now = *s.clock;
            let _polled = (module.location_poll_card)(s, now, tx);
            match item {
                PendingLocationAction::PickerSettled { attempt, directory, .. } => {
                    (module.location_picker_settled)(s, attempt, directory, tx);
                }
                PendingLocationAction::WorktreePicked { pick, .. } => {
                    (module.location_worktree_picked)(s, pick, tx);
                }
            }
            true
        }
        ReplayBatch::DeepLinkDrain(item) => {
            if !item.is_valid(s) { return false; }
            if !deep_link_surface_is_clear(s) {
                s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT).lazy.pending_deep_link = Some(item);
                return false;
            }
            (module.deep_links_drain)(s, tx)
        }
    }
}
