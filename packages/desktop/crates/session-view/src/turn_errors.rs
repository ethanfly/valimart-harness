//! A turn's error, a retry's lines and the session's notices, as Desktop draws them
//! (`session-timeline-row.tsx`: `Error`, `Retry`, `Notice`; `session-error.tsx`,
//! `session-retry.tsx`, `timeline-separator.tsx`).
//!
//! An error is a warning mark and its message, or for a spent allowance or budget one muted
//! line saying when it comes back, with Switch model for a budget. While the server waits to try
//! a step again, the turn's tail says what failed and counts down to the next attempt in place
//! (`timeline::tail`, from [`retry_copy_for`]).

use opencode_kit::model::{
    Assistant, Message, Notice, NoticeKind, Retry, StepError,
    is_default_effort, parse_iso_ms,
};
use rune::{El, Span, Tx, col, icon, row, text};

use crate::TimelineHost;
use crate::palette::Pal;
use crate::style::{UI, readable};

/// `2026-11-01T00:00:00Z` or with `.000` and a `+hh:mm` offset, in epoch ms.
pub fn parse_iso(t: &str) -> Option<i64> {
    if t.len() >= 19 { parse_iso_ms(t) } else { None }
}

pub use opencode_ui::style::moment;
use opencode_ui::model_labels::{agent_label, effort_label, speed_label};

/// Desktop's `unwrapErrorMessage`: a provider's JSON error envelope as `type: message`.
pub fn unwrap_error(message: &str) -> String {
    let text = message.strip_prefix("Error:").unwrap_or(message).trim();
    let read = |v: &str| -> Option<serde_json::Value> {
        let first: serde_json::Value = serde_json::from_str(v).ok()?;
        match first.as_str() {
            Some(inner) => serde_json::from_str(inner.trim()).ok(),
            None => Some(first),
        }
    };
    let json = read(text).or_else(|| {
        let (a, b) = (text.find('{')?, text.rfind('}')?);
        (b > a).then(|| read(&text[a..=b])).flatten()
    });
    let Some(env) = json.filter(|j| j.is_object()) else { return message.to_owned() };
    let e = &env["error"];
    let field = |k: &str| e[k].as_str().filter(|x| !x.is_empty());
    match (field("type"), field("message")) {
        (Some(t), Some(m)) => format!("{t}: {m}"),
        (None, Some(m)) => m.to_owned(),
        (Some(t), None) => t.to_owned(),
        _ => field("code")
            .or_else(|| env["message"].as_str())
            .or_else(|| e.as_str())
            .map_or_else(|| message.to_owned(), str::to_owned),
    }
}

/// A message with what's before its first colon in bold, as `SessionErrorMessage` sets it.
fn titled(p: &Pal, message: &str) -> El {
    let mut t = text(message.to_owned()).key("message").font(UI).color(p.text);
    if let Some(at) = message.find(':') {
        t = t.spans(vec![Span::new(0, at + 1).weight(530.0)]);
    }
    readable(p, t.wrap().grow(1.0).shrink().min_w(0.0))
}

fn mark(p: &Pal) -> El {
    // On the first line's middle, as `items-start` puts it beside 16 pt lines.
    icon(&rune_theme_opencode::icons::OUTLINE_HEXAGONAL_WARNING, 16.0).key("mark").color(p.danger)
}

/// Legacy refusals stay in history as failures without exposing subscription actions.
pub fn error<S: TimelineHost>(s: &S, p: &Pal, a: &Assistant) -> El {
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    { step_error_impl(s, p, a.failure(), a.error().unwrap_or(""), a.completed.unwrap_or(a.created)) }
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    { crate::compaction::split_bridge::step_error(s, p, &a.id, a.failure(), a.error().unwrap_or(""), a.completed.unwrap_or(a.created)) }
}

