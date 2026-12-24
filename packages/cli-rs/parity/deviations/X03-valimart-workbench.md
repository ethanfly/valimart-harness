# X03 — Valimart workbench and account commands

The release workflow packages the TypeScript client as `valimart`. Its built-in
workbench registers `valimart.open` with `/valimart`. It handles employee sign-in,
gateway usage, memory and personal endpoints. The release client uses
`valimart.update` between settings and status. It has no separate provider
connection, upstream highlights or subscription usage commands.

The development Rust client runs its own integration, usage, highlights and
update dialogs. It puts `usage.show` after the agent picker, `provider.connect`
and `opencode.highlights` before settings, and `opencode.update` after status.
It offers `/connect` (aliases `/auth` and `/login`) and `/usage`. It cannot render the
TypeScript workbench plugin. The production packages continue to ship the
TypeScript terminal together with the Rust desktop.

The command-order comparison translates only this exact block. The slash
comparison checks the precise differences, including aliases, so adding,
removing or renaming any of these entries requires updating the contract.
