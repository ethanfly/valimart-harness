//! Lazy Wasm split boundary (`#[rune::split("composer_guards")]`) shared by the rare composer
//! recovery and deep-link UIs: `location_missing` (card/view/move lifecycle and catalog recovery)
//! and `deep_links` (confirmation dialog and link drain on `wasm32`).
//!
//! Lightweight slots (`LOCATION_MISSING`, `LOOKUPS`)
//! and `O(1)` fast-path predicates stay eager in `main.wasm` so idle sessions never download this
//! chunk. On native desktop and unsplit web builds, [`eager_module`] returns the `OnceLock`-cached
//! `Copy` vtable synchronously with zero deferral.

// `deny` instead of `forbid`: `#[rune::split]` expands `#[allow(unsafe_code)]` with
// `#[unsafe(link_section)]` / `extern "C"` under `all(target_arch = "wasm32", rune_wasm_split)`.
#![deny(unsafe_code)]

#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
mod actions;
pub(crate) mod location;
#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
mod pending;
#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
mod ui;
mod vtable;

#[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
use std::sync::OnceLock;

use opencode_kernel::Slot;
use rune::Waker;
use rune::split::{SplitSlot, slot};

use crate::App;
use crate::surfaces::split::LoadPhase;
pub(crate) use vtable::ComposerGuardsModule;

/// Per-window split slot and lazy coordination state (`0` new `App` fields).
pub(super) static COMPOSER_GUARDS_SPLIT: Slot<ComposerGuardsSplit> = Slot::new_untracked_mut();

/// Per-window loader slot and lazy coordination state stored in [`COMPOSER_GUARDS_SPLIT`].
pub(crate) struct ComposerGuardsSplit {
    #[cfg_attr(not(all(target_arch = "wasm32", rune_wasm_split)), allow(dead_code))]
    slot: SplitSlot<ComposerGuardsModule>,
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    lazy: lazy::State,
    #[cfg_attr(not(all(target_arch = "wasm32", rune_wasm_split)), allow(dead_code))]
    phase: LoadPhase,
}

impl Default for ComposerGuardsSplit {
    fn default() -> Self {
        Self {
            slot: slot(load_composer_guards_module),
            #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
            lazy: lazy::State::default(),
            phase: LoadPhase::Idle,
        }
    }
}

#[rune::split("composer_guards")]
pub(crate) async fn load_composer_guards_module() -> ComposerGuardsModule {
    vtable::build_module()
}

#[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
#[inline]
pub(crate) fn eager_module() -> ComposerGuardsModule {
    static MOD: OnceLock<ComposerGuardsModule> = OnceLock::new();
    *MOD.get_or_init(vtable::build_module)
}

#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
#[inline]
pub(crate) fn ready_module(s: &App) -> Option<ComposerGuardsModule> {
    let st = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT)?;
    (st.phase == LoadPhase::Initialized).then(|| st.slot.value().copied()).flatten()
}

/// Wires the window waker (and, on split `wasm32`, a `jobs.poll`-backed `App::deliverer` wake so
/// chunk completion and retry deadlines run even while `location_missing.poll` is gated by
/// `SKIP_QUIET`).
pub(super) fn setup_waker(s: &mut App, w: Waker) {
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    {
        rune::split::set_stale_build_waker(w);
        lazy::setup_waker(s);
    }
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    {
        rune::split::set_stale_build_waker(w.clone());
        let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
        st.slot.set_waker(w);
        st.phase = LoadPhase::Initialized;
    }
}

#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
pub(crate) mod lazy {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use rune::{Tx, Waker};

    use super::super::LOCATION_MISSING;
    use super::actions::execute_batch;
    pub(crate) use super::actions::{
        cancel_for_server,
        enqueue_location_recover, enqueue_picker_settled,
        enqueue_worktree_picked,
        has_pending_deep_link,
        render_deep_link_dialog,
        render_location_panel,
        request_deep_links_drain,
    };
    pub(crate) use super::pending::server_key_allowed;
    use super::pending::{
        PendingDeepLinkDrain, PendingLocationAction, PendingRecover,
        ReplayBatch, SURFACE_NAME, WakeGate,
        arm_wake_timer, deep_link_surface_is_clear, surface_is_clear,
    };
    use super::{COMPOSER_GUARDS_SPLIT, ComposerGuardsModule, ComposerGuardsSplit, ready_module};
    use crate::App;
    use crate::jobs::Apply;
    use crate::surfaces::split::{LoadPhase, slot_failed_stale, toast_load_failure, wake_app};

