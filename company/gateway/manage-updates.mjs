import { selectVersion, sync } from "./managed-updates.mjs"
const home = process.env.HUILIMA_GATEWAY_HOME
if (!home) throw new Error("Set HUILIMA_GATEWAY_HOME")
const [command, version, flag] = process.argv.slice(2)
if (command === "pin") await selectVersion(home, version, flag === "--required")
else if (command === "sync" || command === "resume") console.info(await sync(home, undefined, command === "resume"))
else throw new Error("Use sync, pin <version> [--required] or resume")
