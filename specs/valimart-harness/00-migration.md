# Valimart Harness 5.0 Migration Specification

**Status**: active

## Scope

This repository forks `anomalyco/opencode` at commit `07551162` and reimplements the
ZCode 4.0 secondary development as **Valimart Harness 5.0**. The deliverable is not an
Electron fork: upstream's Rust desktop and TUI hosts are the product shell, and Valimart
features are implemented as OpenCode server, TUI, and desktop GUI plugins plus the
company gateway backend.

The source product identity is:

- Name: `Valimart Harness`
- Version: `5.0.0`
- Global data/config/cache/state directories: `valimart-harness` (no `zcode` directory).
- Canonical config files: `valimart-harness.json`, `valimart-harness.jsonc`.
- Canonical project config directory: `.valimart-harness`.
- Legacy OpenCode config names are accepted for upgrade compatibility, but Valimart
  writes and reports the Valimart canonical names.

The Rust/Rune desktop client (and its Web/PWA build) also uses the Valimart
display brand on every visible surface: window titles, petal icons, the
`VALIMART` wordmark, About page and help links. Internal crate names, app IDs,
data directories and CLI/config compatibility identifiers remain upstream so
existing installs upgrade in place. See `10-desktop-brand.md`.

## Migrated 4.0 capability matrix

| Capability | OpenCode integration | Owner | Acceptance |
| --- | --- | --- | --- |
| Employee gateway: login, sessions, sign-out, discovery | Gateway backend + client sign-in plugin | `company/gateway` | `GET /healthz`, employee login, client session, origin/CSRF rules |
| Company model endpoints and catalogs | Provider/model transform in server plugin | `company/gateway`, `packages/core/src/plugin/valimart` | Admin endpoint save, `/desk/model-api/v1/models`, employee session model list |
| Employee model protocols (Chat Completions, Responses, Messages, Images) | Gateway proxies `/desk/model-api/*`; plugin registers chat models as chat and `images` models as `type: "image"` with the images provider package | `company/gateway`, `packages/core/src/plugin/valimart` | Protocol smoke and one-model chat; image models stay out of session chat selection and are available to image generation tools; the catalog UI marks image generation models and shows `—` for inapplicable token limits |
| KRouter company/role/personal memory | Server memory runtime and provider tools | `company/gateway`, `company/upstream/krouter` | Embedded/external modes, scoped recall/write |
| Automatic memory, reminders, summaries | Server plugin hooks + gateway memory engine | `company/gateway` | Recall scope, write confirmation, background health |
| ZenTao tasks | Server task tools + TUI page + desktop panel | `company/gateway`, `packages/core/src/plugin/valimart`, `packages/tui/src/feature-plugins/valimart`, `packages/desktop/plugins/valimart` | List/detail, search, actions, confirmation |
| ZenTao native actions and work hours | Gateway task API + client action forms | `company/gateway` | start/pause/close/estimate/comment paths |
| Company workbench (employee portal) | Desktop shell/panel/settings plugin + TUI page | `packages/desktop/plugins/valimart`, `packages/tui/src/feature-plugins/valimart` | Employee badge, gateway status, models, memory, ZenTao, notices, shared config, usage |
| Gateway admin console | Gateway backend unchanged; client uses its APIs | `company/gateway` | Admin login, endpoints/memory/tasks/MCP/automation settings |
| Gateway discovery (Ed25519 signed broadcast) | Server client + desktop/TUI status | `company/gateway/discovery.mjs` | Local and signed discovery, trust and retry |
| Usage statistics | Gateway writer + TUI/Desktop panels | `company/gateway` | Employee and endpoint usage, time ranges |
| Shared skills and MCP config | Gateway config + server plugin | `company/gateway` | Client receives shared catalog without replacing local config |
| Company web search | AnySearch provider on `/desk/tool-api/v1/search` while signed in | `company/gateway`, `packages/core/src/plugin/valimart` | Provider appears only with an employee session, never replaces a locally selected default, filters non-http(s) URLs, and disappears after logout/401 |
| Employee auth boundary | Session plugin + policy/provider integration | `packages/core/src/plugin/valimart` | Gateway-owned employee identity, independent personal endpoints |
| FastSH command runner (optional) | Local MCP registration when `VALIMART_FASTSH_PATH` is set | `packages/core/src/plugin/valimart/index.ts` | FastSH exposes `run`, `run_batch`, `session` through the host MCP manager |
| Browser automation | Upstream native browser plugin and browser MCP tools | `packages/desktop/plugins/browser` | Browser pane, tabs, screenshots, page actions; no WebView added by Valimart |
| Computer control | [Windows native controller](25-computer-use.md) on the local Rune client MCP | `packages/desktop/crates/valimart-computer` and the desktop host | Enable Computer use in General. The current local session can select eligible windows, take screenshots and send verified input. |
| Messaging bots | 4.0 native bot service is not ported 1:1; 5.0 exposes bot integrations through standard MCP servers in host Extensions/MCP settings | `packages/desktop/plugins/valimart` | Extension entry opens Extensions settings; bot providers remain external MCP integrations |