    #[derive(Default)]
    pub(super) struct State {
        pub(super) schedule_poll: Option<Waker>,
        pub(super) wake_gate: Arc<WakeGate>,
        pub(super) pending_recover: VecDeque<PendingRecover>,
        pub(super) pending_location: VecDeque<PendingLocationAction>,
        pub(super) pending_deep_link: Option<PendingDeepLinkDrain>,
        explicit_request: bool,
        failure_toast_shown: bool,
    }

    impl State {
        fn has_replayable_pending(&self) -> bool {
            !self.pending_recover.is_empty()
                || !self.pending_location.is_empty()
                || self.pending_deep_link.is_some()
        }
    }

    #[derive(Clone, Copy)]
    enum Outcome {
        Pending { loading: bool },
        Failed { stale: bool, show_toast: bool },
        Ready { became_ready: bool },
    }

    #[derive(Default)]
    struct PrunePlan {
        invalid_recover: Vec<bool>,
        invalid_location: Vec<bool>,
        drop_deep_link: bool,
    }

    impl PrunePlan {
        fn any(&self) -> bool {
            self.invalid_recover.iter().any(|&b| b)
                || self.invalid_location.iter().any(|&b| b)
                || self.drop_deep_link
        }
    }

    struct PollStep {
        changed: bool,
        outcome: Outcome,
        module: Option<ComposerGuardsModule>,
        batch: Option<ReplayBatch>,
    }

    fn touch_active_guard_slots(s: &App) {
        if s.kernel.slots.try_untracked(&LOCATION_MISSING).is_some_and(|st| st.is_active()) {
            s.kernel.slots.touch(&LOCATION_MISSING);
        }
    }

    pub(super) fn is_slot_stale(st: &ComposerGuardsSplit) -> bool {
        matches!(st.phase, LoadPhase::Failed { stale: true }) || slot_failed_stale(&st.slot) == Some(true)
    }

    fn has_lazy_retry_surface(lazy: &State) -> bool {
        !lazy.pending_location.is_empty()
    }

    pub(super) fn restore_phase_if_idle(st: &mut ComposerGuardsSplit) {
        if st.lazy.has_replayable_pending() { return; }
        st.lazy.explicit_request = false;
        if matches!(st.phase, LoadPhase::Failed { stale: false }) {
            st.phase = LoadPhase::Idle;
            return;
        }
        if st.phase.is_requested() && !st.slot.is_loading() && !st.slot.is_waiting_retry() {
            st.phase = slot_failed_stale(&st.slot).map_or(LoadPhase::Idle, |stale| LoadPhase::Failed { stale });
        }
    }

    fn drive_requested(st: &mut ComposerGuardsSplit, tx: &mut Tx) -> bool {
        let LoadPhase::Requested { retry } = st.phase else { return false };
        if st.slot.is_idle() {
            st.phase = LoadPhase::Requested { retry: false };
            return st.slot.load(tx);
        }
        if retry && slot_failed_stale(&st.slot) == Some(false) {
            st.phase = LoadPhase::Requested { retry: false };
            return st.slot.retry(tx);
        }
        false
    }

    pub(super) fn mark_stale(st: &mut ComposerGuardsSplit) -> bool {
        let was_stale = matches!(st.phase, LoadPhase::Failed { stale: true });
        st.phase = LoadPhase::Failed { stale: true };
        st.lazy.explicit_request = false;
        st.lazy.wake_gate.disarm();
        let had_recover = !st.lazy.pending_recover.is_empty();
        st.lazy.pending_recover.clear();
        let had_location = !st.lazy.pending_location.is_empty();
        st.lazy.pending_location.clear();
        let had_dl = st.lazy.pending_deep_link.take().is_some();
        !was_stale || had_recover || had_location || had_dl
    }

    fn compute_prune(s: &App, st: &ComposerGuardsSplit) -> PrunePlan {
        PrunePlan {
            invalid_recover: st.lazy.pending_recover.iter().map(|i| !i.is_valid(s)).collect(),
            invalid_location: st.lazy.pending_location.iter().map(|i| !i.is_valid(s)).collect(),
            drop_deep_link: st.lazy.pending_deep_link.as_ref().is_some_and(|i| !i.is_valid(s)),
        }
    }

