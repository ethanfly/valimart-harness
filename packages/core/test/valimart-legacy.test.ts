import { expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { readLegacy } from "../src/database/valimart-legacy.bun"

test("only owned 4.x sessions and descendants migrate, keeping order, privacy and local attachments", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "vm-upgrade-"))
  try {
    const profile = path.join(home, "Huilima/data")
    const custom = path.join(home, "自定义 目录")
    const work = path.join(home, "project")
    const cli = path.join(home, ".zcode/cli")
    for (const dir of [
      work,
      path.join(profile, ".zcode/v2"),
      path.join(custom, ".zcode/v2"),
      path.join(cli, "db"),
      path.join(cli, "artifacts/ses_a"),
    ])
      await mkdir(dir, { recursive: true })
    await writeFile(path.join(profile, ".zcode/v2/setting.json"), JSON.stringify({ dataBaseDir: custom }))
    await writeFile(path.join(cli, "artifacts/ses_a/input-tool-result-picture.png"), "fixture")
    const index = new Database(path.join(custom, ".zcode/v2/tasks-index.sqlite"))
    index.exec(
      "CREATE TABLE hosts(host_id,kind); INSERT INTO hosts VALUES ('local','local'),('remote','ssh'); CREATE TABLE tasks(task_id,workspace_key,workspace_path,workspace_identity,root_path,host_id,title,archived,deleted,cli_deleted,pinned,created_at,updated_at)",
    )
    for (const id of ["ses_a", "ses_removed", "ses_remote", "ses_wrong"])
      index.run("INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", [
        id,
        work,
        work,
        null,
        work,
        id === "ses_remote" ? "remote" : "local",
        "保留标题",
        1,
        Number(id === "ses_removed"),
        0,
        1,
        1,
        42,
      ])
    index.close()
    const db = new Database(path.join(cli, "db/db.sqlite"))
    db.exec(
      "CREATE TABLE session(id,parent_id,directory,owner_project_path,title,time_created,time_updated,time_archived,time_deleted,task_type,workspace_id); CREATE TABLE session_entry(session_id,type); CREATE TABLE message(id,session_id,data,time_created,time_updated,sequence); CREATE TABLE part(id,session_id,message_id,data,sequence)",
    )
    db.exec("INSERT INTO session_entry VALUES ('ses_a','runtime/company_memory_excluded')")
    for (const id of ["ses_a", "ses_child", "ses_foreign", "ses_removed", "ses_remote", "ses_wrong"]) {
      db.run("INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?,?)", [
        id,
        id === "ses_child" ? "ses_a" : null,
        id === "ses_wrong" ? home : work,
        work,
        "original",
        1,
        42,
        null,
        null,
        id === "ses_child" ? "workflow_child" : "interactive",
        null,
      ])
      db.run("INSERT INTO message VALUES (?,?,?,?,?,?)", ["u", id, JSON.stringify({ role: "user" }), 2, 2, 0])
      db.run("INSERT INTO part VALUES (?,?,?,?,?)", [
        "p",
        id,
        "u",
        JSON.stringify({ type: "text", text: "**hello**" }),
        0,
      ])
    }
    db.run("INSERT INTO part VALUES (?,?,?,?,?)", [
      "file",
      "ses_a",
      "u",
      JSON.stringify({ type: "file", mime: "image/png", url: "zcode-artifact://ses_a/tool-result-picture" }),
      1,
    ])
    db.run("INSERT INTO part VALUES (?,?,?,?,?)", [
      "unsafe",
      "ses_a",
      "u",
      JSON.stringify({ type: "file", mime: "text/plain", url: "file:///private.txt" }),
      2,
    ])
    db.run("INSERT INTO message VALUES (?,?,?,?,?,?)", ["a", "ses_a", JSON.stringify({ role: "assistant" }), 3, 4, 1])
    db.run("INSERT INTO part VALUES (?,?,?,?,?)", [
      "tool",
      "ses_a",
      "a",
      JSON.stringify({ type: "tool", tool: "example", callID: "request", state: { status: "running", input: {} } }),
      0,
    ])
    db.close()
    const rows = await Array.fromAsync(readLegacy(home, profile, new Set()), (row) => row.read())
    expect(rows).toHaveLength(2)
    const data = rows[0]!
    expect(data.info.title).toBe("保留标题")
    expect(data.info.id.startsWith("ses_vm4p_")).toBe(true)
    expect(data.info.time.archived).toBeDefined()
    expect(data.messages[0]).toMatchObject({ type: "user", files: [{ data: "Zml4dHVyZQ==" }] })
    expect(data.messages[0]).toHaveProperty("text", expect.stringContaining("**hello**"))
    expect(data.messages[1]).toMatchObject({
      type: "assistant",
      content: [{ type: "tool", state: { status: "error" } }],
    })
    const child = rows[1]!
    expect(child.info.parentID).toBe(data.info.id)
    expect(child.info.id.startsWith("ses_vm4p_")).toBe(true)
    expect(child.messages[0]!.id).not.toBe(data.messages[0]!.id)
    expect(await Array.fromAsync(readLegacy(home, profile, new Set(rows.map((x) => x.info.id))))).toEqual([])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