### Removed 4.0 features

- The desktop email client is intentionally not restored. The product uses external
  MCP-capable mail clients instead; there is no email sidebar entry, settings page,
  command, or default dependency in 5.0.
- The legacy ZCode ZenTao plugin manifest under `company/plugins/zentao-tasks` is retained only
  as migration source material; its runtime is replaced by the OpenCode server/TUI/desktop
  plugins. The legacy email plugin is deleted rather than shipped as dead code.
- The legacy `packages/zcode-cua` package was an API-compatible placeholder that reported
  every runtime surface as unavailable. It is not a missing 5.0 implementation.

### Company drive boundary

The 4.0 “公司盘” user-facing capability maps to the employee portal and company workbench:
employee identity, company models, memory, ZenTao tasks, notices, shared skills/MCP, and
usage. The gateway does not expose a separate file-drive API, and 5.0 does not fabricate one;
the workbench uses the existing `/desk/*` endpoints only.

## Architecture

1. **Gateway (`company/gateway`)** owns company identity, model forwarding, memory,
   ZenTao proxying, usage, discovery, and admin APIs. It remains a standalone Node 24
   service and keeps company provider keys and tenant secrets on the gateway.
   An explicitly configured personal endpoint stores its own optional key in the
   local credential database. See [model selection](21-gateway-model-picker.md).
2. **Server plugin (`packages/core/src/plugin/valimart/index.ts`, with `client.ts` and `memory.ts`)** is a bundled opencode plugin.
   It is the only client-side owner of the employee gateway session. It registers the
   company model provider, saved personal endpoints, memory and task tools, shared skill/MCP projections, and the
   `valimart.harness` RPC surface used by both clients.
3. **TUI plugin (`packages/tui/src/feature-plugins/valimart`)** contributes commands,
   slash commands, sidebar state, pages, and panels so the terminal client has the same
   company features as the desktop client.
4. **Desktop GUI plugin (`packages/desktop/plugins/valimart`)** contributes native Rune
   panels, titlebar status, settings, dialogs, and company-drive actions without a
   WebView for core surfaces.
5. **Identity and configuration** resolve to `valimart-harness` paths. Plugin credentials
   live in OpenCode's credential layer; gateway credentials stay server-side.

### FastSH integration

FastSH (`https://github.com/QwinkleTee/fastsh`) is a Windows-native command runner that
speaks MCP over stdio (`fastsh mcp`) and exposes `run`, `run_batch`, and `session`. 5.0
integrates it as an optional local MCP server without vendoring its Rust source:

- Explicit environment configuration: set `VALIMART_FASTSH_PATH` to the absolute path of
  `fastsh.exe` before starting the server; the Valimart plugin registers an MCP server named
  `fastsh` with `command: [fastshPath, "mcp"]`, `codemode: false`, and a 600 s execution
  timeout.
- Config-file configuration (equivalent): add the following to `valimart-harness.jsonc`:

