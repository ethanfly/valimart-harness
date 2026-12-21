// Opt-in, mutating smoke for a disposable ZenTao 22.7 fixture, never a shared installation.
// Use the repo-pinned Node: node company/gateway/test/live-zentao-smoke.mjs --disposable
// Pipe private JSON {"base":"http://127.0.0.1:<port>/api.php/v1","token":"<fresh>"} on stdin.
// For a GET-style ZenTao Web fixture, also pass "webRequestType":"GET". Default: PATH_INFO.
// Seed a non-admin fixturedev (stock dev group with my.work), and fixturepeer on the same
// execution team. Solo tasks: #7201 "Own fixture task" (fixturedev, doing, 1h consumed, 4h left),
// #7202 "Peer fixture task" (fixturepeer). Re-seed before rerunning. Use a private OS temp dir.
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { employeeDirectory } from "../employees.mjs";
import { bankFor } from "../memory/memory.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const check = (ok, label) => {
  if (!ok) throw new Error(label);
};
const account = "fixturedev",
  peer = "fixturepeer",
  id = 7201,
  peerId = 7202;
const listPath = "/user?fields=task&type=assignedTo&limit=20&page=1";
const detailPath = `/desk/tasks/${id}`,
  back = "/desk/tasks?updated=1";
const assignee = (v) => v?.account ?? v;

