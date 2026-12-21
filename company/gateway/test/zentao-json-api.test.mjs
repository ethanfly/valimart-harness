import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { employeeDirectory } from "../employees.mjs";
import { bankFor } from "../memory/memory.mjs";
import { startGateway } from "../server.mjs";
import { startZenTaoFixture } from "./zentao-fixture.mjs";

test(
  "task action JSON API preserves employee auth and native action validation",
  {
    timeout: 30000,
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "huilima-zt-json-"));
    const tenantId = "sample";
    const staff = {
      tenantId,
      employeeId: "mei",
      roleId: "ops",
      displayName: "小梅",
      password: "fixture-password-123",
    };
    let gateway, zt;
    t.after(async () => {
      await gateway?.close();
      await zt?.close();
      directory.close();
      await rm(home, { recursive: true, force: true, maxRetries: 3 });
    });
    const directory = employeeDirectory(join(home, "employees.sqlite"), tenantId);
    await directory.provision(staff);
    directory.setTaskChannel("zentao");
    zt = await startZenTaoFixture(home, staff);
    gateway = await startGateway({
      home,
      tenantId,
      port: 0,
      krouterOrigin: "http://127.0.0.1:1",
      settingsAdmin: staff.employeeId,
      zentaoBase: zt.base,
      zentaoWebRequestType: "PATH_INFO",
    });
    let cookie = "";
    const request = (path, body, headers = {}) =>
      fetch(`${gateway.origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          cookie,
          origin: gateway.origin,
          accept: "application/json",
          ...(body !== undefined && { "content-type": "application/json; charset=utf-8" }),
          ...headers,
        },
        body:
          body === undefined
            ? undefined
            : typeof body === "string" || body instanceof URLSearchParams
              ? body
              : JSON.stringify(body),
        redirect: "manual",
      });
    assert.equal((await request("/desk/tasks/71/finish", {})).status, 401);
    assert.equal((await request("/desk/tasks/71/finish", {}, { cookie: "" })).status, 401);
    assert.equal(
      (await request("/desk/tasks/71/finish", {}, { origin: "https://other.invalid" })).status,
      403,
    );
    const login = await request(
      "/desk/login",
      new URLSearchParams({
        account: staff.employeeId,
        password: staff.password,
      }),
      { "content-type": "application/x-www-form-urlencoded" },
    );
    assert.equal(login.status, 303);
    cookie = login.headers.get("set-cookie").split(";", 1)[0];

    assert.equal((await request("/desk/tasks/71/finish", "{")).status, 400);
    assert.equal((await request("/desk/tasks/71/finish", [])).status, 400);
    assert.equal((await request("/desk/tasks/71/finish", { name: { nested: true } })).status, 400);
    assert.equal((await request("/desk/tasks/71/unknown", {})).status, 404);
    assert.equal(
      (
        await request(
          "/desk/tasks/71/finish",
          Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`field${index}`, "x"])),
        )
      ).status,
      400,
    );
    assert.equal(
      (await request("/desk/tasks/71/edit", { name: "非法状态", status: "done" })).status,
      400,
    );
    assert.equal((await request("/desk/tasks/71/edit", { name: "错误类型", pri: 9 })).status, 400);
    assert.equal(
      (
        await request(
          "/desk/tasks/71/edit",
          { name: "错误格式" },
          {
            "content-type": "text/plain",
          },
        )
      ).status,
      415,
    );

    const before = await request("/desk/tasks/71");
    assert.equal(before.status, 200);
    assert.equal((await before.json()).title, "核对交付清单");

    const edited = await request("/desk/tasks/71/edit", {
      name: "核对交付清单（JSON）",
      type: "devel",
      pri: 4,
      estimate: 5.5,
      estStarted: "2026-11-01",
      deadline: "2026-12-31",
    });
    assert.equal(edited.status, 200);
    assert.deepEqual(await edited.json(), { kind: "saved" });
    const afterEdit = await request("/desk/tasks/71");
    const editedDetail = await afterEdit.json();
    assert.equal(editedDetail.title, "核对交付清单（JSON）");
    assert.equal(editedDetail.facts.find(({ label }) => label === "优先级").value, "4");

    const assigned = await request("/desk/tasks/71/assignto", {
      assignedTo: "review.qa",
      left: 5.5,
      comment: "JSON API 指派",
    });
    assert.equal(assigned.status, 200);
    assert.deepEqual(await assigned.json(), { kind: "saved" });

    const fields = {
      realStarted: "2026-11-30T09:00",
      finishedDate: "2026-11-30T11:00",
      currentConsumed: 2,
      comment: "JSON API 完成",
    };
    const finish = (extra) => request("/desk/tasks/72/finish", { ...fields, ...extra });
    assert.equal((await finish()).status, 409);
    for (const [employeeId, roleId, account] of [
      ["review", "测试", "review.qa"],
      ["other", "开发", "blocked.qa"],
      ["external", "测试", "outside"],
    ]) {
      const person = { ...staff, employeeId, roleId, displayName: employeeId };
      await directory.provision(person);
      await writeFile(join(home, "zentao", bankFor(person, "personal") + ".json"),
        JSON.stringify({ account, endpoint: zt.base, token: "fixture-only" }));
    }
    const detail = await (await request("/desk/tasks/72")).json();
    const selector = detail.forms.find((form) => form.id === "finish").fields.find((field) => field.name === "assignedTo");
    assert.deepEqual(selector.options.map((entry) => entry.value), ["review.qa"]);
    assert.equal(selector.value, "review.qa");
    assert.equal((await finish({ assignedTo: "blocked.qa" })).status, 409);
    const finished = await finish();
    assert.equal(finished.status, 200);
    assert.deepEqual(await finished.json(), { kind: "saved", status: "done", assignedTo: "review.qa" });
    assert.equal((await finish()).status, 403);
    const afterFinish = await request("/desk/tasks/72");
    assert.equal(afterFinish.status, 200);
    assert.equal(
      (await afterFinish.json()).facts.find(({ label }) => label === "状态").value,
      "已完成",
    );
  },
);