```jsonc
{
  "mcp": {
    "servers": {
      "fastsh": {
        "type": "local",
        "command": ["C:/Tools/fastsh/fastsh.exe", "mcp"]
      }
    }
  }
}
```

The environment path is only a convenience for managed installs; a server already present
in local MCP configuration is never overwritten.

### Employee session ownership and request flow

```text
Desktop GUI / TUI
       │ RPC valimart.harness
       ▼
Valimart server plugin ── owns token + gateway URL ──► OpenCode credential store
       │ x-valimart-session: <opaque 64-hex token>
       ▼
company/gateway
  ├─ /desk/api/session   (login / inspect / logout)
  ├─ /desk/model-api/*   (models, chat, responses, messages, images)
  ├─ /desk/tasks/*       (list, detail, actions)
  ├─ /desk/memory*       (recall, overview, note)
  ├─ /desk/share-config  (read-only shared skills and MCP)
  └─ /desk/notices*      (assignment notices and acknowledgement)
```

- The gateway remains the source of truth for employee identity, permissions, sessions,
  models, tasks, memory, notices, and shared configuration.
- The server plugin authenticates through `POST /desk/api/session` and stores the returned
  opaque employee session token as the active `valimart-harness` key credential in the
  OpenCode credential store. The token is never written to logs, RPC responses, or client
  UI stores.
- Native clients send the token in `x-valimart-session`. Cookie-authenticated browser
  requests keep the existing strict `Origin` check. A request authenticated only by the
  explicit session header is not an ambient browser credential, so it does not require a
  forged `Origin`; cookie requests still require an exact same-origin match.
- Login rotates the previous session token atomically in the gateway. Logout revokes the
  token at the gateway, removes the OpenCode credential, clears the in-memory cache, and
  removes the company provider and shared projections.
- Model requests are sent to `/desk/model-api/v1` with the same session token in
  `x-valimart-session`; the provider transform is refreshed after login, logout, employee
  change, or gateway discovery so credentials never become stale.
- Shared skills and MCP entries are projected into opencode only while signed in and only
  for names not already owned locally; local configuration always wins.
- A shared MCP server may omit HTTP headers. The employee-only `GET /desk/share-config`
  response supplies an empty object for missing headers to keep desktop 5.0.14 compatible.
  Stored settings, admin exports and explicitly configured headers stay unchanged. The
  client also accepts older gateways with no headers and omits that key when registering
  the remote server. An empty header set must leave the workbench and model RPCs active.
- Desktop and TUI never receive the token. They read sanitized status and data through
  `valimart.harness` RPC methods and re-read after mutation events.

```mermaid
sequenceDiagram
    participant G as Gateway
    participant C as Local service
    participant M as MCP registry
    participant D as Desktop
    G-->>C: Validated shared servers, missing headers serialized as {}
    C->>M: Register remote server with optional headers
    D->>C: Read valimart.harness status and models
    C-->>D: Current employee status and authorized models
```

### Legacy 4.0 gateway compatibility

The deployed 4.0 gateway (`huilima-gateway` 4.0.x, e.g. 4.0.18) predates the explicit
`x-valimart-session` API. A 5.0 client must keep working against it without weakening the
5.0 credential boundary:

- Reachability probing first calls `GET /desk/api/session`; only when that route is
  missing (`404`/`405`) does it fall back to `GET /desk/session`, which exists in both
  gateway generations. A reachable 4.0 gateway is never reported as unreachable.
- Sign-in first tries `POST /desk/api/session` (JSON). When that route is missing, the
  plugin falls back to the 4.0 form login `POST /desk/login` with the exact configured
  `Origin` header and a manual redirect. Only the expected session cookie
  (`__Host-huilima` on HTTPS, `huilima_local` on HTTP) with a 64-hex value is accepted,
  and the employee identity is read from `GET /desk/me`. The opaque cookie value is
  stored in the same server-side credential entry (metadata records the legacy cookie
  mode and cookie name); it never reaches RPC output, UI stores, or logs.
