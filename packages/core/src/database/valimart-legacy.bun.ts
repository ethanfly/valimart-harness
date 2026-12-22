import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Global } from "@opencode/util/global"
import type { Valimart } from "@opencode/schema/valimart"
import { LegacyImport } from "./legacy-import.js"
import { App } from "../app.js"
import { SessionTransfer } from "../session/transfer.js"
import { KV } from "../kv.js"

const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex")
const decode = Schema.decodeUnknownSync(SessionTransfer.Data)
const prefix = "valimart.import.v4."
const directory = async (name: string) => (await stat(name).catch(() => undefined))?.isDirectory()
const same = (a: string, b: string) =>
  !!a && !!b && path.isAbsolute(a) && path.isAbsolute(b) && path.relative(a, b) === ""
const local = (name: string) => path.isAbsolute(name) && !/^[\\/]{2}/.test(name)
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
const str = (value: unknown) => (typeof value === "string" ? value : "")

type Task = {
  task_id: string
  workspace_key: string
  workspace_path: string
  workspace_identity?: string
  root_path?: string
  title?: string
  archived: number
  deleted: number
  cli_deleted?: number
  pinned?: number
  updated_at: number
}
type Legacy = {
  id: string
  parent_id: string | null
  directory: string
  title: string
  time_created: number
  time_updated: number
  time_archived: number | null
  time_deleted: number | null
  task_type?: string
  workspace_id?: string
}
type Message = { id: string; time_created: number; time_updated: number; data: string }
type Part = { id: string; message_id: string; data: string }

async function open(file: string) {
  if (!(await stat(file).catch(() => undefined))?.isFile()) return
  const db = new Database(file, { readonly: true })
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF")
  return db
}

async function tasks(root: string) {
  const db = await open(path.join(root, "v2/tasks-index.sqlite"))
  if (!db) return
  try {
    // CLI 的库由多个产品共享。必须先从本机桌面任务索引确认归属，不能只按项目路径导入。
    return db
      .query<Task, []>(
        "SELECT t.* FROM tasks t JOIN hosts h ON t.host_id=h.host_id WHERE h.kind='local' ORDER BY t.updated_at DESC",
      )
      .all()
      .filter(
        (t) =>
          !t.deleted &&
          !t.cli_deleted &&
          local(t.workspace_path) &&
          (!t.workspace_identity || same(t.workspace_identity, t.workspace_path)) &&
          same(t.workspace_key, t.workspace_path),
      )
  } finally {
    db.close()
  }
}

const limit = 16 * 1024 * 1024
async function attachment(cli: string, session: string, file: Record<string, unknown>) {
  const url = str(file.url),
    mime = str(file.mime),
    meta = object(file.metadata)
  if (!/^(?:image\/(?:png|jpe?g|webp|gif)|application\/pdf)$/i.test(mime)) return
  const head = "data:" + mime + ";base64,"
  const bytes = await (async () => {
    if (url.startsWith(head) && url.length < limit * 1.4) return Buffer.from(url.slice(head.length), "base64")
    const key = "zcode-artifact://" + session + "/"
    const id = url.slice(key.length)
    if (!url.startsWith(key) || !/^tool-result-[a-z0-9-]+$/i.test(id) || !/^sess?_[a-z0-9_-]+$/i.test(session)) return
    const root = path.join(cli, "artifacts", session)
    const name = (await readdir(root)).find((s) => path.parse(s).name.endsWith("-" + id))
    if (!name) return
    const full = path.join(root, name)
    const info = await lstat(full)
    if (!info.isFile() || info.size > limit || !same(full, await realpath(full))) return
    const bytes = await readFile(full)
    // 较早的 4.x 将图片存为文本 data URL，摘要对应解码后的原始字节。
    return bytes.subarray(0, head.length).toString() === head
      ? Buffer.from(bytes.toString().slice(head.length), "base64")
      : bytes
  })().catch(() => undefined)
  if (!bytes?.length || bytes.length > limit) return
  const image = object(meta.image)
  // 旧版压缩图的 sha256 是上传前原图的摘要，磁盘只保存转换后的图像。
  // 仅对已归属当前会话且明确标为缩放的 JPEG，按转换后长度及格式核验。
  const resized =
    url.startsWith("zcode-artifact://") &&
    image.resized === true &&
    image.transformedSizeBytes === bytes.length &&
    meta.sizeBytes !== bytes.length &&
    mime === "image/jpeg" &&
    bytes.subarray(0, 3).toString("hex") === "ffd8ff" &&
    bytes.subarray(-2).toString("hex") === "ffd9"
  if (!resized && meta.sha256 && digest(bytes) !== str(meta.sha256).replace(/^sha256:/, "")) return
  return {
    data: bytes.toString("base64"),
    mime,
    source: { type: "inline" },
    ...(str(file.filename) ? { name: path.basename(str(file.filename)) } : {}),
  }
}