    fn retain_by_invalid<T>(queue: &mut VecDeque<T>, invalid: &[bool]) -> bool {
        if !invalid.iter().any(|&b| b) { return false; }
        let mut it = invalid.iter().copied();
        let before = queue.len();
        queue.retain(|_| !it.next().unwrap_or(false));
        queue.len() != before
    }

    fn apply_prune(st: &mut ComposerGuardsSplit, plan: &PrunePlan) -> bool {
        let mut changed = retain_by_invalid(&mut st.lazy.pending_recover, &plan.invalid_recover);
        changed |= retain_by_invalid(&mut st.lazy.pending_location, &plan.invalid_location);
        if plan.drop_deep_link { changed |= st.lazy.pending_deep_link.take().is_some(); }
        if changed { restore_phase_if_idle(st); }
        changed
    }

    #[derive(Clone, Copy, Default)]
    struct Eligibility {
        location: bool,
        deep_link: bool,
    }

    impl Eligibility {
        fn capture(s: &App) -> Self {
            Self {
                location: surface_is_clear(s),
                deep_link: deep_link_surface_is_clear(s),
            }
        }
    }

    /// Pops only the single highest-priority eligible replay item; lower-priority items and items
    /// temporarily gated by Settings, a permission/question dock, or a popup/overlay stay queued.
    fn pop_next_eligible(lazy: &mut State, elig: Eligibility) -> Option<ReplayBatch> {
        if let Some(item) = lazy.pending_recover.pop_front() { return Some(ReplayBatch::LocationRecover(item)); }
        if elig.location && let Some(item) = lazy.pending_location.pop_front() { return Some(ReplayBatch::LocationAction(item)); }
        if elig.deep_link && let Some(item) = lazy.pending_deep_link.take() { return Some(ReplayBatch::DeepLinkDrain(item)); }
        None
    }

    fn has_eligible_pending(s: &App, st: &ComposerGuardsSplit, elig: Eligibility) -> bool {
        st.lazy.pending_recover.iter().any(|i| i.is_valid(s))
            || (elig.deep_link && st.lazy.pending_deep_link.as_ref().is_some_and(|i| i.is_valid(s)))
            || (elig.location && st.lazy.pending_location.iter().any(|i| i.is_valid(s)))
    }

    fn schedule_if_eligible(s: &App) {
        let eligible = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_some_and(|st| {
            st.phase == LoadPhase::Initialized
                && st.slot.value().is_some()
                && st.lazy.has_replayable_pending()
                && has_eligible_pending(s, st, Eligibility::capture(s))
        });
        if eligible { schedule_poll_now(s); }
    }

    #[inline]
    pub(crate) fn ready_tracked(s: &App) -> Option<ComposerGuardsModule> {
        let st = s.kernel.slots.get(&COMPOSER_GUARDS_SPLIT);
        (st.phase == LoadPhase::Initialized).then(|| st.slot.value().copied()).flatten()
    }

    pub(super) fn setup_waker(s: &mut App) {
        let queued = Arc::new(AtomicBool::new(false));
        let deliver = Mutex::new(s.deliverer());
        let schedule: Waker = Arc::new(move || {
            if queued.swap(true, Ordering::AcqRel) { return; }
            let clear = Arc::clone(&queued);
            let job: Apply = Box::new(move |app: &mut App, tx: &mut Tx| {
                clear.store(false, Ordering::Release);
                let _polled = poll(app, tx);
            });
            match deliver.lock() {
                Ok(send) => send(job),
                Err(poisoned) => (poisoned.into_inner())(job),
            }
        });
        let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
        st.lazy.schedule_poll = Some(Arc::clone(&schedule));
        st.slot.set_waker(schedule);
    }