/// Renders a turn error from an assistant step or a failed `idle` message.
pub fn step_error<S: TimelineHost>(s: &S, p: &Pal, failure: Option<&StepError>, fallback: &str, base_ms: i64) -> El {
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    { step_error_impl(s, p, failure, fallback, base_ms) }
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    { crate::compaction::split_bridge::step_error(s, p, &base_ms.to_string(), failure, fallback, base_ms) }
}
pub(crate) fn step_error_impl<S: TimelineHost>(_s: &S, p: &Pal, failure: Option<&StepError>, fallback: &str, _base_ms: i64) -> El {
    // 旧会话保留失败事实，但不再生成订阅、购买链接或公共模型建议。网关错误仍展示原始原因。
    if failure.is_some_and(|e| matches!(e.kind.as_str(),
        "provider.free-limit" | "provider.go-limit" | "provider.go-access" | "provider.go-active" |
        "provider.budget-limit" | "provider.model-budget-limit" | "provider.chatgpt-limit" | "provider.chatgpt-workspace-limit")) {
        let message = opencode_i18n::t!("rune.send.failed");
        return row().key("error").w_full().gap(8.0).role("alert").label_static(message).child(mark(p)).child(titled(p, message));
    }
    let message = unwrap_error(failure.map_or(fallback, |f| f.message.as_str()));
    row().key("error").w_full().gap(8.0).role("alert").label(message.clone()).child(mark(p)).child(titled(p, &message))
}

fn retry_copy_secs(r: &Retry, secs: i64) -> (String, String) {
    let message = if r.message.contains("exceeded your current quota") && r.message.contains("gemini") {
        opencode_i18n::t!("ui.sessionTurn.retry.geminiHot").to_owned()
    } else {
        unwrap_error(&r.message)
    };
    let info = if secs > 0 {
        opencode_i18n::plural!("ui.sessionTurn.retry.attemptWaiting", secs, attempt = r.attempt)
    } else {
        opencode_i18n::t!("ui.sessionTurn.retry.attemptRetryingNow", attempt = r.attempt)
    };
    (message, info)
}

mod ops {
    use opencode_kit::model::Transcript;

    use crate::TimelineHost;
    use crate::run_state::SessionRunState;
    use crate::working::Working;

    pub(super) trait RetryOps: 'static {
        fn working_state(&self) -> &Working;
        fn working_state_mut(&mut self) -> &mut Working;
        fn now_ms_untracked(&self) -> i64;
        fn active_session_id(&self) -> Option<&str>;
        fn is_timeline_visible(&self) -> bool;
        fn session_revert(&self, session: &str) -> Option<&str>;
        fn is_session_stopped(&self, session: &str) -> bool;
        fn visit_transcript(&self, session: &str, f: &mut dyn FnMut(&Transcript));
        fn run_state(&self, session: &str) -> SessionRunState;
    }

    const _: Option<&dyn RetryOps> = None;

    impl<S: TimelineHost> RetryOps for S {
        fn working_state(&self) -> &Working { <S as TimelineHost>::working_state(self) }
        fn working_state_mut(&mut self) -> &mut Working { <S as TimelineHost>::working_state_mut(self) }
        fn now_ms_untracked(&self) -> i64 { <S as TimelineHost>::now_ms_untracked(self) }
        fn active_session_id(&self) -> Option<&str> { <S as TimelineHost>::active_session_id(self) }
        fn is_timeline_visible(&self) -> bool { <S as TimelineHost>::is_timeline_visible(self) }
        fn session_revert(&self, session: &str) -> Option<&str> { <S as TimelineHost>::session_revert(self, session) }
        fn is_session_stopped(&self, session: &str) -> bool { <S as TimelineHost>::is_session_stopped(self, session) }
        fn visit_transcript(&self, session: &str, f: &mut dyn FnMut(&Transcript)) { let _ = <S as TimelineHost>::with_transcript(self, session, f); }
        fn run_state(&self, session: &str) -> SessionRunState { <S as TimelineHost>::run_state(self, session) }
    }
}

#[inline(never)]
fn retry_copy_for_ops(s: &dyn ops::RetryOps, r: &Retry) -> (String, String) {
    let secs = s
        .working_state()
        .retry_shown
        .filter(|&(attempt, at, _)| attempt == r.attempt && at == r.at)
        .map_or_else(|| countdown(r.at, s.now_ms_untracked()), |(_, _, secs)| secs);
    retry_copy_secs(r, secs)
}