function tool(p: Record<string, unknown>, fallback: string, time: { created: number; completed: number }) {
  const state = object(p.state),
    input = object(state.input)
  const success = state.status === "completed"
  // 4.x 的未结束调用只能作为历史展示，恢复 running 会导致新版尝试重新执行。
  const error = { type: "LegacyToolError", message: str(state.error) || "旧版工具调用已结束，未恢复执行" }
  return {
    type: "tool",
    name: str(p.tool) || "legacy",
    id: str(p.callID) || fallback,
    time,
    // 本地工具的终态已经记录在 state，executed 专用于供应商托管工具。
    state: success
      ? { status: "completed", input, content: [{ type: "text", text: str(state.output) }] }
      : { status: "error", input, error },
  }
}

async function convert(
  db: Database,
  cli: string,
  source: Legacy,
  task: Task | undefined,
  hash: string,
  parentID?: string,
) {
  const parts = new Map<string, Part[]>()
  for (const part of db
    .query<Part, [string]>("SELECT id,message_id,data FROM part WHERE session_id=? ORDER BY sequence,id")
    .all(source.id)) {
    const list = parts.get(part.message_id) ?? []
    list.push(part)
    parts.set(part.message_id, list)
  }
  const messages: unknown[] = []
  let excluded =
    parentID?.startsWith("ses_vm4p_") ||
    !!db
      .query("SELECT 1 FROM session_entry WHERE session_id=? AND type='runtime/company_memory_excluded' LIMIT 1")
      .get(source.id)
  for (const row of db
    .query<
      Message,
      [string]
    >("SELECT id,time_created,time_updated,data FROM message WHERE session_id=? ORDER BY sequence,time_created,id")
    .all(source.id)) {
    const m = object(JSON.parse(row.data)),
      semantics = object(m.semantics)
    if (semantics.uiVisibility === "hidden" || (m.role !== "assistant" && m.role !== "user")) continue
    if (
      m.role === "user" &&
      ((semantics.kind && semantics.kind !== "user_prompt") || (semantics.origin && semantics.origin !== "real_user"))
    )
      continue
    const id = "msg_" + digest(hash + ":" + row.id).slice(0, 28)
    const time = { created: row.time_created, completed: Math.max(row.time_created, row.time_updated) }
    const content: unknown[] = [],
      files: unknown[] = [],
      lines: string[] = []
    for (const part of parts.get(row.id) ?? []) {
      const p = object(JSON.parse(part.data))
      if (p.ignored || p.synthetic) continue
      if (m.role === "assistant") {
        if (p.type === "tool") content.push(tool(p, part.id, time))
        if ((p.type === "text" || p.type === "reasoning") && str(p.text)) content.push({ type: p.type, text: p.text })
      } else if (p.type === "text") lines.push(str(p.text))
      else if (p.type === "file") {
        const file = await attachment(cli, source.id, p)
        if (file) files.push(file)
        else lines.push("[旧附件：" + (path.basename(str(p.filename)) || str(p.mime) || "文件") + "，请重新附加]")
      }
    }
    if (m.role === "user" && (lines.length || files.length)) {
      const text = lines.join("\n\n")
      excluded ||= /#不记|#no[-_ ]?memory\b/i.test(text)
      messages.push({ type: "user", id, time: { created: time.created }, text, ...(files.length ? { files } : {}) })
    } else if (content.length)
      messages.push({
        type: "assistant",
        id,
        time,
        agent: "build",
        model: { providerID: "valimart", id: str(m.modelId) || "legacy" },
        content,
      })
  }
  const updated = Math.max(source.time_created, source.time_updated, task?.updated_at || 0)
  const archived = task ? task.archived : source.time_archived
  return decode({
    info: {
      id: (excluded ? "ses_vm4p_" : "ses_vm4_") + hash,
      ...(parentID ? { parentID } : {}),
      projectID: "global",
      title: task?.title || source.title,
      metadata: { valimartLegacy: true, legacyPinned: !!task?.pinned },
      location: { directory: source.directory },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: {
        created: source.time_created,
        updated,
        idle: updated,
        viewed: updated,
        ...(archived ? { archived: source.time_archived || updated } : {}),
      },
    },
    messages,
  })
}

