//! Settings › About: the version (pressing it copies it), the licence, the Valimart wordmark,
//! the site, the trademark, the typefaces, the third-party notices, the tagline, the MIT and
//! globe marks and the copyright over the Valimart petal mark, centred in a 560 pt column.

pub mod notices;
#[cfg(target_arch = "wasm32")]
pub mod split_bridge;

use std::cell::Cell;
#[cfg(not(debug_assertions))]
use std::sync::OnceLock;
use std::sync::atomic::{AtomicU64, Ordering};

use opencode_i18n::t;
use rune::{Cursor, El, Icon, Link, LinkPaint, Span, TextStyle, Tx, WakeKey, col, el, icon, row, text};
use opencode_ui::focus::FocusExt;
use opencode_ui::palette::Pal;
use opencode_ui::provider_mark::VALIMART as PETAL;
use opencode_ui::virtual_key::{format_u64, with_stack_key_parts};

pub use self::notices::NoticesState;
#[cfg(not(target_arch = "wasm32"))]
pub use self::notices::{close as close_notices, dialog as notices_dialog};
use crate::host::SettingsHost;

/// Closes the Third-party notices dialog if open (delegates through `split_bridge` on `wasm32`).
#[cfg(target_arch = "wasm32")]
pub fn close_notices(host: &mut dyn SettingsHost) {
    split_bridge::close_notices(host);
}

/// The Third-party notices modal dialog, while open (delegates through `split_bridge` on `wasm32`).
#[cfg(target_arch = "wasm32")]
pub fn notices_dialog<H: SettingsHost + 'static>(s: &H, p: &Pal, cx: &rune::Cx<H>) -> Vec<El> {
    split_bridge::notices_dialog(s, p, cx)
}

/// `.settings-about-content`: 13 on 20 at 440, -0.04 tracking.
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0).tracking(-0.04);

const LEGAL_NAME: &str = "about-legal";
const LEGAL_VIEW: f32 = 91.0;

#[cfg(debug_assertions)]
static LEGAL: Icon = Icon { name: LEGAL_NAME, view: LEGAL_VIEW, body: include_str!("../../assets/legal.svg.body") };

#[cfg(debug_assertions)]
fn legal_icon() -> Option<&'static Icon> {
    Some(&LEGAL)
}

#[cfg(not(debug_assertions))]
opencode_kit::pack_raw_deflate!(packed_legal, include_str!("../../assets/legal.svg.body").as_bytes());

#[cfg(not(debug_assertions))]
#[cold]
#[inline(never)]
fn decode_legal() -> Option<Icon> {
    let text = opencode_kit::json::decompress_raw_utf8_exact(&packed_legal::DATA, packed_legal::RAW_LEN)?;
    Some(Icon { name: LEGAL_NAME, view: LEGAL_VIEW, body: Box::leak(text.into_boxed_str()) })
}

#[cfg(not(debug_assertions))]
fn legal_icon() -> Option<&'static Icon> {
    static ICON: OnceLock<Option<Icon>> = OnceLock::new();
    ICON.get_or_init(decode_legal).as_ref()
}

fn copy_version(host: &mut dyn SettingsHost, value: &str, tx: &mut Tx) {
    tx.copy(value.to_owned());
    host.mark_copied("settings-about-version", tx);
}

fn open_notices(host: &mut dyn SettingsHost, tx: &mut Tx) {
    notices::open(host, tx);
}

pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    #[cfg(target_arch = "wasm32")]
    {
        split_bridge::view(s, p)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        view_impl(s, p)
    }
}

fn view_impl<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    let info = s.about_info();
    let version = if info.version.is_empty() { crate::build_version().to_owned() } else { info.version };
    let label = t!("settings.about.version", version = version);
    let copied = s.is_copied("settings-about-version");
    let copy = label.clone();
    let version_button = row()
        .key("settings-about-version")
        .role("button")
        .label(if copied { t!("common.copied").to_owned() } else { format!("{label}, {}", t!("ui.message.copy")) })
        .help(if copied { t!("common.copied") } else { t!("ui.message.copy") })
        .help_above()
        .help_open(copied)
        .h(24.0)
        .my(-2.0)
        .px(6.0)
        .mx(-6.0)
        .radius(4.0)
        .center_y()
        .cursor(Cursor::Pointer)
        .hover_group_focus()
        .hover(p.layer2)
        // The ring follows the hover fill, which reaches past the label (`settings.css`, opencode#65215).
        .focus_default(p)
        .on_press(move |s: &mut H, tx: &mut Tx| copy_version(s, &copy, tx))
        .child(text(label).font(BODY).color(p.muted).group_color(p.text));
    let link_hover = LinkPaint::new().color(p.text).underline(p.text);
    let site_words = t!("settings.about.website");
    let site = text(site_words)
        .key("settings-about-site")
        .dir(rune::Direction::Ltr)
        .font(BODY)
        .color(p.faint)
        .link(Link::new(0..site_words.len(), "https://www.valimart.net").role("link").label(site_words).hover(link_hover))
        .on_link(|s: &mut H, url: &str, tx: &mut Tx| crate::open_external(s, url, tx));
    let notices_words = t!("settings.about.notices.title");
    let notices = row()
        .key(notices::TRIGGER_KEY)
        .role("button")
        .label_static(notices_words)
        .cursor(Cursor::Pointer)
        .focus_default(p)
        .hover_group_focus()
        .radius(4.0)
        .on_press(|s: &mut H, tx: &mut Tx| open_notices(s, tx))
        .child(
            col()
                .child(text(notices_words).font(BODY).color(p.muted).group_color(p.text))
                .child(
                    el()
                        .pin(Some(0.0), None, Some(0.0), Some(1.0))
                        .h(1.0)
                        .fill(p.text)
                        .group_opacity(0.0, 1.0),
                ),
        );
    build_about_page::<H>(s, p, version_button, site, notices)
}

