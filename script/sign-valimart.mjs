import { createReadStream } from "node:fs"
import { writeFile } from "node:fs/promises"
import { createIndex, validateIndex } from "../company/gateway/managed-updates.mjs"

const { VERSION, VALIMART_UPDATE_SIGNING_KEY } = process.env
const index = validateIndex(await createIndex(VERSION, VALIMART_UPDATE_SIGNING_KEY, (name) => createReadStream(name)))
await writeFile("Valimart-Updates-" + VERSION + ".json", JSON.stringify(index) + "\n", { flag: "wx" })