type Candidate = { cli: string; source: Legacy; task?: Task; hash: string; existing?: string }
const zcode = (base: string) => (path.basename(base) === ".zcode" ? path.normalize(base) : path.join(base, ".zcode"))
const historyDir = (base: string) => (path.basename(base) === "cli" ? base : path.join(zcode(base), "cli"))

export async function scanLegacy(base: string, directories: string[], done: Set<string>) {
  const entries: Candidate[] = []
  const stats = { projects: 0, roots: 0, children: 0, archived: 0, existing: 0, pending: 0 }
  const result = (issue?: "index" | "database" | "path") => ({
    entries,
    stats,
    issue,
    stamp: digest(JSON.stringify([base && zcode(base), directories, entries])),
  })
  if (!local(base) || !directories.every(local)) return result("path")
  const owned = await tasks(zcode(base))
  if (!owned) return result("index")
  const visited = new Set<string>()
  const projects = new Set<string>()
  let found = false
  for (const cli of new Set(directories)) {
    const db = await open(path.join(cli, "db/db.sqlite"))
    if (!db) continue
    found = true
    try {
      const sources = db.query<Legacy, []>("SELECT * FROM session ORDER BY id").all()
      const byID = new Map(sources.map((s) => [s.id, s]))
      const children = new Map<string, Legacy[]>()
      for (const s of sources) {
        if (!s.parent_id || (s.task_type && !["subagent_child", "workflow_child"].includes(s.task_type))) continue
        const list = children.get(s.parent_id) ?? []
        list.push(s)
        children.set(s.parent_id, list)
      }
      for (const task of owned) {
        const first = byID.get(task.task_id),
          work = task.root_path || task.workspace_path
        if (
          !first ||
          first.parent_id ||
          (first.task_type && first.task_type !== "interactive") ||
          !local(work) ||
          !same(first.directory, work) ||
          !(await directory(work))
        )
          continue
        const queue = [first]
        for (const source of queue) {
          if (visited.has(source.id) || source.time_deleted || source.workspace_id || !same(source.directory, work))
            continue
          visited.add(source.id)
          const hash = digest(source.id).slice(0, 24)
          const existing = ["ses_vm4_" + hash, "ses_vm4p_" + hash].find((key) => done.has(key))
          entries.push({ cli, source, hash, existing, task: source === first ? task : undefined })
          if (source === first) {
            projects.add(work)
            stats.roots++
            if (task.archived) stats.archived++
          } else stats.children++
          if (existing) stats.existing++
          else stats.pending++
          queue.push(...(children.get(source.id) ?? []))
        }
      }
    } finally {
      db.close()
    }
  }
  stats.projects = projects.size
  return result(found ? undefined : "database")
}

async function locate(home: string, profile: string, done: Set<string>, override?: string, history?: string) {
  // 手动指定备份时不依赖本机旧设置，损坏的 setting.json 不能阻止恢复。
  if (!local(profile) || (override && !local(override)) || (history && !local(history))) return scanLegacy("", [], done)
  const setting = override
    ? "{}"
    : await readFile(path.join(profile, ".zcode/v2/setting.json"), "utf8").catch((e: NodeJS.ErrnoException) => {
        if (e.code !== "ENOENT") throw e
        return "{}"
      })
  const base = override || str(object(JSON.parse(setting)).dataBaseDir) || profile
  const directories = history ? [historyDir(history)] : [path.join(zcode(base), "cli"), path.join(home, ".zcode/cli")]
  return scanLegacy(base, directories, done)
}