    pub(super) fn schedule_poll_now(s: &App) {
        if let Some(schedule) = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).and_then(|st| st.lazy.schedule_poll.clone()) {
            schedule();
        } else {
            s.later(Box::new(|app: &mut App, tx: &mut Tx| { let _polled = poll(app, tx); }));
        }
    }

    fn sync_wake_timer(s: &App, now: f64) {
        let Some(st) = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT) else { return };
        let Some(due) = st.slot.next_wake_at().filter(|d| d.is_finite()) else {
            st.lazy.wake_gate.disarm();
            return;
        };
        if let Some(schedule) = st.lazy.schedule_poll.clone() {
            arm_wake_timer(&st.lazy.wake_gate, schedule, due, now);
        }
    }

    pub(super) fn request_load(s: &mut App, explicit: bool, mut tx: Option<&mut Tx>) {
        if ready_module(s).is_some() { return; }
        let needs_waker = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_none_or(|st| st.lazy.schedule_poll.is_none());
        if needs_waker && rune::Tracked::untracked(&s.waker).is_some() {
            setup_waker(s);
        }
        let (changed, settled, became_stale) = {
            let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
            let (mut changed, mut became_stale) = (false, false);
            if is_slot_stale(st) {
                if explicit {
                    let stale_changed = mark_stale(st);
                    became_stale = stale_changed;
                    changed |= stale_changed;
                }
            } else {
                st.lazy.explicit_request |= explicit;
                match st.phase {
                    LoadPhase::Idle => {
                        let retry = slot_failed_stale(&st.slot) == Some(false);
                        if retry {
                            st.lazy.failure_toast_shown = false;
                            st.lazy.wake_gate.disarm();
                        }
                        st.phase = LoadPhase::Requested { retry };
                        changed = true;
                    }
                    LoadPhase::Failed { stale: false } if explicit => {
                        st.lazy.failure_toast_shown = false;
                        st.lazy.wake_gate.disarm();
                        st.phase = LoadPhase::Requested { retry: true };
                        changed = true;
                    }
                    LoadPhase::Requested { .. } | LoadPhase::Initialized | LoadPhase::Failed { .. } => {}
                }
                if let Some(tx_ref) = tx.as_deref_mut() {
                    changed |= drive_requested(st, tx_ref);
                }
            }
            (changed, st.slot.value().is_some() || st.slot.is_failed(), became_stale)
        };
        if changed {
            s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
            touch_active_guard_slots(s);
        }
        if became_stale { toast_load_failure(s, SURFACE_NAME, true); return; }
        if let Some(tx_ref) = tx {
            if settled {
                let _polled = poll(s, tx_ref);
            } else {
                sync_wake_timer(s, tx_ref.clock());
                if changed { wake_app(s); }
            }
        } else if changed || settled {
            schedule_poll_now(s);
            wake_app(s);
        }
    }

    pub(crate) fn request_background_load(s: &mut App, tx: &mut Tx) {
        request_load(s, false, Some(tx));
    }

    pub(crate) fn maybe_schedule_background_load(s: &App) {
        let should = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_none_or(|st| {
            st.phase == LoadPhase::Idle
                && (st.slot.is_idle() || slot_failed_stale(&st.slot) == Some(false))
        });
        if should {
            s.later(Box::new(|app: &mut App, tx: &mut Tx| request_load(app, false, Some(tx))));
        }
    }

    pub(super) fn retry_load(s: &mut App, tx: &mut Tx) {
        request_load(s, true, Some(tx));
    }

    /// True when an active guard slot outside `st.lazy` exposes a visible Retry control.
    fn has_external_retry_surface(s: &App) -> bool {
        let _paused = rune::tracked::Paused::new();
        crate::location_missing::replaces_composer(s)
            || crate::deep_links::asking(s)
    }

    /// True when a per-tick background caller would immediately re-request a load if `phase`
    /// returned to `Idle` while the slot is still transiently failed.
    fn bg_caller_active(s: &App) -> bool {
        let _paused = rune::tracked::Paused::new();
        super::super::has_card_or_running(s)
            || super::super::is_missing_ignoring_dock(s)
            || s.services.deep_links.has_waiting_or_prompt()
    }

    fn clear_headless_failed(st: &mut ComposerGuardsSplit, external_retry: bool, bg_active: bool) -> bool {
        let previous = st.phase;
        let has_retry_ui = external_retry || has_lazy_retry_surface(&st.lazy);
        st.phase = if !has_retry_ui && !bg_active && !st.lazy.has_replayable_pending() {
            LoadPhase::Idle
        } else {
            LoadPhase::Failed { stale: false }
        };
        previous != st.phase
    }

    fn step_slot(s: &mut App, plan: &PrunePlan, elig: Eligibility, tx: &mut Tx) -> PollStep {
        let check_retry_ui = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_some_and(|st| {
            st.phase != LoadPhase::Initialized
                && (plan.any()
                    || !st.lazy.has_replayable_pending())
        });
        let external_retry = check_retry_ui && has_external_retry_surface(s);
        let bg_active = check_retry_ui && bg_caller_active(s);
        let st = s.kernel.slots.get_or_default_mut_untracked(&COMPOSER_GUARDS_SPLIT);
        let mut changed = apply_prune(st, plan);
        changed |= drive_requested(st, tx);
        if st.phase != LoadPhase::Initialized {
            changed |= st.slot.poll(tx);
        }
        if let Some(module) = st.slot.value().copied() {
            let became_ready = st.phase != LoadPhase::Initialized;
            if became_ready {
                st.phase = LoadPhase::Initialized;
                st.lazy.explicit_request = false;
                st.lazy.failure_toast_shown = false;
                st.lazy.wake_gate.disarm();
            }
            let batch = pop_next_eligible(&mut st.lazy, elig);
            changed |= became_ready || batch.is_some();
            return PollStep { changed, outcome: Outcome::Ready { became_ready }, module: Some(module), batch };
        }
        if let Some(stale) = slot_failed_stale(&st.slot) {
            st.lazy.wake_gate.disarm();
            let had_valid = st.lazy.has_replayable_pending();
            let transitioned = !matches!(st.phase, LoadPhase::Failed { stale: prev } if prev == stale);
            let show_toast = transitioned && had_valid && st.lazy.explicit_request && !st.lazy.failure_toast_shown;
            let cleared = if stale {
                mark_stale(st)
            } else {
                clear_headless_failed(st, external_retry, bg_active)
            };
            st.lazy.explicit_request = false;
            if transitioned { st.lazy.failure_toast_shown |= show_toast; }
            return PollStep { changed: changed || cleared || transitioned, outcome: Outcome::Failed { stale, show_toast }, module: None, batch: None };
        }
        let loading = st.slot.is_loading() || st.slot.is_waiting_retry() || st.slot.next_wake_at().is_some();
        PollStep { changed, outcome: Outcome::Pending { loading }, module: None, batch: None }
    }

    pub(crate) fn poll(s: &mut App, tx: &mut Tx) -> bool {
        let Some((needs_step, plan, elig)) = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).map(|st| {
            let has_pending = st.lazy.has_replayable_pending();
            let plan = if has_pending { compute_prune(s, st) } else { PrunePlan::default() };
            let elig = if has_pending { Eligibility::capture(s) } else { Eligibility::default() };
            let needs_step = st.phase.is_requested()
                || st.slot.is_loading()
                || st.slot.is_waiting_retry()
                || (st.phase != LoadPhase::Initialized && st.slot.value().is_some())
                || (st.phase == LoadPhase::Initialized && has_eligible_pending(s, st, elig));
            (needs_step, plan, elig)
        }) else { return false };
        if !needs_step {
            let mut changed = false;
            if plan.any()
                && let Some(pruned) = s
                    .kernel
                    .slots
                    .try_get_mut_untracked(&COMPOSER_GUARDS_SPLIT)
                    .map(|st| apply_prune(st, &plan))
            {
                changed |= pruned;
            }
            let check_headless = s.kernel.slots.try_untracked(&COMPOSER_GUARDS_SPLIT).is_some_and(|st| {
                matches!(st.phase, LoadPhase::Failed { stale: false })
                    && !st.lazy.has_replayable_pending()
            });
            if check_headless
                && !has_external_retry_surface(s)
                && !bg_caller_active(s)
                && let Some(cleared) = s
                    .kernel
                    .slots
                    .try_get_mut_untracked(&COMPOSER_GUARDS_SPLIT)
                    .map(|st| clear_headless_failed(st, false, false))
            {
                changed |= cleared;
            }
            if changed {
                s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
            }
            return changed;
        }
        let step = step_slot(s, &plan, elig, tx);
        if step.changed {
            s.kernel.slots.touch(&COMPOSER_GUARDS_SPLIT);
            touch_active_guard_slots(s);
        }
        match step.outcome {
            Outcome::Pending { loading } => {
                if loading { sync_wake_timer(s, tx.clock()); }
                step.changed
            }
            Outcome::Failed { stale, show_toast } => {
                if show_toast { toast_load_failure(s, SURFACE_NAME, stale); }
                step.changed
            }
            Outcome::Ready { became_ready } => {
                let Some(module) = step.module else { return step.changed };
                let mut replayed = false;
                if became_ready {
                    if s.kernel.slots.try_untracked(&LOCATION_MISSING).is_some_and(|st| st.is_active()) {
                        let now = *s.clock;
                        replayed |= (module.location_poll_card)(s, now, tx);
                    }
                    if crate::deep_links::asking(s) { wake_app(s); }
                }
                if let Some(batch) = step.batch {
                    replayed |= execute_batch(s, module, batch, tx);
                }
                schedule_if_eligible(s);
                step.changed || became_ready || replayed
            }
        }
    }
}
