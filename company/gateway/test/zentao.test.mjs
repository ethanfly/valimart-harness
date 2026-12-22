import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { employeeDirectory } from "../employees.mjs";
import { bankFor } from "../memory/memory.mjs";
import { startGateway } from "../server.mjs";
import { finishPayload } from "../zentao.mjs";

test("finish accepts server wall time to seconds and checks the complete calendar", () => {
  const data = (start, end) => finishPayload(new URLSearchParams({ realStarted: start, finishedDate: end, currentConsumed: "1" }));
  const parsed = data("2028-02-29 12:23:12", "2028-02-29T12:23:13");
  assert.equal(parsed.realStarted, "2028-02-29 12:23:12");
  assert.equal(parsed.finishedDate, "2028-02-29 12:23:13");
  assert.doesNotThrow(() => data("2026-01-01T12:23:00", "2026-01-01T12:23"));
  assert.equal(data("2026-01-01T12:23", "2026-01-01T12:23:12.000").finishedDate, "2026-01-01 12:23:12");
  for (const end of ["2026-01-01 12:23:11", "2026-02-29 12:23:12", "2026-01-01 24:00:00", "2026-01-01 12:23:60", "2026-01-01 12:23:12Z"]) {
    assert.throws(() => data("2026-01-01T12:23:12", end));
  }
});