async function* rowsFor(entries: Candidate[]) {
  const mapped = new Map<string, string>()
  let current: string | undefined
  let db: Database | undefined
  try {
    for (const { source, task, existing, hash, cli } of entries) {
      if (existing) {
        mapped.set(source.id, existing)
        continue
      }
      const parent = source.parent_id ? mapped.get(source.parent_id) : undefined
      if (source.parent_id && !parent) continue
      if (current !== cli) {
        db?.close()
        db = undefined
        db = await open(path.join(cli, "db/db.sqlite"))
        current = cli
      }
      const reader = db
      if (!reader) throw new Error("Legacy history unavailable")
      yield {
        read: async () => {
          const data = await convert(reader, cli, source, task, hash, parent)
          if (data.messages.length) mapped.set(source.id, data.info.id)
          return data
        },
        failed: () => mapped.delete(source.id),
      }
    }
  } finally {
    db?.close()
  }
}

export async function* readLegacy(home: string, profile: string, done: Set<string>, override?: string) {
  yield* rowsFor((await locate(home, profile, done, override)).entries)
}

export const migrateLegacy = Effect.gen(function* () {
  const { home } = yield* Global.Service
  const isolated = !!process.env.OPENCODE_TEST_HOME
  const automatic = isolated || (yield* App.Service).version.startsWith("5.")
  const config = isolated
    ? home
    : process.platform === "win32"
      ? process.env.APPDATA
      : process.platform === "darwin"
        ? path.join(home, "Library/Application Support")
        : process.env.XDG_CONFIG_HOME || path.join(home, ".config")
  if (!config) return
  const profile = (!isolated && process.env.ZCODE_DESKTOP_HOME_DIR) || path.join(config, "Huilima/data")
  const transfer = yield* SessionTransfer.Service
  const kv = yield* KV.Service
  const legacy = yield* LegacyImport.Service
  const request = (input: Valimart.LegacyRequest | { action: "auto" }): Effect.Effect<Valimart.LegacyResult> =>
    Effect.gen(function* () {
      const done = new Set((yield* KV.scanAll(kv, prefix)).map((row) => row.key.slice(prefix.length)))
      const source = input.action === "auto" ? undefined : input
      const base = source?.directory || (isolated ? undefined : process.env.ZCODE_DATA_BASE_DIR)
      const plan = yield* Effect.tryPromise(() => locate(home, profile, done, base, source?.history))
      if (plan.issue) return { phase: "error", issue: plan.issue } as const
      if (input.action === "preview") return { phase: "preview", stamp: plan.stamp, ...plan.stats } as const
      if (input.action === "import" && input.stamp !== plan.stamp) return { phase: "error", issue: "changed" } as const
      const rows = rowsFor(plan.entries)
      let imported = 0,
        failed = 0
      yield* Effect.gen(function* () {
        while (true) {
          const next = yield* Effect.tryPromise(() => rows.next())
          if (next.done) break
          const row = next.value
          yield* Effect.gen(function* () {
            const data = yield* Effect.tryPromise(row.read)
            if (!data.messages.length) return
            yield* transfer.import({ data, location: data.info.location, legacyReceipt: prefix + data.info.id })
            imported++
          }).pipe(
            Effect.catchCause(() => {
              row.failed()
              return Effect.logWarning("Valimart 4.x session skipped", { count: ++failed })
            }),
          )
          yield* Effect.yieldNow
        }
      }).pipe(Effect.ensuring(Effect.promise(() => rows.return(undefined))))
      const skipped = plan.stats.pending - imported - failed
      if (imported || failed) yield* Effect.logInfo("Valimart 4.x session migration", { imported, failed, skipped })
      return { phase: "done", ...plan.stats, imported, failed, skipped } as const
    }).pipe(
      Effect.catchCause(() =>
        Effect.logWarning("Valimart 4.x archive unavailable").pipe(
          Effect.as({ phase: "error", issue: "read" } as const),
        ),
      ),
    )
  yield* legacy.start(request, automatic ? request({ action: "auto" }).pipe(Effect.asVoid) : Effect.void)
})