- In legacy cookie mode every gateway request sends `Cookie: <name>=<token>` instead of
  `x-valimart-session`, and non-GET requests add `Origin: <gateway origin>` so the 4.0
  CSRF checks pass. The company model provider gets the same `Cookie` and `Origin`
  headers so `/desk/model-api/*` authenticates. Logout uses `POST /desk/logout` in legacy mode and
  `DELETE /desk/api/session` in 5.0 mode. `401` still drops the session without retry.
- Endpoints added after 4.0 degrade instead of failing the whole workbench:
  `GET /desk/api/usage` returning `404`/`405` is reported as
  `{ state: "unavailable", reason: "unsupported" }`. Both clients distinguish this
  from a disabled or unreadable ledger. The 4.0
  `GET /desk/tasks/binding` HTML page is mapped to the existing `binding`/`disabled`
  result shapes by its known page markers, while JSON task endpoints keep working via
  `Accept: application/json`.
- The 5.0 gateway path stays the default and unchanged: JSON session API,
  `x-valimart-session`, explicit-session CSRF exemption, and `/desk/api/usage`.

### Failure and recovery rules

- `401` from any gateway API transitions the plugin to signed-out, clears cached employee
  data, removes the company provider, and returns an actionable sign-in state. It never
  loops retries with an invalid token.
- Network or gateway `5xx` failures keep the last known signed-in identity but surface a
  degraded status; reads may be retried by the user. Mutations are not auto-retried.
- Login failures preserve the configured gateway URL and show the gateway's safe error
  message. The token is only replaced after a successful login response.
- Gateway URL changes are validated as `http:`/`https:` origins without credentials,
  query, or fragment before any request is sent.
- Discovery uses the existing signed multicast protocol when available and falls back to
  the configured URL or `http://127.0.0.1:8790`.

## Verification gates

- `bun run check` and affected package checks pass.
- `cd packages/desktop && pwsh scripts/guardrails.ps1` passes for desktop changes.
- Company gateway process starts and `/healthz` succeeds.
- TUI story `valimart` (`OPENCODE_STORY=valimart`) renders the real `ValimartPage`
  with an in-memory fixture store and exercises sign-in, the company workbench
  overview, model list, memory, ZenTao list/detail, notices, shared skills/MCP,
  usage, and the settings page without touching the signed-in user's credentials
  or gateway origin. The fixture rejects an empty or explicitly wrong password
  and shows the gateway error inline on the settings page.
- The live server RPC exercises sign-in, model catalog, memory, ZenTao tasks and
  actions, notices, shared configuration, usage, sign-out, and gateway `401`
  cleanup.
- A legacy 4.0 gateway fixture proves probe fallback, form login cookie capture and
  storage, cookie/origin request headers, model provider cookie headers, task-binding
  HTML mapping, usage `unavailable` degradation, and logout revocation. The opt-in live
  regression (`VALIMART_LIVE_GATEWAY` + `VALIMART_LIVE_ACCOUNT` +
  `VALIMART_LIVE_CREDENTIAL_FILE`, the last pointing to a 0600 file holding the test
  employee password because the test preload strips credential-like environment
  variables) runs the same plugin RPC flow against the deployed gateway and is skipped
  when those variables are absent. When `VALIMART_LIVE_CHAT_MODEL` names a catalog model,
  it also sends one real chat completion using the company provider's Cookie/Origin
  headers.
- Desktop fixture/story exercises sign-in, panels, sidebar, settings, and dialog layout.
- Configuration tests prove canonical `valimart-harness` paths and legacy compatibility.
- Global path tests prove `valimart-harness` data/cache/config/state roots across the util layer, SDK service discovery, CLI service registration/debug paths, and remote shell output storage.
- `bun run --cwd packages/core script/test.ts test/plugin/valimart.test.ts` proves credential isolation, image model typing, catalog separation, AnySearch cleanup/filtering, local search-default preservation, 401 session drop without retry, gateway RPC data paths, and automatic memory:
  - prompt recall is injected into the session context only as reference text;
  - a successful turn is recorded with the same `turnID` and body retried once
    after a `5xx`, then sealed once;
  - a `#不记` / `#no-memory` prompt sends only the fixed tombstone, never the user
    text, suppresses recall/record/seal for that session, and the exclusion
    survives a new plugin instance sharing the same storage;
  - a `401` during automatic memory drops the employee session.

