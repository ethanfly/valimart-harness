# Shared skill and MCP administration

## Product contract

Gateway administrators manage shared skills and MCP servers on independent pages. Both project the one persisted employee-directory share configuration; these pages do not create another store. Local desktop skills/MCP remain independent. Existing employee SSE and runtime delivery are unchanged.

- Skill list supports add, edit, rename and delete, plus `.md` upload. File API reads UTF-8 into the ordinary content textarea; submission stays URLencoded. Browser upload limit is 128 KiB; the existing schema enforces 32,768 characters per skill, 64 skills maximum. Uploaded text never runs as HTML.
- MCP list supports add, edit, rename, delete and a raw JSON editor/import. Import accepts the current server array, `{mcpServers: [...]}`, or conventional `{mcpServers: {name: {type,url,headers}}}`. Missing URL-server type defaults to HTTP only in conventional/raw input. Explicit `streamableHttp` normalizes to `http`; `sse` stays SSE.
- Remote stdio, commands, args, env, cwd and embedded authentication are rejected by the existing shared-config schema. Stdio belongs in the local client configuration, never remote execution. Existing credential/header restrictions remain enforced.
- Raw MCP import replaces only the MCP list. Individual operations replace only their selected row. Names must satisfy the existing schema and be unique within each list. Rename cannot overwrite another row.
- Existing invalid stored configuration fails closed (503), never silently clears the counterpart list.

## Interface and ownership

`share-management.mjs` exports `renderSkillManagement(data)` and `renderMcpManagement(data)` HTML fragments (`data.shareConfig`), `saveSharedManagement(form, {directory, admitted}, kind)` with `kind` = `skills` or `mcp`, and `Fault` with numeric `status` (`SharedManagementFault` is the identical exported alias for main-route catches).

Forms POST to `/admin/settings/skills` or `/admin/settings/mcp`; common fields are `revision`, `action=upsert|delete|import`, `originalName` for edit/delete. Skill upsert uses `name,content`; MCP upsert uses `name,type,url,headers` (headers JSON object). Raw import uses `payload`.

`share-management-script.mjs` exports `shareManagementScript`. Main adminLayout loads same-origin `/admin/share-management.js` once for each skill/MCP page; render fragments contain no script tags or inline event handlers. Outer forms use `.fields`, with only paired short fields in nested `.form-grid`; content and Raw JSON editors remain full width. Main owns authentication, same-origin POST admission, routing, bounded URLencoded body parsing and CSP allowing admin-only `script-src 'self'`.

```text
form snapshot + SHA-256 revision
  -> main authentication + origin check
  -> directory BEGIN IMMEDIATE
  -> recheck admitted + hash current entire config (409 if stale)
  -> normalize selected mutation + untouched counterpart
  -> directory.saveShareConfig
  -> commit / rollback -> main PRG redirect
```

The synchronous directory transaction is the sole write owner. No await occurs between revision comparison and commit. Revoked admission yields 401. Invalid input yields 400; missing edit/delete target or stale revision yields 409. Any write exception rolls back. Cross-page edits require refresh rather than overwriting newer data. Hashes are concurrency tokens, not authorization.

## Acceptance evidence

Node tests use disposable real SQLite employee directories: empty rendering, HTML escaping, add/edit/rename/delete, raw formats, counterpart preservation, duplicate rejection, URL/header/stdio rejection, Unicode size bounds, stale/missing revision (including another connection), revoked admission and persistence across reopen. Browser script has deterministic File API regression coverage for stale reads and manual recovery; actual Chrome with same-origin-only CSP verified UTF-8 `.md` reading, name validation, byte/character limits and error recovery. No live gateway credentials or upstream services are required.
