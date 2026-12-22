# Valimart Harness 5.0 Manual Gateway Address Specification

**Status**: active

## Rule

First launch automatically checks the configured company gateway. Employees can
enter an address only after a failed gateway probe. Retain verified manual choices and fixed administrator overrides.

Release build → validate paired HTTPS origin and public gateway CA → embed in desktop and terminal clients → local service anonymous probe → credentials on success or manual address on connectivity failure. Bind the extra CA only to the exact compiled HTTPS origin, including port, for employee, model and update requests. Never install a system root, embed a private key, disable hostname verification or forward trust across a redirect. Production builds fail when deployment settings are missing or invalid.

## Resolution precedence

1. Admin-fixed `VALIMART_GATEWAY_ORIGIN` / `HUILIMA_GATEWAY_ORIGIN` environment
   variable. The client does not override a fixed admin origin.
2. Saved manual origin (`valimart.gateway-origin` server plugin storage).
3. Deployment default from `VALIMART_DEFAULT_GATEWAY_ORIGIN`. The desktop build
   embeds this value from the build environment or the untracked single-line
   file `packages/desktop/valimart-gateway.local` and passes it to the local
   service unless overridden at runtime. Keep private addresses outside Git.
   Probe this origin anonymously. If unreachable, report degraded health,
   keep the address for retry, and allow a verified manual override. Never
   silently switch to a different host. An automatic probe does not persist a
   manual choice. A retry of the unchanged default preserves its source.
4. Without a deployment default, check the local gateway `http://127.0.0.1:8790`.
5. Signed Ed25519 multicast discovery when
   `VALIMART_GATEWAY_DISCOVERY_PUBLIC_KEY_FILE` is set.

## Manual entry behaviour

- Accepted input: optional `http://` or `https://` scheme (omitted means
  `https://`), host, port and optional root slash. Reject URL credentials,
  business paths, query strings and fragments.
- Follow the 4.0 connection contract. Probe the candidate anonymously over
  the selected protocol before replacing the saved address. Keep the current
  origin, employee session and input draft on invalid input, connection failure
  or an unexpected response. Never follow a redirect or downgrade HTTPS.
- The CLI plugin owns the saved address and serializes boot, manual connection,
  discovery and employee session changes. Only a successful manual connection
  changes `valimart.gateway-origin`. A retry probes the saved origin again.
- Switching to a different origin clears the previous origin's session token,
  cached employee, models, notices and shared config; a different origin never
  reuses another origin's credentials.
- `configure` is rejected with a clear message when an admin environment
  origin is fixed.

## Desktop workbench

- The service owns gateway reachability separately from catalog health. Hide the address editor during startup, when connected, on invalid credentials and on model degradation. Display the current origin and offer a retry.
- When the status RPC fails offer service retry without editing the gateway.
  Desktop and TUI refresh on reconnection and plugin activation. A late status
  response must not replace a more recent gateway change.
- Keep address validation errors local to the attempted edit. Editing the field
  clears the error. A submitted address must not replace a newer draft. Probing
  the active gateway again keeps an authenticated employee's workbench open.
- The address editor, validation hint and button row have stable identities
  across loading, failure and login states. Check the full page and the narrow
  session panel for focus loss, clipped controls and overlap.
- Include host editor versions in the workbench page and dialog render keys.
  Focusing an empty field, moving the caret or composing text must redraw it
  even when the text has not changed. Submit each action only once on Enter.
- The header displays the registered Valimart petal icon in both layouts.
- The TUI `g` action and desktop submission share `configure`. Both show
  manual entry only after gateway failure and save only verified origins.

## Desktop and CLI service

Windows `dev-fast.ps1` resolves Bun's executable even for an npm shim and
defaults to the sibling CLI sources. The desktop's development CLI uses the
same system certificate trust as the packaged CLI. Both clients use `valimart-harness`
under the state and config roots, with `service-local.json` for source builds.
Respect explicit server, channel and registration overrides. User configuration,
themes, plugin options, plugin folders and WSL service configuration use the
same product-specific directory. Resolve `VALIMART_HARNESS_CONFIG_DIR`, then
`$XDG_CONFIG_HOME/valimart-harness`, then `~/.config/valimart-harness`. Empty
overrides are absent. Do not inherit `OPENCODE_CONFIG_DIR`, `OPENCODE_CONFIG`
or `OPENCODE_CONFIG_CONTENT`. Use `VALIMART_HARNESS_CONFIG` and
`VALIMART_HARNESS_CONFIG_CONTENT` for explicit file and inline options.
Keep project compatibility and managed policy separate from the user directory.
Never migrate, merge, delete or write the upstream user directory automatically.
Check both directories with different plugin and theme fixtures, including a
legacy environment override, and verify the selected configuration on restart.

```text
Desktop draft / TUI prompt → configure(origin) → server plugin → anonymous probe
  failure → keep draft and active configuration → retry
  success → persist normalized origin → detach other-origin session → changed + status
Desktop reconnect / plugin activation → status → update current origin, preserve draft
```

## Acceptance

1. With no environment override, connect to a reachable test gateway, confirm
   `originSource: manual` and the normalized address after restart.
2. An unavailable or unrelated service cannot replace a working connection.
   Retry the draft after starting the gateway without restarting the client.
3. Reject credentials, business paths, query strings and fragments without
   changing the saved origin.
4. Stopping the local service shows retry without the address editor.
5. Setting `VALIMART_GATEWAY_ORIGIN` makes `configure` return an error and
   keeps the admin origin.
6. A Windows development launch reaches the local service and the deployed
   4.0 gateway accepts the anonymous session probe without a certificate bypass.
7. Recheck a signed-in gateway, then submit an invalid address. The saved
   session remains usable and the status RPC contains no input validation error.
8. Open the workbench before RPC registration. Once the plugin is available,
   both clients load the gateway status without a manual restart.
9. After a failed probe enter an invalid path and press Enter. Correct it
   and save, then open the employee login form and check input focus.
10. Check a clean profile without corporate OS roots, anonymous HTTPS, exact-origin trust, and production login.
