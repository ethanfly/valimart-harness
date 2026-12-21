# Valimart Harness 5.0 Desktop Brand Specification

**Status**: active

## Product rule

The 5.0 Rust/Rune desktop client (and its Web/PWA build) presents the Valimart
Harness brand everywhere a person can see a product name or mark. Internal
identifiers stay compatible with upstream OpenCode so existing configs,
sessions, CLI commands and plugin manifests keep working.

## Visible brand surface

- Window title: `Valimart Harness` (stable), `Valimart Harness Preview` (beta),
  `Valimart Harness Dev` (dev/local). The popped-out Settings window is
  `Settings · Valimart Harness`; auxiliary plugin windows default to the same
  window title.
- App, taskbar, tray, installer, Web favicon and PWA icons use the Valimart
  petal mark (`crates/opencode-ui/assets/valimart-petal.svg.body`). The model
  picker, Settings and splash share this asset.
- The New Session wordmark, startup splash outline and egg (lodger) animation
  spell `VALIMART` in the shared 234×42 eight-letter grid. The egg's notch,
  grip and lodger geometry stay inside the final `T` stem.
- Settings › About shows the Valimart petal, `VALIMART` wordmark, version,
  `https://www.valimart.net`, and Valimart copyright; upstream contributors
  and GitHub lookups are not shown.
- Web/PWA `<title>`, apple mobile web app title, manifest `name` /
  `short_name` and boot error heading read `Valimart Harness`.
- The default theme is named `Valimart`.
- The plugin icon catalog exposes the shared flower as `valimart`. Regenerating
  the plugin manifest schema keeps its Valimart Harness title.

## i18n rule

- Display strings in `crates/opencode-i18n/locales/{rune,official,fill}` that
  named the upstream product now say `Valimart Harness`, and upstream company
  names say `Valimart`.
- Built-in plugin messages use the same brand before inserting user values.
  Public providers, subscription promotions and upstream update prompts are hidden.
- Preserve technical compatibility strings: `opencode.json`, `OPENCODE_*`
  environment variables, `opencode` CLI commands, `opencode://` URLs,
  `X-OpenCode-Capabilities`, internal crate names, app IDs and data
  directories.

## Help and feedback boundary

Following the 4.0 desktop-release rule, Help surfaces do not link to upstream
documentation, community servers, or upstream issue trackers. Help offers
`Export Logs` and `Check for Updates`; feedback/bug-report actions point at
the company site `https://www.valimart.net`.

## Acceptance

1. `cargo check -p opencode-desktop --no-default-features --features knobs`
   succeeds in `packages/desktop`.
2. The dev build starts with title `Valimart Harness Dev`; taskbar/tray show
   the petal icon.
3. New Session shows `VALIMART`; starting the egg animation never shows the
   upstream wordmark; the lodger rests inside the `T`.
4. Settings › About and the popped-out Settings title show Valimart branding.
5. Web build title, manifest and favicon show Valimart branding.