## Legacy 4.0 specification coverage

Every file under `specs/valimart-harness/legacy-4.0/` maps to a 5.0 owner. The
mapping is intentionally capability-level: upstream OpenCode owns the generic
chat, composer, workspace, review, and working-indicator surfaces, while the
gateway, server plugin, TUI plugin, and desktop plugin own Valimart-specific
behavior.

| Legacy 4.0 specification | 5.0 owner and result |
| --- | --- |
| `employee-gateway.md` | Gateway employee/session routes + `valimart.harness` server plugin login/logout/discover RPC + TUI/desktop gateway status and sign-in flows |
| `gateway-discovery.md` | Gateway signed multicast discovery + server plugin `discoverMulticast`/`discover` RPC |
| `embedded-memory-services.md` | Gateway embedded KRouter/Python configuration and admin pages |
| `memory-panel.md` | Gateway `/desk/memory*` API + server plugin memory RPC + TUI memory tab and desktop memory tab |
| `automatic-memory.md` | Gateway automatic-memory API/store + server plugin `memory.ts` hooks/tools + TUI/desktop memory status and privacy exclusion |
| `model-endpoints.md` | Gateway model registry and admin endpoint configuration + server plugin provider registration |
| `model-options.md` | Gateway per-model options/capacity defaults + server plugin model limits, image capability, reasoning variants, and `defaultVariant` |
| `model-selection.md` | Gateway catalog/default selection + server plugin chat/image catalog separation and default-model transform |
| `model-service.md` | Gateway model proxy protocols (chat completions, responses, messages, images) + server plugin protocol package mapping |
| `portal-tools.md` | Gateway AnySearch/image tool API + server plugin AnySearch provider and image model typing |
| `admin-service-pages.md` | Gateway admin console pages and APIs (served standalone by `company/gateway`) |
| `company-settings.md` | Gateway `/desk/settings` and admin settings pages; desktop settings keeps the admin/company links under extensions |
| `share-management.md` | Gateway admin skill/MCP registration + `/desk/share-config` + server plugin skill/MCP projections + TUI/desktop shared tabs |
| `shared-runtime.md` | Server plugin skill/MCP projections with local configuration precedence and logout cleanup |
| `gateway-usage-statistics.md` | Gateway usage ledger `/desk/api/usage` + server plugin usage RPC + TUI/desktop usage tabs |
| `zentao-channel.md` | Gateway ZenTao REST/MySQL/native actions/notices + server plugin task tools/RPC + TUI/desktop task tabs and action forms |
| `desktop-release.md` | Upstream OpenCode desktop updater/release flow with Valimart product paths; gateway client release endpoint remains available. Rust internal crate/app IDs stay upstream-compatible for update and data migration, not user-visible branding. |
| `review.md` | Upstream OpenCode desktop review/diff surface; no Valimart-specific review service |
| `reasoning-default-display.md` | Upstream composer variant presentation; server plugin exposes gateway-configured reasoning levels and `defaultVariant` |
| `working-indicator.md` | Upstream TUI/desktop working indicator; Valimart contributes only gateway status via the TUI status slot and desktop titlebar pill |
| `workspace.md` | Upstream OpenCode workspace UI and authenticated server-side credential boundary; desktop/TUI never receive employee tokens; remote-control auth follows upstream Host attachment semantics |
| `email-client.md` | Intentionally removed: external MCP-capable mail clients are used instead; no sidebar, settings, command, or dependency is restored |

## Desktop workbench and settings acceptance