fn build_about_page<H: SettingsHost + 'static>(s: &H, p: &Pal, version_button: El, site: El, notices: El) -> El {
    let line = |key: &str, words: &str, faint: bool| {
        text(words.to_owned())
            .key(key.to_owned())
            .font(BODY)
            .color(if faint { p.faint } else { p.muted })
            .wrap()
            .align(rune::Align::Center)
    };
    let ink = p.muted;
    let (stem, weak) = (ink.alpha(ink.a * 0.2), ink.alpha(ink.a * 0.2 * 0.3));
    let wordmark = wordmark(&s.settings_pages().wordmark.letters, 178.0 / 234.0, stem, weak).key("settings-about-wordmark");
    let clipped = |key: &str, glyph: rune::IconSource, w: f32, h: f32| el().key(key.to_owned()).size(w, h).clip_soft(0.0).child(icon(glyph, w));
    let petal = clipped("settings-about-valimart-petal", (&PETAL).into(), 40.0, 40.0);
    let thanks = t!("rune.settings.about.thanks");
    let credit = line("settings-about-opencode", thanks, false);
    // 译文中项目名的位置不同，按 UTF-8 字节范围只给项目名添加链接。
    let credit = if let Some(start) = thanks.find("OpenCode") {
        let end = start + "OpenCode".len();
        credit
            .spans(vec![Span::new(start, end).color(p.accent)])
            .link(Link::new(start..end, "https://github.com/anomalyco/opencode")
                .role("link").label("OpenCode").hover(LinkPaint::new().color(p.accent_hover).underline(p.accent_hover)))
            .on_link(|s: &mut H, url: &str, tx: &mut Tx| crate::open_external(s, url, tx))
    } else {
        credit
    };
    let heading = el()
        .key("settings-about-heading")
        .absolute(0.0, 0.0).w(1.0).h(1.0).clip_soft(0.0)
        .role("heading").level(1).label_static(t!("settings.tab.about"))
        .child(text(t!("settings.tab.about")).color(rune::Color::TRANSPARENT).nowrap());
    let content = col()
        .key("settings-about-content")
        .child(heading)
        .w_full()
        .max_w(560.0)
        .min_h(462.0)
        .pt(80.0)
        .pb(80.0)
        .gap(24.0)
        .items_center()
        .child(col().key("settings-about-intro").items_center().gap(14.0).child(version_button).child(line("license", t!("settings.about.license"), false)))
        .child(wordmark)
        .child(site)
        .child(
            col()
                .key("settings-about-details")
                .w_full()
                .items_center()
                .gap(16.0)
                .child(line("description", t!("settings.about.description"), false))
                .child(line("trademark", t!("settings.about.trademark"), false))
                .child(line("typeset", t!("settings.about.typeset"), false))
                .child(notices),
        )
        .child(line("tagline", t!("settings.about.tagline"), false))
        .children(legal_icon().map(|ic| clipped("settings-about-legal", ic.into(), 109.2, 19.2)))
        .child(
            col()
                .key("settings-about-copyright")
                .w_full()
                .items_center()
                .gap(12.0)
                .child(line("copyright", t!("settings.about.copyright"), false))
                .child(credit)
                .child(petal),
        );
    col().key("settings-about").w_full().px(24.0).items_center().child(content)
}

/// The wordmark's letters, as `AnimatedWordmark` spells it: V A L I M A R T.
const TARGET: [u8; 8] = [0, 1, 2, 3, 4, 1, 5, 6];
/// The letters a scramble draws from: V, A, L, I, M, R, T.
const CHOICES: u8 = 7;
/// Each letter's rects in its 24 by 42 cell (`settings-about-letter-*`), `true` for its shadow.
type LetterRect = (u8, u8, u8, u8, bool);