/// Retry lines driven by `Working::retry_shown` and an untracked millisecond fallback so
/// countdowns tick on exact `.5s` rounding boundaries without subscribing regions to 60 Hz `now_ms`.
#[inline]
pub fn retry_copy_for<S: TimelineHost>(s: &S, r: &Retry) -> (String, String) {
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    { retry_copy_for_ops(s, r) }
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    { crate::compaction::split_bridge::retry_copy(s, r) }
}
#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
pub(crate) fn retry_copy_impl<S: TimelineHost>(s: &S, r: &Retry) -> (String, String) { retry_copy_for_ops(s, r) }

/// Whole seconds to the next attempt, as Desktop rounds them.
fn countdown(at: i64, now: i64) -> i64 {
    if now >= at {
        return 0;
    }
    ((at - now) as f64 / 1000.0).round().max(0.0) as i64
}

#[inline(never)]
fn poll_ops(s: &mut dyn ops::RetryOps, tx: &mut Tx) -> bool {
    use crate::line_reveal::wake::{WakeEvent, apply_wake};
    use crate::run_state::{LiveActivity, open_retry};
    // Only the displayed retry owns a deadline. The outgoing hint is a frozen
    // copy inside the activity fade, even if the transcript is still busy.
    let host: &dyn ops::RetryOps = s;
    let retrying = host.active_session_id().filter(|_| host.is_timeline_visible() && tx.window_visible()).and_then(|id| {
        let revert = host.session_revert(id);
        if revert.is_some() || host.is_session_stopped(id) { return None; }
        let mut found = None;
        host.visit_transcript(id, &mut |t| {
            let Some(r) = open_retry(t, revert) else { return };
            if !t.busy() || t.messages.iter().rev().find(|m| !matches!(m, Message::Notice(_))).is_some_and(crate::run_state::aborted) { return; }
            found = Some((r.attempt, r.at));
        });
        let (attempt, at) = found?;
        if host.run_state(id).activity() != Some(LiveActivity::Retrying) { return None; }
        let now = host.now_ms_untracked();
        Some((attempt, at, countdown(at, now), now))
    });
    let shown = retrying.map(|(n, at, secs, _)| (n, at, secs));
    let changed = s.working_state().retry_shown != shown;
    if changed { s.working_state_mut().retry_shown = shown; }
    let event = match retrying {
        Some((_, at, secs, now)) if secs > 0 => {
            let next = (at - (secs * 1_000 - 500) + 1).min(at);
            WakeEvent::Arm { now: tx.clock(), wait: (next - now).max(1) as f64 / 1000.0 }
        }
        _ => WakeEvent::Disarm,
    };
    apply_wake(&s.working_state().retry_wake, event, tx);
    changed
}

/// Redraws the open session's countdown when its rounded second count changes, waking right after
/// each `.5s` rounding boundary (and `r.at`) so `poll` and `retry_copy_for` agree with zero
/// whole-second floor lag.
#[inline]
pub fn poll<S: TimelineHost>(s: &mut S, tx: &mut Tx) -> bool {
    poll_ops(s, tx)
}

/// Whether notice `n` draws as a divider.
pub fn is_divider(n: &Notice) -> bool {
    matches!(n.kind, NoticeKind::Moved { .. } | NoticeKind::Model { .. } | NoticeKind::Agent { .. })
}

/// A notice row; a divider at `run`.
pub fn notice<S: TimelineHost>(s: &S, p: &Pal, n: &Notice, run: crate::compaction::Run) -> El {
    notice_with(s, p, n, None, None, run)
}

/// Compact bare-mark notice row rendered inside an expanded `ContextGroup`'s `14 pt` nested rail.
pub fn grouped_notice<S: TimelineHost>(s: &S, p: &Pal, n: &Notice) -> El {
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    { grouped_notice_impl(s, p, n) }
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    { crate::compaction::split_bridge::grouped_notice(s, p, n) }
}
pub(crate) fn grouped_notice_impl<S: TimelineHost>(s: &S, p: &Pal, n: &Notice) -> El {
    crate::activity::notice_glyph::classic(s, p, session_of(s), n, &format!("notice-{}", n.id))
}

