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
  `https://www.valimart.net`, and Valimart copyright. The OpenCode
  acknowledgment links to the project as described in 23-first-launch-gateway.md.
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

## Simplified Chinese

- The desktop language preference owns the display language. When it resolves
  to `zh`, the merged official, fill and Rune catalogs and each bundled plugin
  supply Simplified Chinese for every nonempty English message. Retain all
  formatting arguments, plural forms and intentional empty suffixes.
- Translate controls, accessibility labels, permission requests, delivery
  failures, settings, tool status, file and media previews, and workbench
  messages. Preserve product names, key legends, protocol identifiers, file
  paths, URLs, user content and server-supplied data. An explicit choice of
  another language continues to work.
- Connection and pairing instructions, including the command copied from the
  offline home page, use the installed `valimart` executable. Internal service
  names, registration files and wire protocols stay unchanged.
- Built-in agent modes, model speeds and effort levels use the same localized labels in the
  composer, menus, notices, settings, subagent views and width measurements.
  Keep the original IDs in requests and saved preferences. Keep custom names,
  third-party plugin metadata, model names and generated session titles intact.
- In the company workbench, desktop and terminal clients localize known model
  effort levels and use readable protocol names. Preserve gateway identifiers
  and unknown values. Display dates using a supported local date and time
  format, including sign-in expiration and the last memory operation.
  Long values and local dates must wrap inside the summary cards at narrow
  widths. Show related task and model details on one row when they fit.
- Translate built-in desktop plugin summaries, their source and state, and
  human-readable automation intervals without rewriting stored schedules, cron
  expressions or custom event names. Distinguish disabled from dormant plugins.
- In generated session cards, localize the tool usage caption for both
  standalone tool lists and lists inside a chat line, and the sender prefix
  in a phone thread. Wrap long sender names on narrow screens, retaining
  the sender detail after ` · `. Preserve author-supplied text, identifiers,
  copying and Markdown selection. Script
  activity notices use the localized script title for completion, cancellation
  and failure, without changing how server messages are recognized.
- The Windows bootstrapper uses Chinese for user-facing installation failures
  just like its setup pages. The standalone uninstaller negotiates the OS
  language before showing a confirmation or error. Keep exit codes, file and
  data removal checks and silent update behavior unchanged. Before the app
  library is available, the small Windows launcher uses the Windows display
  language for errors. Web crash recovery uses the boot catalog. A browser
  without JavaScript sees both language instructions.
- Check the catalogs against English and review identical strings. Inspect the
  real desktop in Chinese with an isolated profile, including first launch,
  a session, settings, and narrow-window text. Verify English still renders.

## Terminal interface language

- The full-screen terminal client and its compact view resolve the process
  language once at startup. Check LC_ALL, LC_MESSAGES and LANG in order, then
  the system locale. A neutral C.UTF-8 shell default supplies an encoding
  only. Explicit C or POSIX selects English. Simplified Chinese includes
  zh, zh-Hans, zh-CN, zh-SG and
  zh-MY. An English or unsupported locale keeps the original terminal labels.
  The company workbench continues to provide its dedicated Chinese interface.
- Translate built-in labels, actions, instructions, dialogs, settings, progress,
  errors and confirmations at the point where the client supplies fixed text.
  Keep command IDs and aliases, key bindings, search keywords, settings paths,
  values sent to the service, user and plugin text, and code samples intact.
  Treat interpolated text as data exactly once, even if it contains braces or
  a message that also exists in the catalog.
- Localize built-in agents, thinking levels and activity counts for display only.
  Preserve custom names, shortcuts and exported session data. Count terminal
  cells when truncating form tabs, and keep the missing-preview hint on its
  own line. Localized reasoning must keep its styling across stream updates.
- Align usage metrics, calendar labels, media details, command suggestions,
  and resume hints by terminal cell width. The compact client prints a usable
  `valimart mini -s` command in both languages, even across narrow lines.
  The exit summary aligns the translated update message, session title and
  resume command. If the session has no ID yet, leave out the resume command.
  Suppress the summary when neither a title, an ID nor an update is available.
- The command-line help and the terminal startup notices use the same locale
  policy. Localize section headers, descriptions and guidance, preserving
  command names, aliases, flags, allowed values, JSON, version output and
  autocomplete scripts. Keep the original wording for other languages.
- Localize the human-readable usage report, session import and export prompts,
  cleanup notices, and connection guidance. Leave
  machine-readable output and all remote-access decisions unchanged. The
  remote pairing warning must still name the internet exposure, encryption,
  authentication and local-only alternative.
- In desktop, web and both terminal interfaces, localize server-provided
  descriptions for /init, /review, /goal and /automation only when the command
  and default description both match. Preserve custom and MCP descriptions,
  command IDs, argument names and invocation behavior.
- The empty company-model prompt, built-in theme names, media shortcuts,
  preview controls, compact question headings and generated diagnostic drafts
  follow the interface language. Keep theme IDs searchable, preserve custom
  names, retain the original error reference and never translate pasted data.
- With both a gateway and an unrelated provider in a terminal session, the
  model menu only lists gateway models and saved personal endpoints. A translated variant remains searchable
  by ID. Changing the selection while a command is in flight must preserve its
  original agent, model, variant and arguments.
- Verify both language choices, phrase parameters, narrow and wide terminals,
  command palette access and the unchanged settings IDs. Run package checks
  and launch a temporary terminal session isolated from employee profiles.
- Resolve user themes in the Valimart configuration directory. Project themes
  use the same compatibility order as project configuration, with a Valimart
  file taking precedence over a legacy theme of the same name at each level.
  Each mounted terminal owns its selected theme, readiness and error listener.
  A late discovery from a closed renderer must not replace another renderer's
  theme or consume its error. Verify invalid themes, refresh and restored drafts.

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
