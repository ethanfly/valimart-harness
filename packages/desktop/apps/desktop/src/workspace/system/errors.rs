//! What the UI says about a failure: what happened, why, what to do next, and the details to
//! copy (the call, the server, its status and its own words), as one model every surface shows
//! (`status_toast::error`, the Files panel's failed read). Built from the client's typed error
//! (`opencode_kit::wire_error::WireError`), so OpenCode's own explanation is kept and a captive
//! portal is named for what it is.
//!
//! Wording: plain English, short, no blame; where Desktop's title is right it stays (the caller
//! passes it as `what`).

use opencode_kit::wire_error::{WireError, WireKind};

#[derive(Clone, Debug, PartialEq)]
pub struct UserError {
    /// The headline: what didn't happen ("Couldn't rename session").
    pub what: String,
    /// Why, in the app's words, naming the server.
    pub why: String,
    /// The server's own explanation, shown as its words and apart from ours.
    pub quote: Option<String>,
    /// What to do now, when the button isn't it.
    pub next: Option<String>,
    /// What "Copy details" puts on the clipboard.
    pub details: String,
}

impl UserError {
    /// `e`, from a call to `server` (its name as the app shows it), headlined `what`. Only a
    /// failed call builds one, so its formatting stays out of the callers' hot paths.
    #[cold]
    #[inline(never)]
    pub fn from_wire(what: &str, server: &str, e: &WireError) -> UserError {
        let theirs = |m: &Option<String>| m.as_deref().map(str::trim).filter(|m| !m.is_empty()).map(str::to_owned);
        let (why, quote, next): (String, Option<String>, Option<&str>) = match &e.kind {
            WireKind::TooLarge { limit, length } => {
                let size = length.map(opencode_i18n::bytes).unwrap_or_else(|| format!("> {}", opencode_i18n::bytes(*limit)));
                (opencode_i18n::t!("rune.scale.tooLarge", size = size), None, None)
            }
            WireKind::PartialOutput { at_least, .. } => {
                let size = format!("≥ {} B", opencode_i18n::integer(*at_least as i64));
                (opencode_i18n::t!("rune.scale.tooLarge", size = size), None, None)
            }
            WireKind::Unreachable(_) => (opencode_i18n::t!("rune.wire.offline", server = server), None, Some(opencode_i18n::t!("rune.wire.check"))),
            WireKind::TimedOut => (opencode_i18n::t!("rune.wire.timeout", server = server), None, Some(opencode_i18n::t!("rune.wire.wait"))),
            WireKind::Dropped(_) => (opencode_i18n::t!("rune.wire.dropped", server = server), None, Some(opencode_i18n::t!("rune.wire.verify"))),
            WireKind::Tls(detail) => (opencode_i18n::t!("rune.wire.tls", server = server, detail = detail), None, Some(opencode_i18n::t!("rune.wire.certificate"))),
            WireKind::Redirected { location, .. } => (
                match location {
                    Some(to) => opencode_i18n::t!("rune.wire.redirected", server = server, to = to),
                    None => opencode_i18n::t!("rune.wire.unexpected", server = server),
                },
                None,
                Some(opencode_i18n::t!("rune.wire.portal")),
            ),
            WireKind::NotOpenCode { what, .. } => (opencode_i18n::t!("rune.wire.unexpectedReason", server = server, what = what), None, Some(opencode_i18n::t!("rune.wire.portal"))),
            WireKind::Status { status: 401, .. } => (opencode_i18n::t!("rune.wire.expired", server = server), None, Some(opencode_i18n::t!("rune.wire.signIn"))),
            WireKind::Status { status: 403, message, .. } => match theirs(message) {
                Some(m) => (opencode_i18n::t!("rune.wire.forbiddenReason", server = server), Some(m), None),
                None => (opencode_i18n::t!("rune.wire.forbidden", server = server), None, None),
            },
            WireKind::Status { tag: Some(tag), message, .. } if tag == "SkillLoadError" => match theirs(message) {
                Some(m) => (opencode_i18n::t!("rune.wire.skillReason", server = server), Some(m), None),
                None => (opencode_i18n::t!("rune.wire.skill", server = server), None, None),
            },
            WireKind::Status { status, message, .. } if *status >= 500 => match theirs(message) {
                Some(m) => (opencode_i18n::t!("rune.wire.failedReason", server = server), Some(m), Some(opencode_i18n::t!("rune.wire.logs"))),
                None => (opencode_i18n::t!("rune.wire.failed", server = server, status = status), None, Some(opencode_i18n::t!("rune.wire.logs"))),
            },
            WireKind::Status { status, message, .. } => match theirs(message) {
                Some(m) => (opencode_i18n::t!("rune.wire.refusedReason", server = server), Some(m), None),
                None => (opencode_i18n::t!("rune.wire.refused", server = server, status = status), None, None),
            },
            WireKind::Shape(m) | WireKind::Other(m) => (sentence(m), None, None),
        };
        let details = opencode_i18n::t!("rune.wire.details", what = what, server = server, method = e.method, path = e.path, error = e.kind);
        UserError { what: what.to_owned(), why, quote, next: next.map(str::to_owned), details }
    }

    /// Why, the server's words in quotation marks and what to do, one paragraph each, for a
    /// surface that shows one text (the Files panel's failed read).
    pub fn description(&self) -> String {
        let mut cap = self.why.len();
        if let Some(q) = &self.quote {
            cap += 1 + '\u{201c}'.len_utf8() + q.len() + '\u{201d}'.len_utf8();
        }
        if let Some(n) = &self.next {
            cap += 1 + n.len();
        }
        let mut out = String::with_capacity(cap);
        out.push_str(&self.why);
        if let Some(q) = &self.quote {
            out.push('\n');
            out.push('\u{201c}');
            out.push_str(q);
            out.push('\u{201d}');
        }
        if let Some(n) = &self.next {
            out.push('\n');
            out.push_str(n);
        }
        out
    }
}

/// `m` as a sentence: capitalised, ending with a stop.
fn sentence(m: &str) -> String {
    let m = m.trim();
    let mut out: String = m.chars().take(1).flat_map(char::to_uppercase).chain(m.chars().skip(1)).collect();
    // 服务端返回的中文提示可能已经带句末标点，避免重复补上英文句号。
    if !out.ends_with(['.', '!', '?', '。', '！', '？', '…']) {
        out.push(if opencode_i18n::locale().id().starts_with("zh") { '。' } else { '.' });
    }
    out
}

/// What a surface with one line of its own says about `e` (a row's status, a dialog's note):
/// why, the server's words and what next, one after another, built from the typed error.
#[cold]
#[inline(never)]
pub fn said(s: &crate::App, what: &str, e: &WireError) -> String {
    let server = crate::servers::runtime::label(crate::servers::runtime::active(s));
    UserError::from_wire(what, &server, e).description().replace('\n', " ")
}