/// Like [`notice`], supporting paired agent+model switch dividers (`alongside`) and multi-switch
/// model comparison from the first switch's `previous` (`from`, `packages/session-ui/src/timeline-next/row.tsx:894-955`,
/// `separator.tsx:34-43`, `opencode#67519`).
pub fn notice_with<S: TimelineHost>(
    s: &S,
    p: &Pal,
    n: &Notice,
    alongside: Option<&Notice>,
    from: Option<&Notice>,
    run: crate::compaction::Run,
) -> El {
    notice_in_row(s, p, &format!("n-{}", n.id), n, alongside, from, run)
}

pub(crate) fn notice_in_row<S: TimelineHost>(
    s: &S, p: &Pal, row_key: &str, n: &Notice, alongside: Option<&Notice>, from: Option<&Notice>, run: crate::compaction::Run,
) -> El {
    #[cfg(not(all(target_arch = "wasm32", rune_wasm_split)))]
    { notice_in_row_impl(s, p, row_key, n, alongside, from, run) }
    #[cfg(all(target_arch = "wasm32", rune_wasm_split))]
    {
        if matches!(n.kind, NoticeKind::Idle(_)) { return col(); }
        crate::compaction::split_bridge::notice_in_row(s, p, crate::compaction::split_bridge::NoticeArgs { row_key, notice: n, alongside, from, run })
    }
}
pub(crate) fn notice_in_row_impl<S: TimelineHost>(
    s: &S, p: &Pal, row_key: &str, n: &Notice, alongside: Option<&Notice>, from: Option<&Notice>, run: crate::compaction::Run,
) -> El {
    match &n.kind {
        NoticeKind::Agent { .. } | NoticeKind::Model { .. } => switched_divider(s, p, n, alongside, from, run),
        NoticeKind::Moved { directory, .. } => {
            let words = row()
                .key("words")
                .gap(6.0)
                .center_y()
                .shrink()
                .min_w(0.0)
                .child(text(opencode_i18n::t!("ui.sessionTimeline.notice.movedTo")).key("label").font(UI).color(p.faint))
                .child(text(directory.clone()).key("value").font(UI).color(p.faint).truncate_fade().shrink().min_w(0.0));
            crate::compaction::divider_of(s, p, words, run)
        }
        // Background work reporting back is an event (`noticeEvent`): a subagent's a row of its
        // own, a shell's counted ("Finished 1 shell").
        NoticeKind::Finished(f) if f.subagent => match crate::activity::events::notice_event(n) {
            Some(e) => crate::activity::event_row::subagent(s, p, session_of(s), &e),
            None => col(),
        },
        NoticeKind::Finished(_) => {
            let key = format!("ev-{}", n.id);
            let open = s.expanded().contains(&key);
            let events: Vec<_> = crate::activity::events::notice_event(n).into_iter().collect();
            // The row its trigger draws in (`n-{id}` or pending `c-ev-{id}`): a press holds that while the list folds.
            let hold = format!("{row_key}/trigger");
            crate::activity::event_row::view_in_row(
                s,
                p,
                session_of(s),
                &key,
                row_key,
                &events,
                open,
                crate::disclosure::set_in_row::<S>(key.clone(), false, row_key.to_owned(), hold.clone(), 0.0),
                crate::disclosure::collapse_in_row::<S>(key.clone(), false, row_key.to_owned(), hold, 0.0),
            )
        }
        NoticeKind::Idle(_) => col(),
        NoticeKind::Instructions { .. } | NoticeKind::Restart | NoticeKind::Job { .. } | NoticeKind::Text(_) => {
            if s.timeline_tiles() {
                crate::activity::notice_glyph::tile(s, p, session_of(s), n, row_key)
            } else {
                crate::activity::notice_glyph::classic(s, p, session_of(s), n, row_key)
            }
        }
    }
}