test(
  "authenticated employee workflows use their own verified token, native actions and persistent channel",
  { timeout: 25000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-zt-contract-"));
    let gateway, zt;
    t.after(async () => {
      await gateway?.close();
      if (zt?.listening)
        await new Promise((ok) => {
          zt.close(ok);
          zt.closeAllConnections();
        });
      await rm(home, { recursive: true, force: true });
    });
    const tenantId = "sample",
      employeeId = "mei",
      password = "fixture-password-123",
      token = "test-only-employee-token";
    const zenCredential = "fixture-zen-secret";
    const invalidZenCredential = "fixture-zen-invalid";
    const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    for (const who of [employeeId, "li"])
      await directory.provision({ employeeId: who, roleId: "ops", displayName: who, password });
    await directory.provision({ employeeId: "qa", roleId: "测试", displayName: "复核", password });
    directory.close();
    await mkdir(join(home, "zentao"));
    const binding = join(home, "zentao", `${bankFor({ tenantId, employeeId }, "personal")}.json`);
    await writeFile(binding, JSON.stringify({ account: "mei.zt", token }));
    const task = {
      id: 8,
      execution: 31,
      name: "<测试>",
      status: "wait",
      type: "devel",
      desc: '<p>产品 &amp; 测试</p><img src="https://example.invalid/pixel">',
      actions: [
        {
          id: 4,
          action: "started",
          actor: "小梅",
          date: "2026-11-24 08:00:00",
          comment: "<p>已开工</p>",
        },
        { id: 2, action: "opened", actor: "创建人", date: "2026-11-24 07:00:00" },
      ],
      pri: 3,
      estStarted: "2026-11-01",
      deadline: "2026-11-30",
      estimate: "4.00",
      left: "4.00",
      consumed: "0.00",
      deleted: false,
      assignedTo: { account: "mei.zt", realname: "小梅" },
      openedBy: { account: "creator" },
      operateMenu: ["assignTo", "start"],
      team: [],
    };
    let identity = "mei.zt",
      rejectAction = false,
      wrongReply = false,
      staleReply = false,
      workRight = true,
      deleteRight = false,
      cancelRight = false,
      cancelReceipt = null,
      commentRight = false;
    const calls = [];
    zt = createServer(async (req, res) => {
      const url = new URL(req.url, "http://localhost");
      const version = /^\/zentao\/api\.php\/(v[12])\//.exec(url.pathname)?.[1];
      if (!version || (req.headers.token !== token && !url.pathname.endsWith("/tokens"))) {
        res.writeHead(401).end();
        return;
      }
      const path = url.pathname.slice("/zentao/api.php/v1".length),
        chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const data = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      calls.push({ method: req.method, path, data });
      const send = (code, json) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      };
      if (path === "/tokens" && req.method === "POST") {
        calls.pop();
        return data.account === "mei.zt" && data.password === zenCredential
          ? send(201, { token })
          : send(401, {});
      }
      if (version === "v2") {
        if (path === "/actions/comment" && req.method === "POST") {
          if (!commentRight || url.search !== "?objectType=task&objectID=8") return send(403, {});
          if (!staleReply) task.actions.push({ id: 9, action: "commented", comment: data.comment });
          return send(200, { status: "success", data: 9 });
        }
        if (path !== "/tasks/8/cancel" || req.method !== "PUT") return send(404, {});
        if (rejectAction) return send(403, { error: "hidden native response" });
        if (cancelReceipt) return send(200, cancelReceipt);
        if (!staleReply) {
          task.status = "cancel";
          task.assignedTo = task.openedBy;
          task.canceledBy = identity;
        }
        return send(200, { status: "success" });
      }
      if (path === "/user") {
        const profile = { account: identity };
        if (url.search === "?fields=task&type=assignedTo&limit=20&page=1")
          return send(200, { profile, task: { total: 1, tasks: [task] } });
        if (url.search === "?fields=rights")
          return send(200, {
            profile,
            rights: {
              rights: {
                my: { work: workRight },
                task: { edit: 1, delete: deleteRight, cancel: cancelRight },
                action: { comment: commentRight },
              },
            },
          });
      }
      if (path === "/executions/31") return send(200, { id: 31, members: { reviewer: "复核", li: "开发" } });
      if (path === "/tasks/12") return send(403, { error: "hidden private title" });
      if (path === "/tasks/8" && req.method === "GET") return send(200, task);
      if (rejectAction) return send(403, { error: "hidden internal detail" });
      if (path === "/tasks/8" && req.method === "DELETE") {
        if (!staleReply) task.deleted = true;
        return send(200, { message: "success" });
      }
      if (path === "/tasks/8/estimate" && req.method === "POST") {
        if (!staleReply) {
          task.consumed = (Number(task.consumed) + data.consumed[0]).toFixed(2);
          // Simulate a backdated entry, which does not replace the current remaining hours.
        }
        return send(200, wrongReply ? { ...task, id: 9 } : task);
      }
      if (path === "/tasks/8" && req.method === "PUT") {
        if (!staleReply) Object.assign(task, data);
      } else if (path === "/tasks/8/assignto" && req.method === "POST")
        task.assignedTo = data.assignedTo;
      else if (["/tasks/8/start", "/tasks/8/restart"].includes(path) && req.method === "POST") {
        task.status = "doing";
        if (task.mode && !staleReply)
          Object.assign(task.team[1], {
            status: "doing",
            consumed: data.consumed,
            left: data.left,
          });
        if (task.mode)
          return send(200, {
            ...task,
            team: Object.fromEntries(task.team.map((row, i) => [i + 15, row])),
          });
      } else if (path === "/tasks/8/pause" && req.method === "POST") task.status = "pause";
      else if (path === "/tasks/8/finish" && req.method === "POST") {
        if (!task.mode) Object.assign(task, { status: "done", assignedTo: data.assignedTo, finishedBy: identity });
        else if (!staleReply) {
          const member = task.team.find((row) => row.account === identity);
          member.status = "done";
          member.left = 0;
          task.consumed = (Number(task.consumed) + data.currentConsumed).toFixed(2);
          if (task.team.every((row) => row.status === "done")) {
            task.status = "done";
            task.finishedBy = identity;
            task.assignedTo = data.assignedTo;
          } else if (data.assignedTo) task.assignedTo = data.assignedTo;
        }
      } else if (path === "/tasks/8/close" && req.method === "POST") {
        task.status = "closed";
        task.closedBy = identity;
      } else return send(404, {});
      return send(200, wrongReply ? { ...task, id: 9 } : task);
    });
    zt.listen(0, "127.0.0.1");
    await once(zt, "listening");
    const options = {
      home,
      tenantId,
      port: 0,
      krouterOrigin: "http://127.0.0.1:1",
      settingsAdmin: employeeId,
      zentaoBase: `http://127.0.0.1:${zt.address().port}/zentao/api.php/v1`,
    };
    await writeFile(join(home, "zentao", bankFor({ tenantId, employeeId: "qa" }, "personal") + ".json"),
      JSON.stringify({ account: "reviewer", token: "fixture-only", endpoint: options.zentaoBase }));
    gateway = await startGateway(options);
    let cookie = "";
    const req = (p, data, extra = {}) =>
      fetch(gateway.origin + p, {
        method: data ? "POST" : "GET",
        headers: { cookie, origin: gateway.origin, ...extra },
        body: data ? new URLSearchParams(data) : undefined,
        redirect: "manual",
      });
    const login = async (account) => {
      const r = await req("/desk/login", { account, password });
      assert.equal(r.status, 303);
      cookie = r.headers.get("set-cookie").split(";")[0];
    };
    assert.equal((await req("/desk/tasks")).status, 401);
    assert.equal((await req("/desk/tasks/binding")).status, 401);
    assert.equal((await req("/desk/tasks/8/native")).status, 401);
    assert.equal((await req("/desk/tasks/native")).status, 401);
    await login("li");
    assert.equal((await req("/desk/settings", { channel: "zentao" })).status, 403);
    await login("mei");
    // 渠道未启用时列表给带返回公司盘链接的引导页（spec：渠道未启用时的任务页），
    // 详情、操作与原页入口仍按权限失败关闭。
    const disabledTasks = await req("/desk/tasks");
    assert.equal(disabledTasks.status, 200);
    const disabledHtml = await disabledTasks.text();
    assert.match(disabledHtml, /返回公司盘/);
    assert.match(disabledHtml, /未启用|尚未接入/);
    assert.equal((await req("/desk/tasks/native")).status, 503);
    assert.equal(
      (await req("/desk/settings", { channel: "zentao" }, { origin: "https://other.invalid" }))
        .status,
      403,
    );
    assert.equal((await req("/desk/settings", { channel: "zentao" })).status, 303);
    const savedBinding = await readFile(binding, "utf8");
    await rm(binding);
    assert.match(await (await req("/desk/tasks")).text(), /href="\/desk\/tasks\/binding"/);
    const taskJson = { accept: "application/json" };
    const needsBinding = await req("/desk/tasks", undefined, taskJson);
    assert.equal(needsBinding.status, 403);
    assert.equal((await needsBinding.json()).kind, "binding");
    const bindingPath = "/desk/tasks/binding";
    assert.match(await (await req(bindingPath)).text(), /绑定并查看任务/);
    const credentials = { account: "mei.zt", password: zenCredential };
    assert.equal((await req(bindingPath, credentials, { origin: "https://other.invalid" })).status, 403);
    const rejectedBinding = await req(bindingPath, { ...credentials, password: invalidZenCredential });
    assert.equal(rejectedBinding.status, 401);
    assert.equal((await rejectedBinding.text()).includes(invalidZenCredential), false);
    await assert.rejects(readFile(binding), { code: "ENOENT" });
    const acceptedBinding = await req(bindingPath, credentials);
    assert.equal(acceptedBinding.status, 303);
    assert.equal(acceptedBinding.headers.get("location"), "/desk/tasks");
    const stored = JSON.parse(await readFile(binding, "utf8"));
    assert.deepEqual(stored, { ...JSON.parse(savedBinding), endpoint: options.zentaoBase });
    await gateway.close();
    gateway = await startGateway(options);
    const list = await req("/desk/tasks");
    assert.equal(list.status, 200);
    assert.match(await list.text(), /&lt;测试&gt;/);
    const projectedList = await (await req("/desk/tasks", undefined, taskJson)).json();
    assert.equal(projectedList.kind, "list");
    assert.equal(projectedList.tasks.find(({ id }) => id === 8).title, task.name);
    const nativeList = await req("/desk/tasks/native");
    assert.equal(nativeList.status, 200);
    assert.deepEqual(await nativeList.json(), {
      url: `http://127.0.0.1:${zt.address().port}/zentao/my-work-task.html`,
    });
    assert.equal((await req("/desk/tasks/native?target=elsewhere")).status, 400);
    workRight = false;
    assert.equal((await req("/desk/tasks/native")).status, 403);
    workRight = true;
    const details = await (await req("/desk/tasks/8")).text();
    assert.match(details, /\/desk\/tasks\/8\/assignto/);
    assert.match(details, /产品 &amp; 测试/);
    assert.match(details, /已开工/);
    assert.match(details, /\/desk\/tasks\/8\/native/);
    assert.doesNotMatch(details, /\/task-view-8\.html/);
    const native = await req("/desk/tasks/8/native");
    assert.equal(native.status, 200);
    assert.deepEqual(await native.json(), {
      url: `http://127.0.0.1:${zt.address().port}/zentao/task-view-8.html`,
    });
    assert.equal((await req("/desk/tasks/12/native")).status, 403);
    await gateway.close();
    await assert.rejects(async () => {
      const invalid = await startGateway({ ...options, zentaoWebRequestType: "unknown" });
      await invalid.close();
    }, /Invalid ZenTao web request type/);
    gateway = await startGateway({ ...options, zentaoWebRequestType: "GET" });
    const entry = `http://127.0.0.1:${zt.address().port}/zentao/index.php`;
    assert.deepEqual(await (await req("/desk/tasks/native")).json(), {
      url: entry + "?m=my&f=work&mode=task",
    });
    assert.deepEqual(await (await req("/desk/tasks/8/native")).json(), {
      url: entry + "?m=task&f=view&taskID=8",
    });
    assert.equal((await req("/desk/tasks/12/native")).status, 403);
    assert.equal((await req("/desk/tasks/8/native?taskID=12")).status, 400);
    workRight = false;
    assert.equal((await req("/desk/tasks/native")).status, 403);
    workRight = true;
    const renderedDescription =
      details.match(/<section><h2>任务描述<\/h2>([\s\S]*?)<\/section>/)?.[1] ?? "";
    assert.match(details, /name="desc"/);
    const revision = (html) => /name="descRevision" value="([a-f0-9]{64})"/.exec(html)?.[1];
    const originalRevision = revision(details);
    assert.ok(originalRevision);
    const projected = await (await req("/desk/tasks/8", undefined, taskJson)).json();
    assert.equal(projected.kind, "detail");
    assert.equal(projected.forms.find(({ id }) => id === "edit").fields.find(({ name }) => name === "descRevision").value, originalRevision);
    assert.doesNotMatch(JSON.stringify(projected), /test-only-employee-token/);
    assert.doesNotMatch(renderedDescription, /example\.invalid\/pixel/);
    assert.doesNotMatch(details, /name="token"|test-only-employee-token/);
    assert.equal((await req("/desk/tasks?page=0")).status, 400);
    let r = await req("/desk/tasks/12");
    assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /hidden/);
    identity = "another";
    let n = calls.length;
    assert.equal((await req("/desk/tasks/8/assignto", { assignedTo: "li" })).status, 403);
    assert.deepEqual(
      calls.slice(n).map((x) => x.path),
      ["/user"],
    );
    identity = "mei.zt";
    const writes = () => calls.filter((x) => x.method !== "GET");
    assert.equal(
      (await req("/desk/tasks/8/assignto", { assignedTo: "li", status: "done" })).status,
      400,
    );
    assert.equal((await req("/desk/tasks/8/close", { comment: "验收" })).status, 403);
    assert.equal(writes().length, 0);
    for (const fields of [
      { status: "done" },
      { pri: "5" },
      { type: "custom" },
      { estStarted: "2026-02-29" },
      { estStarted: "2026-12-01" },
      { estimate: "-1" },
    ]) {
      assert.equal((await req("/desk/tasks/8/edit", { name: task.name, ...fields })).status, 400);
    }
    task.isParent = true;
    assert.equal((await req("/desk/tasks/8/edit", { name: task.name, estimate: "5" })).status, 400);
    task.isParent = false;
    const initialDescription = task.desc;
    assert.equal(
      (await req("/desk/tasks/8/edit", { name: task.name, desc: "missing revision" })).status,
      400,
    );
    assert.equal(
      (
        await req("/desk/tasks/8/edit", {
          name: task.name,
          descRevision: originalRevision,
          desc: "字".repeat(3001),
        })
      ).status,
      400,
    );
    task.desc = "concurrent edit";
    assert.equal(
      (
        await req("/desk/tasks/8/edit", {
          name: task.name,
          descRevision: originalRevision,
          desc: "stale edit",
        })
      ).status,
      409,
    );
    task.desc = initialDescription;
    assert.equal(writes().length, 0);
    assert.equal(
      (
        await req("/desk/tasks/8/edit", {
          name: task.name,
          descRevision: originalRevision,
          desc: initialDescription,
        })
      ).status,
      303,
    );
    assert.equal(Object.hasOwn(writes().at(-1).data, "desc"), false);
    assert.equal(task.desc, initialDescription);
    staleReply = true;
    assert.equal(
      (
        await req("/desk/tasks/8/edit", {
          name: task.name,
          descRevision: originalRevision,
          desc: "not saved",
        })
      ).status,
      502,
    );
    assert.equal((await req("/desk/tasks/8/edit", { name: task.name, pri: "2" })).status, 502);
    staleReply = false;
    rejectAction = true;
    r = await req("/desk/tasks/8/assignto", { assignedTo: "li" });
    assert.equal(r.status, 403);
    assert.doesNotMatch(await r.text(), /hidden/);
    rejectAction = false;
    wrongReply = true;
    n = writes().length;
    r = await req("/desk/tasks/8/assignto", { assignedTo: "li" });
    assert.equal(r.status, 502);
    assert.equal(writes().length, n + 1);
    wrongReply = false;
    task.operateMenu = ["assignTo", "start", "pause", "restart", "finish", "close"];
    for (const [action, fields] of [
      [
        "edit",
        {
          name: "更新标题",
          type: "test",
          pri: "2",
          estStarted: "",
          deadline: "2026-11-29",
          estimate: "4.25",
          desc: "<p>保留 <strong>富文本</strong> 描述</p>",
          descRevision: originalRevision,
        },
      ],
      ["assignto", { assignedTo: "li" }],
      ["start", { consumed: "0", left: "3" }],
      ["pause", { comment: "等待" }],
      ["restart", { consumed: "1", left: "2" }],
      [
        "finish",
        { realStarted: "2026-11-01T09:30:37", finishedDate: "2026-11-01 11:30:12", currentConsumed: "2" },
      ],
      ["close", { comment: "验收" }],
    ]) {
      r = await req("/desk/tasks/8/" + action, fields);
      assert.equal(r.status, 303, `${action}: ${await r.text()}`);
      assert.equal(r.headers.get("location"), "/desk/tasks?updated=1");
      const last = writes().at(-1);
      assert.equal(last.method, action === "edit" ? "PUT" : "POST");
      if (action === "assignto") assert.equal(last.data.left, 4);
      if (action === "start" || action === "restart") assert.equal(last.data.assignedTo, "li");
      if (action === "edit") {
        assert.equal(last.data.desc, "<p>保留 <strong>富文本</strong> 描述</p>");
      }
      if (action === "finish") {
        assert.equal(last.data.realStarted, "2026-11-01 09:30:37");
        assert.equal(last.data.finishedDate, "2026-11-01 11:30:12");
        assert.equal(last.data.assignedTo, "reviewer");
      }
    }
    const savedPage = await (await req("/desk/tasks/8")).text();
    assert.equal(
      (
        await req("/desk/tasks/8/edit", {
          name: task.name,
          descRevision: revision(savedPage),
          desc: "",
        })
      ).status,
      303,
    );
    assert.equal(task.desc, "");
    assert.equal(writes().at(-1).data.desc, "");
    assert.equal(Object.hasOwn(writes().at(-1).data, "descRevision"), false);
    task.operateMenu = ["start", "restart", "finish"];
    for (const mode of ["multi", "linear"]) {
      task.mode = mode;
      task.status = "wait";
      task.assignedTo = mode === "linear" ? { account: "li" } : null;
      task.team = [
        { account: "li", status: "wait" },
        { account: "mei.zt", status: "wait" },
      ];
      const teamHours = { consumed: "1.25", left: "3.75" };
      if (mode === "linear") {
        const before = writes().length;
        assert.equal((await req("/desk/tasks/8/start", teamHours)).status, 403);
        assert.equal(writes().length, before);
        task.assignedTo = { account: "mei.zt" };
      }
      assert.equal((await req("/desk/tasks/8/start", { ...teamHours, left: "0" })).status, 400);
      assert.equal((await req("/desk/tasks/8/start", teamHours)).status, 303);
      assert.deepEqual(writes().at(-1).data, { consumed: 1.25, left: 3.75 });
      assert.equal(task.team[0].status, "wait");
      task.status = "pause";
      staleReply = true;
      assert.equal(
        (await req("/desk/tasks/8/restart", { consumed: "1.50", left: "3.00" })).status,
        502,
      );
      staleReply = false;
      task.status = "pause";
      assert.equal((await req("/desk/tasks/8/restart", teamHours)).status, 303);
      assert.deepEqual(writes().at(-1).data, { consumed: 1.25, left: 3.75 });
      const finish = {
        realStarted: "2026-11-01T09:30",
        finishedDate: "2026-11-01T11:30",
        currentConsumed: "0.75",
      };
      if (mode === "linear") {
        task.team.reverse();
        task.assignedTo = { account: "li" };
        const before = writes().length;
        assert.equal((await req("/desk/tasks/8/finish", finish)).status, 403);
        assert.equal(writes().length, before);
        task.assignedTo = { account: "mei.zt" };
      }
      if (mode === "multi") task.team[0].status = "done";
      staleReply = true;
      assert.equal((await req("/desk/tasks/8/finish", finish)).status, 502);
      staleReply = false;
      assert.equal((await req("/desk/tasks/8/finish", finish)).status, 303);
      assert.equal(writes().at(-1).data.assignedTo, mode === "linear" ? "li" : "reviewer");
      assert.equal(task.status, mode === "linear" ? "doing" : "done");
    }
    task.mode = "";
    task.team = [];
    task.assignedTo = { account: "li" };
    task.operateMenu = ["cancel", "delete", "estimate"];
    const estimate = { date: "2026-11-01", consumed: "0.75", left: "1.50", work: "检查" };
    n = writes().length;
    assert.deepEqual(
      writes().find((call) => call.data?.name === "更新标题"),
      {
        method: "PUT",
        path: "/tasks/8",
        data: {
          name: "更新标题",
          type: "test",
          pri: 2,
          estStarted: "",
          deadline: "2026-11-29",
          estimate: 4.25,
          desc: "<p>保留 <strong>富文本</strong> 描述</p>",
        },
      },
    );
    task.status = "doing";
    task.operateMenu.push("cancel");
    assert.equal((await req("/desk/tasks/8/comment", { comment: "检查结果" })).status, 403);
    commentRight = true;
    assert.equal((await req("/desk/tasks/8/comment", {})).status, 400);
    staleReply = true;
    assert.equal((await req("/desk/tasks/8/comment", { comment: "检查结果" })).status, 502);
    staleReply = false;
    task.team = [{ account: "li" }];
    assert.equal((await req("/desk/tasks/8/comment", { comment: "检查结果" })).status, 303);
    assert.match(await (await req("/desk/tasks/8")).text(), /检查结果/);
    task.team = [];
    // Team pause uses the authorized native action; fields for solo hours remain inadmissible.
    task.mode = "multi";
    task.operateMenu.push("pause");
    task.team = [
      { account: "li", consumed: 1, left: 2 },
      { account: "wang", consumed: 2, left: 3 },
    ];
    const teamBeforePause = structuredClone(task.team);
    const teamAssignee = task.assignedTo;
    assert.match(await (await req("/desk/tasks/8")).text(), /\/desk\/tasks\/8\/pause/);
    assert.equal((await req("/desk/tasks/8/pause", { left: "0" })).status, 400);
    assert.equal((await req("/desk/tasks/8/pause", { comment: "团队等待" })).status, 303);
    assert.deepEqual(writes().at(-1), {
      method: "POST",
      path: "/tasks/8/pause",
      data: { comment: "团队等待" },
    });
    assert.equal(task.status, "pause");
    assert.equal(task.assignedTo, teamAssignee);
    assert.deepEqual(task.team, teamBeforePause);
    assert.equal((await req("/desk/tasks/8/pause", { comment: "重复提交" })).status, 403);
    task.status = "doing";
    task.isParent = true;
    assert.equal((await req("/desk/tasks/8/pause", { comment: "父任务" })).status, 403);
    task.isParent = false;
    task.mode = "";
    task.team = [];
    const beforeCancel = writes().length;
    assert.equal((await req("/desk/tasks/8/cancel", {})).status, 403);
    cancelRight = true;
    task.isParent = true;
    assert.equal((await req("/desk/tasks/8/cancel", {})).status, 403);
    task.isParent = false;
    assert.equal(writes().length, beforeCancel);
    staleReply = true;
    assert.equal((await req("/desk/tasks/8/cancel", {})).status, 502);
    staleReply = false;
    rejectAction = true;
    assert.equal((await req("/desk/tasks/8/cancel", {})).status, 403);
    rejectAction = false;
    for (const [receipt, status] of [
      [{ status: "fail", message: "native-only-error-data" }, 409],
      [{ message: "native-only-error-data" }, 502],
    ]) {
      cancelReceipt = receipt;
      const writeCount = writes().length;
      const result = await req("/desk/tasks/8/cancel", { comment: "验证回执失败" });
      assert.equal(result.status, status);
      const response = await result.text();
      assert.match(response, /刷新/);
      assert.doesNotMatch(response, /native-only-error-data/);
      assert.equal(writes().length, writeCount + 1);
      assert.equal(task.status, "doing");
    }
    cancelReceipt = null;
    task.mode = "linear";
    task.team = [{ account: "li" }, { account: "mei.zt" }];
    task.operateMenu.push("close");
    assert.equal((await req("/desk/tasks/8/close", { comment: "不能提前关闭" })).status, 403);
    assert.equal((await req("/desk/tasks/8/cancel", { comment: "团队取消" })).status, 303);
    assert.equal(task.status, "cancel");
    assert.equal(task.assignedTo.account, "creator");
    assert.equal((await req("/desk/tasks/8/close", { comment: "归档团队任务" })).status, 303);
    assert.deepEqual(writes().at(-1), {
      method: "POST",
      path: "/tasks/8/close",
      data: { comment: "归档团队任务" },
    });
    assert.equal(task.status, "closed");
    task.status = "doing";
    task.mode = "";
    task.team = [];
    assert.equal((await req("/desk/tasks/8/cancel", { comment: "停止" })).status, 303);
    assert.deepEqual(calls.slice(-2), [
      { method: "PUT", path: "/tasks/8/cancel", data: { comment: "停止" } },
      { method: "GET", path: "/tasks/8", data: null },
    ]);
    assert.equal((await req("/desk/tasks/8/cancel", {})).status, 403);
    n = writes().length;
    assert.equal((await req("/desk/tasks/8/delete", { confirm: "1" })).status, 403);
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 403);
    assert.equal(writes().length, n);

    task.operateMenu = ["cancel", "recordWorkhour"];
    deleteRight = true;
    assert.equal((await req("/desk/tasks/8/delete", {})).status, 400);
    assert.equal(
      (await req("/desk/tasks/8/estimate", { ...estimate, date: "2026-02-29" })).status,
      400,
    );
    assert.equal((await req("/desk/tasks/8/estimate", { ...estimate, consumed: "0" })).status, 400);
    task.isParent = "1";
    assert.equal((await req("/desk/tasks/8/delete", { confirm: "1" })).status, 403);
    task.isParent = "0";
    task.team = [{ account: "li" }];
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 403);
    assert.equal((await req("/desk/tasks/8/delete", { confirm: "1" })).status, 403);
    task.team = [];
    task.mode = "linear";
    task.team = [{ account: "mei.zt", consumed: 0, left: 2 }];
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 403);
    task.mode = "multi";
    assert.match(await (await req("/desk/tasks/8")).text(), /个人剩余工时/);
    assert.equal((await req("/desk/tasks/8/estimate", { ...estimate, account: "li" })).status, 400);
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 303);
    assert.deepEqual(writes().at(-1), {
      method: "POST",
      path: "/tasks/8/estimate",
      data: { date: ["2026-11-01"], consumed: [0.75], left: [1.5], work: ["检查"] },
    });
    task.mode = "";
    task.team = [];
    n = writes().length;

    assert.equal(writes().length, n);

    staleReply = true;
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 502);
    assert.equal((await req("/desk/tasks/8/delete", { confirm: "1" })).status, 502);
    assert.equal(writes().length, n + 2);
    staleReply = false;
    assert.equal((await req("/desk/tasks/8/estimate", estimate)).status, 303);
    assert.deepEqual(writes().at(-1), {
      method: "POST",
      path: "/tasks/8/estimate",
      data: { date: ["2026-11-01"], consumed: [0.75], left: [1.5], work: ["检查"] },
    });
    assert.equal((await req("/desk/tasks/8/delete", { confirm: "1" })).status, 303);
    assert.deepEqual(calls.slice(-2), [
      { method: "DELETE", path: "/tasks/8", data: null },
      { method: "GET", path: "/tasks/8", data: null },
    ]);
    assert.equal((await req("/desk/tasks/8")).status, 404);
    assert.equal((await req("/desk/settings", { channel: "off" })).status, 303);
    n = calls.length;
    assert.equal((await req("/desk/tasks/8/close", { comment: "验收" })).status, 503);
    assert.equal(calls.length, n);
  },
);