async function smoke() {
  check(
    !process.stdin.isTTY && process.versions.node.startsWith("24."),
    "Requires Node 24 and protected JSON stdin",
  );
  let input = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    input += chunk;
    check(input.length <= 4096, "Input too large");
  }
  let config;
  try {
    config = JSON.parse(input);
  } catch {
    throw new Error("Invalid fixture JSON");
  }
  const { base, token, webRequestType = "PATH_INFO" } = config;
  check(["GET", "PATH_INFO"].includes(webRequestType), "Invalid fixture Web request type");
  check(
    /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/api\.php\/v1$/.test(base) &&
      Number(new URL(base).port) >= 1024,
    "Requires a literal loopback fixture URL",
  );
  check(typeof token === "string" && /^[!-~]{1,2048}$/.test(token), "Invalid fixture token");
  async function native(path) {
    const r = await fetch(base + path, {
      headers: { Token: token },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    check(r.status === 200, `ZenTao GET ${path}: ${r.status}`);
    return r.json();
  }
  const identity = await native("/user?fields=rights");
  check(
    identity.profile?.admin === false &&
      identity.profile.account === account &&
      identity.rights?.rights?.my?.work,
    "Wrong fixture employee or missing my.work",
  );
  const mine = (await native(listPath)).task;
  const own = mine?.tasks?.[0];
  check(
    Number(mine?.total) === 1 &&
      mine.tasks.length === 1 &&
      Number(own.id) === id &&
      own.status === "doing" &&
      own.name === "Own fixture task" &&
      own.assignedTo === account,
    "Fixture must have exactly the untouched assigned task",
  );
  const seeded = await native(`/tasks/${id}`);
  check(
    assignee(seeded.assignedTo) === account &&
      Number(seeded.consumed) === 1 &&
      Number(seeded.left) === 4 &&
      Number(seeded.progress) === 20,
    "Fixture requires 20% initial progress",
  );
  const other = await native(`/tasks/${peerId}`);
  check(
    other.name === "Peer fixture task" &&
      assignee(other.assignedTo) === peer &&
      Number(own.execution) === Number(other.execution),
    "Missing independent peer task in same execution",
  );
  console.log(
    "Native /user: non-admin; my.work granted; task.total=1; task.tasks=[7201]; status=doing; peer excluded",
  );

  const fixtureRoot = await mkdtemp(join(tmpdir(), "huilima-live-zt-"));
  const tenantId = "smoke",
    employeeId = "employee",
    settingsAdmin = "settings-owner";
  const bindingDir = join(fixtureRoot, "zentao"),
    db = join(fixtureRoot, "employees.sqlite");
  const binding = join(bindingDir, `${bankFor({ tenantId, employeeId }, "personal")}.json`);
  const password = randomBytes(24).toString("hex");
  let child, closed;
  try {
    await mkdir(bindingDir, { mode: 0o700 });
    const directory = employeeDirectory(db, tenantId);
    try {
      for (const who of [employeeId, settingsAdmin])
        await directory.provision({ employeeId: who, roleId: "dev", displayName: who, password });
    } finally {
      directory.close();
    }
    // Launch the actual CLI so the env-to-server wiring is part of the smoke. Do not
    // inherit real gateway config, API keys, proxy settings or Node startup hooks.
    child = spawn(process.execPath, [fileURLToPath(new URL("../server.mjs", import.meta.url))], {
      cwd: fixtureRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
      env: {
        ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
        TEMP: fixtureRoot,
        TMP: fixtureRoot,
        TMPDIR: fixtureRoot,
        HUILIMA_GATEWAY_HOME: fixtureRoot,
        HUILIMA_TENANT_ID: tenantId,
        HUILIMA_PORT: "0",
        HUILIMA_KROUTER_ORIGIN: "http://127.0.0.1:1",
        HUILIMA_SETTINGS_ADMIN: settingsAdmin,
        HUILIMA_ZENTAO_BASE: base,
        ...(config.webRequestType && { HUILIMA_ZENTAO_WEB_REQUEST_TYPE: webRequestType }),
      },
    });
    closed = new Promise((resolve) => child.once("close", resolve));
    const lines = createInterface({ input: child.stdout });
    const [ready] = await Promise.race([
      once(lines, "line", { signal: AbortSignal.timeout(10000) }),
      closed.then(() => {
        throw new Error("Gateway exited before startup");
      }),
      once(child, "error").then(() => {
        throw new Error("Could not launch gateway");
      }),
    ]);
    const origin = /^Company gateway ready: (http:\/\/127\.0\.0\.1:\d+)$/.exec(ready)?.[1];
    check(origin, "Unexpected gateway startup address");
    async function request(path, cookie, form, expected) {
      const response = await fetch(origin + path, {
        method: form ? "POST" : "GET",
        redirect: "manual",
        headers: { origin, ...(cookie ? { cookie } : {}) },
        body: form ? new URLSearchParams(form) : undefined,
        signal: AbortSignal.timeout(18000),
      });
      const html = await response.text();
      console.log(`${form ? "POST" : "GET"} ${path}: ${response.status}`);
      check(
        [expected].flat().includes(response.status),
        `${path}: expected ${expected}, got ${response.status}`,
      );
      check(!html.includes(token) && !html.includes(password), "Sensitive value appeared in HTML");
      return { html, status: response.status, headers: response.headers };
    }
    async function login(who) {
      const { headers } = await request("/desk/login", "", { account: who, password }, 303);
      const cookie = headers.get("set-cookie")?.split(";")[0];
      check(cookie, "No employee session cookie");
      return cookie;
    }
    console.log("Loopback gateway:", origin, process.version);
    await request("/desk/tasks", "", null, 401);
    const employee = await login(employeeId),
      admin = await login(settingsAdmin);
    await request("/desk/tasks", employee, null, 503);
    await request("/desk/settings", employee, { channel: "zentao" }, 403);
    await request("/desk/settings", admin, null, 200);
    await request("/desk/settings", admin, { channel: "zentao" }, 303);
    await request("/desk/tasks", employee, null, 403);
    await writeFile(binding, JSON.stringify({ account, token }), { flag: "wx", mode: 0o600 });
    const listHtml = async (path) => (await request(path, employee, null, 200)).html;
    const list = await listHtml("/desk/tasks");
    check(
      list.includes(`href="${detailPath}"`) && !list.includes(`href="/desk/tasks/${peerId}"`),
      "Wrong task links",
    );
    let detail = (await request(detailPath, employee, null, 200)).html;
    const getStyle = webRequestType === "GET";
    for (const [page, gatewayPath, webPath] of [
      [
        list,
        "/desk/tasks/native",
        getStyle ? "/index.php?m=my&f=work&mode=task" : "/my-work-task.html",
      ],
      [
        detail,
        `${detailPath}/native`,
        getStyle ? `/index.php?m=task&f=view&taskID=${id}` : `/task-view-${id}.html`,
      ],
    ]) {
      check(page.includes(`href="${gatewayPath}"`), "Missing native task entry");
      const { html } = await request(gatewayPath, employee, null, 200);
      const target = JSON.parse(html).url;
      check(target === new URL(webPath, base).href, "Incorrect native task URL");
      const signedOut = await fetch(target, {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
      const referer = Buffer.from(webPath)
        .toString("base64")
        .replaceAll("/", ".")
        .replaceAll("+", "_");
      const login = getStyle
        ? `/index.php?m=user&f=login&referer=${referer}`
        : `/user-login-${referer}.html`;
      check(
        signedOut.status === 302 && signedOut.headers.get("location") === login,
        "ZenTao login lost the requested task route",
      );
    }
    console.log(
      `${webRequestType} native list and detail #${id}: correct gateway targets and anonymous ZenTao login redirects`,
    );
    const description = "<p>Fixture <strong>rich text</strong> &amp; review</p>";
    const revision = (html) => {
      const value = /name="descRevision" value="([a-f0-9]{64})"/.exec(html)?.[1];
      check(value, "Description revision is missing");
      return value;
    };
    const oldRevision = revision(detail);
    await request(
      detailPath + "/edit",
      employee,
      { name: seeded.name, desc: description, descRevision: oldRevision },
      303,
    );
    check((await native(`/tasks/${id}`)).desc === description, "Rich description was not retained");
    await request(
      detailPath + "/edit",
      employee,
      { name: seeded.name, desc: "", descRevision: oldRevision },
      409,
    );
    detail = (await request(detailPath, employee, null, 200)).html;
    const changed = "Fixture edit " + randomBytes(4).toString("hex");
    const edit = {
      name: changed,
      type: seeded.type === "test" ? "devel" : "test",
      pri: Number(seeded.pri) === 2 ? "3" : "2",
      estStarted: "2026-11-26",
      deadline: "2026-11-30",
      estimate: "6.25",
    };
    for (const [action, form] of [
      ["edit", edit],
      ["edit", { name: changed, estStarted: "" }],
      ["assignto", { assignedTo: peer }],
    ]) {
      check(detail.includes(`action="${detailPath}/${action}"`), `${action} form missing`);
      const { headers } = await request(`${detailPath}/${action}`, employee, form, 303);
      check(headers.get("location") === back, `${action}: expected redirect to list`);
      const confirmed = await listHtml(back);
      check(confirmed.includes("禅道已确认操作。"), `${action}: no confirmation on return`);
      const saved = await native(`/tasks/${id}`);
      check(saved.name === changed, `${action}: persisted name mismatch`);
      check(saved.desc === description, "Unrelated task updates changed the rich description");
      check(saved.type === edit.type, `${action}: persisted type mismatch`);
      const start = String(saved.estStarted ?? "")
        .slice(0, 10)
        .replace("0000-00-00", "");
      check(String(saved.pri) === edit.pri, `${action}: persisted priority mismatch`);
      check(
        String(saved.deadline).slice(0, 10) === edit.deadline,
        `${action}: persisted deadline mismatch`,
      );
      check(
        Number(saved.estimate) === Number(edit.estimate),
        `${action}: persisted estimate mismatch`,
      );
      check(
        start === (form === edit ? edit.estStarted : ""),
        `${action}: persisted start date mismatch`,
      );
      check(
        saved.status === "doing" &&
          Number(saved.consumed) === 1 &&
          Number(saved.left) === 4 &&
          Number(saved.progress) === 20,
        `${action}: progress not persisted`,
      );
      if (action === "assignto") {
        const after = (await native(listPath)).task;
        check(
          assignee(saved.assignedTo) === peer &&
            !confirmed.includes(`href="${detailPath}"`) &&
            Number(after.total) === 0 &&
            after.tasks.length === 0,
          "Reassigned task still in employee list or wrong assignee",
        );
      } else {
        check(
          assignee(saved.assignedTo) === account && confirmed.includes(changed),
          "Edit lost assignment or renamed list entry",
        );
        detail = (await request(detailPath, employee, null, 200)).html;
        check(detail.includes(changed), "Detail lost edited title");
      }
    }
    console.log(
      "Read-back: edit and assignment preserved 20% progress (1h consumed, 4h left); reassigned to peer; employee list total=0",
    );
    // The same execution grants workflow permissions to this employee even after reassignment.
    const commands = [
      ["pause", { comment: "Fixture pause" }, "pause", peer, 1],
      ["restart", { consumed: "2", left: "3" }, "doing", peer, 2],
      [
        "finish",
        { realStarted: "2026-06-01T09:00", finishedDate: "2026-06-01T11:15", currentConsumed: "2" },
        "done",
        null,
        4,
      ],
      ["close", { comment: "Fixture close" }, "closed", null, 4],
      [
        "activate",
        { assignedTo: account, left: "2", comment: "Fixture activate" },
        "doing",
        account,
        4,
      ],
    ];
    for (const [command, fields, status, remainsAssigned, consumed] of commands) {
      const page = (await request(detailPath, employee, null, 200)).html;
      check(page.includes(`action="${detailPath}/${command}"`), `${command}: action unavailable`);
      await request(`${detailPath}/${command}`, employee, fields, 303);
      const saved = await native(`/tasks/${id}?timeFormat=raw`);
      check(
        saved.status === status && Number(saved.consumed) === consumed,
        `${command}: read-back mismatch`,
      );
      if (remainsAssigned)
        check(assignee(saved.assignedTo) === remainsAssigned, `${command}: lost assignee`);
      if (command === "finish")
        check(saved.finishedDate.startsWith("2026-06-01 11:15"), "Incorrect finish time");
    }
    const cancel = (await request(detailPath, employee, null, 200)).html;
    check(cancel.includes(`action="${detailPath}/cancel"`), "cancel: action unavailable");
    await request(`${detailPath}/cancel`, employee, { comment: "Fixture cancel" }, 303);
    const canceled = await native(`/tasks/${id}?timeFormat=raw`);
    check(
      canceled.status === "cancel" && assignee(canceled.canceledBy) === account,
      "cancel: native status or actor mismatch",
    );
    check(
      assignee(canceled.assignedTo) === assignee(canceled.openedBy),
      "cancel: native opener assignment mismatch",
    );
    const finalPage = (await request(detailPath, employee, null, 200)).html;
    check(
      finalPage.includes("Fixture cancel") && finalPage.includes("最近动态"),
      "cancel: native history not visible",
    );
    check(finalPage.includes(`action="${detailPath}/comment"`), "comment: action unavailable");
    const comment = "Fixture standalone comment " + randomBytes(4).toString("hex");
    await request(`${detailPath}/comment`, employee, { comment }, 303);
    const commented = await native(`/tasks/${id}?timeFormat=raw`);
    check(
      commented.status === "cancel" &&
        commented.actions.some(
          (item) => item.action === "commented" && item.comment.includes(comment),
        ),
      "comment: native history not persisted",
    );
    await request(
      detailPath + "/edit",
      employee,
      { name: changed, desc: "", descRevision: revision(finalPage) },
      303,
    );
    check((await native(`/tasks/${id}`)).desc === "", "Description clearing did not persist");
    console.log("PASS: complete live gateway flow");
  } finally {
    try {
      child?.kill();
      await closed;
    } finally {
      // 网关进程独占库可能在强制停止后留下 SQLite 回滚日志。
      const owner = join(fixtureRoot, "gateway-owner.sqlite");
      const modelDb = join(fixtureRoot, "model-video.sqlite");
      for (const f of [
        binding,
        db,
        db + "-shm",
        db + "-wal",
        owner,
        owner + "-journal",
        modelDb,
        modelDb + "-shm",
        modelDb + "-wal",
      ])
        await rm(f, { force: true });
      await rmdir(bindingDir);
      await rmdir(fixtureRoot);
    }
  }
}

if (process.argv.length === 3 && process.argv[2] === "--disposable") {
  // Never print upstream bodies, request headers, credentials or caught input parse details.
  await smoke().catch((error) => {
    console.error(
      "Smoke failed:",
      error instanceof SyntaxError ? "invalid JSON response" : error.message,
    );
    process.exitCode = 1;
  });
}
