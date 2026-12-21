# Valimart Harness 5.0 Manual Gateway Address Specification

**Status**: active

## Rule

First launch automatically checks the configured company gateway. Employees can
enter an address after a connection failure or explicitly edit it in settings.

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

- Show one connection form above metrics on the overview. It remains editable
  during startup, discovery and RPC failure. Clearing the draft only clears
  the input. Display the active origin separately and respect admin settings.
- When the status RPC fails, the workbench still renders the retry action and
  the manual gateway address form. The header pill shows `服务未连接`.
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
  success only for a verified, saved manual origin. An unavailable RPC keeps
  the form usable and explains that the application service needs to reconnect.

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
4. Stopping the local OpenCode server still shows the manual gateway form in
   the workbench and a retry button.
5. Setting `VALIMART_GATEWAY_ORIGIN` makes `configure` return an error and
   keeps the admin origin.
6. A Windows development launch reaches the local service and the deployed
   4.0 gateway accepts the anonymous session probe without a certificate bypass.
7. Recheck a signed-in gateway, then submit an invalid address. The saved
   session remains usable and the status RPC contains no input validation error.
8. Open the workbench before RPC registration. Once the plugin is available,
   both clients load the gateway status without a manual restart.
9. Click the address field, enter an invalid path and press Enter. Correct it
   and save, then open the employee login form and check input focus.