const LETTERS: [&[LetterRect]; 7] = [
    &[(0, 6, 6, 30, false), (18, 6, 6, 30, false), (6, 36, 12, 6, false)],
    &[(6, 6, 12, 6, false), (0, 12, 6, 12, false), (18, 12, 6, 12, false), (0, 24, 24, 6, false), (0, 30, 6, 12, false), (18, 30, 6, 12, false)],
    &[(0, 6, 6, 30, false), (0, 36, 24, 6, false)],
    &[(0, 6, 24, 6, false), (6, 12, 12, 24, false), (0, 36, 24, 6, false)],
    &[(0, 6, 6, 6, false), (18, 6, 6, 6, false), (0, 12, 24, 12, false), (0, 24, 6, 18, false), (18, 24, 6, 18, false)],
    &[(0, 6, 18, 6, false), (0, 12, 6, 12, false), (18, 12, 6, 12, false), (0, 24, 18, 6, false), (0, 30, 6, 12, false), (18, 30, 6, 12, false)],
    &[(0, 6, 24, 6, false), (6, 12, 12, 30, false)],
];
/// A scramble's step (`tick * 75` ms).
const TICK: f64 = 0.075;

/// Per-instance even `WakeKey` allocator (`0x0700_0A00_...`, step `+2`) for wordmark scramble ticks.
static NEXT_ABOUT_WAKE_KEY: AtomicU64 = AtomicU64::new(0x0700_0A00_0000_0000);

/// The wordmark's letters while the page shows (`AnimatedWordmark`'s `active`): each opening
/// starts every letter on a random one, which changes each 75 ms tick until its own settle tick,
/// 6 to 13, then stays right. Under Reduce Motion it is spelled at once.
#[derive(Clone)]
pub struct Wordmark {
    pub letters: [u8; 8],
    scramble: Scramble,
    /// Interior-mutable so idle `poll` frames update the clock without dirtying `SETTINGS_PAGES`.
    clock: Cell<f64>,
    /// Preserved across `Clone` so `poll`'s scratch clone keeps the same runtime wake slot.
    wake_key: WakeKey,
    wake_armed: Cell<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Scramble {
    Still,
    Pending { since: f64 },
    Running { start: f64, settles: [u8; 8], drawn: u8 },
}

#[derive(Default)]
struct Effects {
    drew: bool,
    wake: Option<f64>,
}

impl Default for Wordmark {
    fn default() -> Self {
        Wordmark {
            letters: TARGET,
            scramble: Scramble::Still,
            clock: Cell::new(0.0),
            wake_key: WakeKey::new(NEXT_ABOUT_WAKE_KEY.fetch_add(2, Ordering::Relaxed)),
            wake_armed: Cell::new(false),
        }
    }
}

impl Wordmark {
    pub fn activate(&mut self, active: bool, now: f64) {
        self.clock.set(now);
        // Inline so eager `show_page` / `open_page` callers do not pull `step` into `settings.wasm`.
        self.scramble = if active { Scramble::Pending { since: now } } else { Scramble::Still };
        self.letters = TARGET;
    }

    /// Formats the current 8 letters as a string (for diagnostic traces).
    pub fn letters_string(&self) -> String {
        const NAMES: [char; 7] = ['V', 'A', 'L', 'I', 'M', 'R', 'T'];
        self.letters.iter().map(|&l| NAMES[usize::from(l) % NAMES.len()]).collect()
    }