#[inline(never)]
fn switched_divider_inner(
    p: &Pal,
    n: &Notice,
    alongside: Option<&Notice>,
    from: Option<&Notice>,
    run: crate::compaction::Run,
    model_name: &dyn Fn(&opencode_kit::model::ModelRef) -> String,
    speed_switch_of: &dyn Fn(&opencode_kit::model::ModelRef, &opencode_kit::model::ModelRef) -> Option<Option<String>>,
) -> El {
    let pair = [Some(n), alongside];
    let agent = pair.iter().flatten().find_map(|x| match &x.kind {
        NoticeKind::Agent { agent, .. } => Some(agent.as_str()),
        _ => None,
    });
    let model = pair.iter().flatten().find_map(|x| match &x.kind {
        NoticeKind::Model { model, previous } => Some((model.as_ref(), previous.as_deref())),
        _ => None,
    });
    let lead = agent.map(|a| opencode_i18n::t!("ui.timeline.notice.agentSwitched", agent = agent_label(a)));
    let dot = |key: &'static str| rune::el().key(key).size(2.25, 2.25).radius(2.0).fill(p.faint);
    let faint = |key: &'static str, words: String| text(words).key(key).font(UI).color(p.faint).truncate_fade().shrink().min_w(0.0);
    let Some((model, own_previous)) = model else {
        let words = text(lead.unwrap_or_default()).key("label").font(UI).color(p.faint);
        return crate::compaction::divider_of_inner(p, words, run);
    };
    let (lead_text, label, variant) = if let Some(lead) = lead {
        (
            Some(lead),
            model_name(model),
            Some(model.variant.as_str()).filter(|v| !v.is_empty() && *v != "default"),
        )
    } else {
        let previous = from
            .and_then(|f| match &f.kind {
                NoticeKind::Model { previous, .. } => previous.as_deref(),
                _ => None,
            })
            .or(own_previous);
        let variant_only = previous.is_some_and(|x| x.provider == model.provider && x.id == model.id);
        let speed_switch = if variant_only {
            None
        } else {
            previous.and_then(|prev| speed_switch_of(model, prev))
        };
        let (label, variant) = if variant_only {
            let label = if is_default_effort(&model.variant) {
                opencode_i18n::t!("rune.notice.effortDefault").to_owned()
            } else {
                opencode_i18n::t!("rune.notice.effortSwitched", effort = effort_label(&model.variant))
            };
            (label, None)
        } else if let Some(speed) = speed_switch {
            let label = match speed {
                Some(id) => opencode_i18n::t!("ui.sessionTimeline.notice.speedSwitched", speed = speed_label(&id).unwrap_or(&id)),
                None => opencode_i18n::t!("ui.sessionTimeline.notice.speedStandard").to_owned(),
            };
            (label, None)
        } else {
            (
                opencode_i18n::t!("ui.sessionTimeline.notice.modelSwitched", model = model_name(model)),
                Some(model.variant.as_str()).filter(|v| !v.is_empty() && *v != "default"),
            )
        };
        (None, label, variant)
    };
    let mut words = row().key("words").gap(6.0).center_y().shrink().min_w(0.0);
    if let Some(lead) = lead_text {
        words = words.child(text(lead).key("lead").font(UI).color(p.faint)).child(dot("lead-dot"));
    }
    words = words.child(faint("label", label));
    if let Some(v) = variant {
        words = words.child(dot("dot")).child(text(effort_label(v)).key("variant").font(UI).color(p.faint));
    }
    crate::compaction::divider_of_inner(p, words, run)
}

/// Renders an agent switch, model switch, or paired agent + model switch as a single separator
/// (`timeline-next/row.tsx:894-955`, `separator.tsx:34-43`, `opencode#67519`).
#[inline]
fn switched_divider<S: TimelineHost>(
    s: &S,
    p: &Pal,
    n: &Notice,
    alongside: Option<&Notice>,
    from: Option<&Notice>,
    run: crate::compaction::Run,
) -> El {
    switched_divider_inner(p, n, alongside, from, run, &|m| s.model_name(m), &|m, prev| s.model_speed_switch(m, prev))
}

/// The session a notice row draws in: the open one.
fn session_of<S: TimelineHost>(s: &S) -> &str {
    s.active_session_id().unwrap_or_default()
}