The desktop client is a native Rune plugin in `packages/desktop/plugins/valimart`.
It renders every core surface with `@opencode/ui` nodes and consumes only sanitized
`valimart.harness` RPC results. No core Valimart page uses a WebView or receives the
employee session token.

### Navigation ownership

- The left sidebar gains at most one compact high-frequency entry, **公司工作台**. It opens
  the session-side company panel when a session is routed and otherwise opens the Valimart
  settings page. It never adds separate sidebar entries for models, memory, ZenTao, notices,
  shared configuration, usage, administration, company drive, remote devices, or bots.
- Low-frequency destinations live in the native settings page **扩展与设备**:
  gateway administration, company drive shortcut, remote devices (upstream SSH add flow),
  browser automation, automation/goal workspace, and optional MCP/plugin integrations.
  Email is not restored as a sidebar, settings, command, or default dependency.
- The titlebar contribution is a compact status pill: signed-out gateway label, busy
  indicator while connecting, or signed-in employee name with notice count. Clicking it
  opens the Valimart settings page.

### Workbench tabs and states

The workbench is one native panel and one settings page sharing the same data owner. Its
tab strip wraps and uses semantic theme tokens, never raw colors.

| Tab | Required data and controls | Loading, empty, error |
| --- | --- | --- |
| 概览 | Employee, role, writable scopes, gateway origin/source, health, model count, notice count; sign in, sign out, configure origin, discover, refresh | Skeleton/spinner; signed-out action card; inline gateway error with retry |
| 模型 | Shared company catalog with protocol, image support, context/output limits, reasoning levels and default model | Spinner, empty catalog guidance, gateway message and retry |
| 记忆 | Scope segmented control, search, overview/recall result, automatic-memory status and personal write note when authorized | Spinner, no-hit/empty guidance, separate status failure, inline write validation |
| 任务 | Paged ZenTao list, task detail, facts, team effort, activity, native task link when authorized, dynamic action forms | Spinner, disabled/binding guidance, empty list, rejected-submit draft retention |
| 通知 | Unacknowledged assignment notices with optional task link and acknowledge action | Spinner, all-clear state, per-item failure |
| 共享 | Shared MCP transport list and Skill catalog with native Markdown preview | Spinner, separate empty states, gateway error |
| 用量 | 7d/30d/all range selector, totals, by-model rows, all-time summary; BigInt values remain decimal strings | Spinner, unavailable ledger notice distinct from zero, retry |

All forms use native `ui.field`, `ui.select`, `ui.checkbox`, and labeled groups with
consistent 8/16/24 point spacing. Task forms lock while submitting, keep-the-draft on a
rejected write, strip hidden fields from editing, and never auto-retry mutations. Sensitive
login/task-binding inputs are created once, cleared on submit or dismissal, and never stored.

### Desktop verification scenarios

- **VD-01 登录与状态**: wrong credentials keep the sign-in dialog and show the gateway's safe
  message; correct credentials update titlebar, sidebar badge, overview, and company model
  provider without exposing a token.
- **VD-02 原生界面边界**: source inspection and plugin guardrails prove the Valimart plugin
  uses `@opencode/ui` and `Server.RpcAsync` only; no `embed`, `browserSurface`, iframe, raw
  hex theme color, or `localStorage` session credential exists.
- **VD-03 单入口与设置收纳**: sidebar exposes only **公司工作台**; administration, company
  drive shortcut, remote device, browser, automation, and optional integrations are reachable
  from **扩展与设备**.
- **VD-04 任务表单**: submit disabled while a write is in flight; a 403/validation rejection
  keeps visible field values; success clears the form and re-reads task detail; delete cannot
  submit without the explicit confirmation checkbox.
- **VD-05 图片与 Markdown**: the Valimart petal logo loads from the plugin folder, shared
  Skill bodies render with native `ui.markdown`, and task/model/shared detail views keep
  padding and do not overflow at narrow width.
- **VD-06 只读降级**: signed-out tabs show action cards rather than fabricated empty data; a
  gateway outage keeps the last employee identity, marks degraded, and never loops mutations.