    fn step(&mut self, now: f64, reduced: bool, mut next_unit: impl FnMut(u64) -> f64) -> Effects {
        match self.scramble {
            Scramble::Still => Effects::default(),
            _ if reduced => {
                self.scramble = Scramble::Still;
                let drew = self.letters != TARGET;
                self.letters = TARGET;
                Effects { drew, wake: None }
            }
            Scramble::Pending { since } => {
                let seed = now.to_bits();
                let starts: [u8; 8] = std::array::from_fn(|_| pick(&mut next_unit, seed, CHOICES));
                let settles: [u8; 8] = std::array::from_fn(|_| 6 + pick(&mut next_unit, seed, 8));
                self.letters = starts;
                self.scramble = Scramble::Running { start: since, settles, drawn: 0 };
                let fx = self.step(now, false, next_unit);
                Effects { drew: true, wake: fx.wake }
            }
            Scramble::Running { start, settles, drawn } => {
                let tick = ((now - start + 1e-9) / TICK).floor().clamp(0.0, 255.0) as u8;
                let last = settles.iter().copied().max().unwrap_or(0);
                let tick = tick.min(last);
                let seed = now.to_bits();
                for at in drawn + 1..=tick {
                    for i in 0..8 {
                        self.letters[i] = if at >= settles[i] { TARGET[i] } else { pick(&mut next_unit, seed, CHOICES) };
                    }
                }
                let drew = tick > drawn;
                if tick >= last {
                    self.scramble = Scramble::Still;
                    return Effects { drew, wake: None };
                }
                self.scramble = Scramble::Running { start, settles, drawn: tick.max(drawn) };
                Effects { drew, wake: Some(start + f64::from(tick + 1) * TICK) }
            }
        }
    }
}

thread_local! {
    static LOCAL_RNG: Cell<u64> = const { Cell::new(0) };
}

fn local_unit(seed: u64) -> f64 {
    LOCAL_RNG.with(|cell| {
        let mut s = cell.get();
        if s == 0 {
            s = seed | 1;
        }
        s ^= s >> 12;
        s ^= s << 25;
        s ^= s >> 27;
        cell.set(s);
        (s.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    })
}

fn pick(next_unit: &mut impl FnMut(u64) -> f64, seed: u64, below: u8) -> u8 {
    (next_unit(seed).clamp(0.0, 0.999_999_999_999) * f64::from(below)).floor() as u8
}

/// Runs the scramble on the app's clock: an opening's first letters, then each tick's.
pub fn poll(s: &mut dyn SettingsHost, now: f64, tx: &mut Tx) -> bool {
    #[cfg(target_arch = "wasm32")]
    {
        split_bridge::poll(s, now, tx)
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        poll_impl(s, now, tx)
    }
}

fn poll_impl(s: &mut dyn SettingsHost, now: f64, tx: &mut Tx) -> bool {
    #[cfg(target_arch = "wasm32")]
    let web_changed = poll_notices(s, tx);
    #[cfg(not(target_arch = "wasm32"))]
    let web_changed = false;
    let reduced = s.reduced_motion();
    let wm = &s.settings_pages().wordmark;
    if wm.scramble == Scramble::Still {
        wm.clock.set(now);
        if wm.wake_armed.get() {
            wm.wake_armed.set(false);
            tx.cancel_wake(wm.wake_key);
        }
        return web_changed;
    }
    let wake_key = wm.wake_key;
    let mut w = wm.clone();
    let fx = w.step(now, reduced, |seed| s.about_random_unit(seed).unwrap_or_else(|| local_unit(seed)));
    if fx.drew || w.scramble != wm.scramble || w.letters != wm.letters {
        w.clock.set(now);
        let letters = w.letters_string();
        s.settings_pages_mut().wordmark = w;
        s.on_wordmark_tick(now, &letters);
    } else {
        wm.clock.set(now);
    }
    if fx.drew {
        tx.instant();
    }
    let wm = &s.settings_pages().wordmark;
    match fx.wake {
        Some(due) if due.is_finite() => {
            wm.wake_armed.set(true);
            tx.wake_at_key(wake_key, due);
        }
        _ if wm.wake_armed.get() => {
            wm.wake_armed.set(false);
            tx.cancel_wake(wake_key);
        }
        _ => {}
    }
    fx.drew || web_changed
}

#[cfg(target_arch = "wasm32")]
fn poll_notices(s: &mut dyn SettingsHost, tx: &mut Tx) -> bool {
    let changed = notices::poll(s);
    if changed {
        tx.instant();
    }
    changed
}

/// The wordmark spelling `letters`, `k` points a unit of its 234 by 42 grid, each letter 30 on.
/// Matches `.settings-about-wordmark { width: 178px; height: 32px; }` (avoiding `42 * 178/234 = 31.95`
/// flooring by 1 px at 1.5x scale).
fn wordmark(letters: &[u8; 8], k: f32, stem: rune::Color, weak: rune::Color) -> El {
    let mut logo = el().size((234.0 * k).round(), (42.0 * k).round()).dir(rune::Direction::Ltr).pixel_snap(false);
    let (mut ib, mut xb, mut yb, mut wb, mut hb) =
        ([0u8; 20], [0u8; 20], [0u8; 20], [0u8; 20], [0u8; 20]);
    for (i, &letter) in letters.iter().enumerate() {
        let idx = format_u64(i as u64, &mut ib);
        for &(x, y, w, h, shadow) in LETTERS[usize::from(letter) % LETTERS.len()] {
            logo = logo.child(
                with_stack_key_parts(
                    &[
                        "l",
                        idx,
                        "-",
                        format_u64(u64::from(x), &mut xb),
                        "-",
                        format_u64(u64::from(y), &mut yb),
                        "-",
                        format_u64(u64::from(w), &mut wb),
                        "-",
                        format_u64(u64::from(h), &mut hb),
                    ],
                    |key| el().key(key),
                )
                .absolute((f32::from(x) + i as f32 * 30.0) * k, f32::from(y) * k)
                .size(f32::from(w) * k, f32::from(h) * k)
                .fill(if shadow { weak } else { stem }),
            );
        }
    }
    logo
}
