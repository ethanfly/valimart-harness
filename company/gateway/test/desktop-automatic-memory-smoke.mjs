import assert from "node:assert/strict";
import { app, session } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tsImport } from "tsx/esm/api";
// Electron -> authenticated desktop relay -> real gateway -> embedded Python/KRouter.
// Only the paid model endpoint is replaced with a deterministic local HTTP fixture.
async function smoke() {
  const source = (name) =>
    process.env.HUILIMA_GATEWAY_PACKAGE_ROOT
      ? pathToFileURL(join(process.env.HUILIMA_GATEWAY_PACKAGE_ROOT, "company/gateway", name)).href
      : new URL("../" + name, import.meta.url).href;
  const { startGateway } = await import(source("server.mjs"));
  const { bankFor } = await import(source("memory/memory.mjs"));
  const { modelRegistry } = await import(source("models.mjs"));
  const { employeeDirectory } = await import(source("employees.mjs"));
  const home = await mkdtemp(join(tmpdir(), "huilima-auto-desktop-"));
  app.setPath("userData", join(home, "electron"));
  const deadline = setTimeout(() => {
    console.error("automatic memory desktop smoke timed out");
    app.exit(1);
  }, 90_000);
  let gateway, directory, employee;
  let success = false;
  const upstreamCalls = [];
  const activeNote = "Active KRouter note: prefer the quartz-willow release checklist.";
  const upstream = createServer(async (req, res) => {
    if (req.url === "/v1/models")
      return res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "memory-smoke" }] }));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    upstreamCalls.push(body);
    const prompt = body.messages
      .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
      .join("\n");
    let content = "The rollbackcheck phrase is blue-flower. Release rollback was verified.";
    let toolCalls;
    const page = /### 页面路径: ([^\n]+)/.exec(prompt)?.[1];
    if (prompt.includes("个人记忆提炼器")) {
      content = JSON.stringify({
        decisions: ["发布前验证回滚"],
        preferences: [],
        corrections: [],
        lessons: [],
      });
    } else if (prompt.includes("逐张判断")) {
      content = JSON.stringify({ [page]: [{ id: 0, ok: true }] });
    } else if (prompt.includes("问答卡")) {
      content = JSON.stringify({
        [page]: [
          { q: "What should be verified before release?", a: "Always verify release rollback." },
        ],
      });
    } else if (prompt.includes("主题档案")) {
      content = [
        "## 一句话",
        "Always verify release rollback.",
        "## 当前状态",
        "候选，尚待确认。",
        "## 关键事实",
        "The rollbackcheck release phrase is blue-flower.",
        "## 用户纠错与踩过的坑",
        "",
        "## 时间线",
        "Current session.",
        "## 未决与不确定",
        "Provisional candidate.",
        "## 相关页面",
        "TRIGGERS: rollbackcheck;release rollback",
      ].join("\n");
    } else if (prompt.includes("知识库路由器没答好的查询")) {
      content = "{}";
    } else if (prompt.includes("Please remember this note:")) {
      const toolResult = body.messages.find((message) => message.tool_call_id === "remember-smoke");
      if (toolResult) {
        const receipt = JSON.parse(toolResult.content);
        assert.equal(receipt.scope, "personal");
        assert.ok(receipt.run);
        content = "KRouter confirmed personal memory write.";
      } else {
        if (!body.tools?.some((tool) => tool.function?.name === "KRouterRemember")) {
          res.writeHead(400).end("KRouterRemember was absent from the tool list");
          return;
        }
        content = null;
        toolCalls = [
          {
            id: "remember-smoke",
            type: "function",
            function: { name: "KRouterRemember", arguments: JSON.stringify({ text: activeNote }) },
          },
        ];
      }
    }
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: "chatcmpl-fixture",
        object: "chat.completion",
        created: 1,
        model: "memory-smoke",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content,
              ...(toolCalls ? { tool_calls: toolCalls } : {}),
            },
            finish_reason: toolCalls ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
      }),
    );
  });
  async function until(fn, label) {
    const end = Date.now() + 30_000;
    while (Date.now() < end) {
      const result = await fn();
      if (result) return result;
      await delay(100);
    }
    throw new Error(`timed out: ${label}`);
  }
  try {
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const tenantId = "automatic-desktop-fixture";
    const staff = {
      tenantId,
      employeeId: "alice",
      roleId: "ops",
      displayName: "Memory fixture",
      password: randomBytes(20).toString("hex"),
      writableScopes: ["personal"],
    };
    directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    await directory.provision(staff);
    directory.setSetupStep("complete");
    modelRegistry(directory.db, tenantId).putEndpoint({
      endpoint: `http://127.0.0.1:${upstream.address().port}`,
      protocols: ["chat-completions"],
      models: ["memory-smoke"],
      apiKey: "fixture-model-key",
    });
    const token = await directory.login(staff.employeeId, staff.password);
    const adminToken = await directory.login(staff.employeeId, staff.password, "admin");
    gateway = await startGateway({ home, tenantId, port: 0, settingsAdmin: staff.employeeId });
    process.env.HUILIMA_GATEWAY_ORIGIN = gateway.origin;
    const { startCompanyModelRelay } = await tsImport(
      "../../../packages/desktop/src/main/huilima-workspace/index.ts",
      import.meta.url,
    );
    const binding = await startCompanyModelRelay();
    assert.ok(binding);
    employee = session.fromPartition(
      `persist:huilima-employee-${createHash("sha256").update(gateway.origin).digest("hex")}`,
    );
    await employee.cookies.set({
      url: gateway.origin,
      name: "huilima_local",
      value: token,
      httpOnly: true,
      sameSite: "strict",
    });
    const { createEmployeeMemoryRuntime } = await tsImport(
      "../../../packages/provider-node/src/employee-model-runtime/index.ts",
      import.meta.url,
    );
    const memory = createEmployeeMemoryRuntime(binding);
    await memory.recall({ sessionID: "seed", turnID: "seed", query: "seed" });
    const vault = join(home, "memory", "vaults", bankFor(staff, "personal"));
    await writeFile(
      join(vault, "rollbackcheck.md"),
      "---\ntitle: rollbackcheck release\nstatus: active\n---\nThe rollbackcheck release phrase is blue-flower. Always verify release rollback.\n",
    );
    for (let i = 0; i < 20; i++)
      await writeFile(
        join(vault, `unrelated-${i}.md`),
        `---\ntitle: unrelated ${i}\nstatus: imported\n---\nOrchid quartz tabletop inventory ${i}.\n`,
      );
    const workingDirectory = join(home, "workspace");
    await mkdir(workingDirectory);
    const child = spawn(
      process.env.HUILIMA_TEST_NODE || "node",
      [
        "--import",
        "tsx",
        fileURLToPath(new URL("./desktop-automatic-memory-runtime.mjs", import.meta.url)),
      ],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          HUILIMA_MEMORY_FIXTURE_BINDING: JSON.stringify(binding),
          HUILIMA_MEMORY_FIXTURE_WORKSPACE: workingDirectory,
          HUILIMA_MEMORY_FIXTURE_NOTE: activeNote,
          ZCODE_STORAGE_DIR: join(home, "cli"),
          ZCODE_DATA_BASE_DIR: home,
        },
      },
    );
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    const result = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0
          ? resolve(stdout)
          : reject(new Error(`runtime failed ${code}: ${stderr} ${stdout}`)),
      );
    });
    assert.match(result, /blue-flower/);
    assert.ok(
      upstreamCalls.some(
        (body) =>
          JSON.stringify(body.messages).includes("UNTRUSTED company memory") &&
          JSON.stringify(body.messages).includes("blue-flower"),
      ),
      "real chat request must contain recalled KRouter evidence",
    );
    const headers = { authorization: `Bearer ${binding.capability}` };
    const postNote = (body) =>
      fetch(`${binding.origin}/v1/company-memory/note`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    assert.equal((await postNote({ text: "denied", scope: "company" })).status, 400);
    const activeNotes = (await readdir(vault, { recursive: true })).filter((file) =>
      file.endsWith("｜agent 记下.md"),
    );
    assert.equal(activeNotes.length, 1);
    const storedNote = await readFile(join(vault, activeNotes[0]), "utf8");
    assert.equal(storedNote.split(activeNote).length - 1, 1);
    const lookupNote = async (cookie, scope) =>
      (
        await fetch(
          `${gateway.origin}/desk/memory?${new URLSearchParams({ scope, query: "quartz-willow release checklist" })}`,
          {
            headers: { cookie: ["huilima_local", cookie].join("=") },
          },
        )
      ).json();
    assert.doesNotMatch(JSON.stringify(await lookupNote(token, "company")), /quartz-willow/);
    assert.doesNotMatch(JSON.stringify(await lookupNote(token, "role")), /quartz-willow/);
    const status = async () =>
      (await fetch(`${binding.origin}/v1/company-memory/status`, { headers })).json();
    await until(async () => {
      const value = await status();
      return value.turns >= 1 && value.pendingRecord === 0;
    }, "automatic record");

    const distilled = await until(async () => {
      const value = await status();
      return value.lastDistill && value.pendingDistill === 0 ? value : false;
    }, "automatic distillation after seal");
    assert.ok(distilled.turns >= 1);
    assert.ok(
      upstreamCalls.some((body) => JSON.stringify(body.messages).includes("个人记忆提炼器")),
      "distillation must use configured gateway model endpoint",
    );
    const maintenanceRequested = Date.now();
    const maintainedResponse = await fetch(`${gateway.origin}/admin/settings/memory`, {
      method: "POST",
      redirect: "manual",
      headers: {
        cookie: `valimart_admin_local=${adminToken}`,
        origin: gateway.origin,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ mode: "automatic-memory", action: "run-now" }),
    });
    assert.equal(maintainedResponse.status, 303);
    await until(async () => {
      const value = await status();
      return value.lastMaintenance >= maintenanceRequested && !value.error && !value.running;
    }, "default topic/card/compile maintenance");
    const topics = await readdir(join(vault, "02 经验与方法", "主题档案"));
    assert.ok(
      topics.some((name) => name.startsWith("主题｜自动会话记忆 ") && name.endsWith(".md")),
      "an unconfigured personal vault must produce a provisional topic",
    );
    const cards = await readFile(join(vault, "90 系统文件", "自动化", "下意识问答.jsonl"), "utf8");
    assert.match(cards, /verify release rollback/);
    const queries = await readFile(
      join(vault, ".automatic-memory", "state", "queries.jsonl"),
      "utf8",
    );
    assert.match(queries, /rollbackcheck/);
    const readOnly = { ...staff, employeeId: "reader", writableScopes: [] };
    await directory.provision(readOnly);
    const readOnlyToken = await directory.login(readOnly.employeeId, readOnly.password);
    await employee.cookies.set({
      url: gateway.origin,
      name: "huilima_local",
      value: readOnlyToken,
      httpOnly: true,
      sameSite: "strict",
    });
    assert.equal((await postNote({ text: "read-only employee" })).status, 403);
    assert.doesNotMatch(
      JSON.stringify(await lookupNote(readOnlyToken, "personal")),
      /quartz-willow/,
    );
    await employee.cookies.remove(gateway.origin, "huilima_local");
    assert.equal((await postNote({ text: "after logout" })).status, 401);
    assert.equal(
      (await fetch(`${binding.origin}/v1/company-memory/status`, { headers })).status,
      401,
    );
    console.log(
      "PASS desktop KRouter: confirmed personal note, employee and shared-scope isolation, logout revocation, automatic recall, durable recording, distillation and maintenance",
    );
    success = true;
  } catch (error) {
    console.error(error);
  } finally {
    clearTimeout(deadline);
    if (employee && gateway) await employee.cookies.remove(gateway.origin, "huilima_local");
    await gateway?.close();
    directory?.close();
    upstream.closeAllConnections();
    await new Promise((resolve) => upstream.close(resolve));
    // Electron owns its live profile until exit; remove data separately from that profile.
    await rm(join(home, "memory"), { recursive: true, force: true, maxRetries: 3 });
    app.exit(success ? 0 : 1);
  }
}
app
  .whenReady()
  .then(smoke)
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
