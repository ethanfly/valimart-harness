import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { memoryPage } from "../portal.mjs";
import { taskPage, tasksPage } from "../task-pages.mjs";

const documentOf = (html) => new JSDOM(html).window.document;
const task = {
  id: 12,
  name: '核对 <工时> & "期限"',
  status: "doing",
  assignedTo: "worker.1",
  assigneeName: "员工甲",
  type: "devel",
  pri: 2,
  estStarted: "2026-11-24",
  deadline: "2026-11-30",
  estimate: 3.5,
  executionName: "门店交付",
  realStarted: "2026-11-24 08:00:32",
  serverTime: "2026-11-24 12:23:12",
  consumed: 1.5,
  left: 0,
  description: `
<p>Test &amp; review</p></textarea><img src="https://example.invalid/image">`,
  descriptionRevision: "a".repeat(64),
  actions: [],
};

test("employee navigation always offers tasks; settings requires the explicit grant", () => {
  const staff = { displayName: "员工甲", roleId: "employee", writableScopes: [] };
  for (const grant of [undefined, false, "false", true]) {
    const doc = documentOf(memoryPage(staff, "personal", { canManageTasks: grant }));
    assert.equal(doc.querySelector('nav a[href="/desk/tasks"]').textContent, "我的任务");
    assert.equal(doc.querySelector('nav a[href="/desk/settings"]'), null);
    const admin = doc.querySelector(
      'nav a[href="/admin/"][target="_blank"][rel="noopener noreferrer"]',
    );
    assert.equal(admin?.textContent, grant === true ? "管理台" : undefined);
  }
});

test("list escapes titles, retains page size and renders only available page links", () => {
  for (const [page, expected] of [
    [1, [2]],
    [2, [1, 3]],
    [3, [2]],
  ]) {
    const doc = documentOf(tasksPage({ tasks: [task], page, limit: 3, total: 7 }));
    assert.ok(doc.querySelector('a[href="/desk/tasks/12"]').textContent.includes(task.name));
    assert.deepEqual(
      [...doc.querySelectorAll('a[href*="?page="]')].map((a) => {
        const params = new URL(a.getAttribute("href"), "https://desk.example").searchParams;
        assert.equal(params.get("limit"), "3");
        return Number(params.get("page"));
      }),
      expected,
    );
    assert.equal(doc.querySelector('form, [role="status"]'), null);
  }
});

test("confirmed update on an empty list does not claim continued assignment", () => {
  const doc = documentOf(tasksPage({ tasks: [], page: 1, limit: 10, total: 0 }, { updated: true }));
  assert.match(doc.querySelector('[role="status"]').textContent, /^禅道已确认操作[。]?$/);
  assert.match(doc.querySelector("main").textContent, /没有任务/);
  assert.equal(doc.querySelector('a[href*="?page="]'), null);
});

const contracts = {
  edit: ["name", "type", "pri", "desc?", "descRevision?", "estStarted?", "deadline?", "estimate?"],
  assignto: ["assignedTo", "left?", "comment?"],
  start: ["consumed", "left", "comment?"],
  pause: ["comment"],
  cancel: ["comment?"],
  comment: ["comment"],
  restart: ["consumed", "left", "comment?"],
  finish: ["realStarted", "finishedDate", "currentConsumed", "comment?"],
  close: ["comment"],
  activate: ["assignedTo", "left", "comment?"],
  estimate: ["date", "consumed", "left", "work?"],
  delete: ["confirm"],
};

test("each allowed action has one collapsed, manual POST with exactly its labeled fields", () => {
  for (const [action, fields] of Object.entries(contracts)) {
    const doc = documentOf(taskPage({ ...task, actions: ["unknown", action, action] }));
    assert.equal(doc.forms.length, 1);
    const form = doc.forms[0];
    assert.equal(form.method, "post");
    assert.equal(form.getAttribute("action"), `/desk/tasks/12/${action}`);
    assert.equal(form.closest("details").open, false);
    assert.ok(form.closest("details").querySelector("summary").textContent.trim());
    assert.ok(form.querySelector('button[type="submit"]').textContent.trim());
    assert.equal(doc.querySelector("script, [onchange], [onsubmit]"), null);
    if (action === "delete") {
      assert.equal(form.elements.confirm.type, "checkbox");
      assert.equal(form.elements.confirm.checked, false);
      assert.equal(form.checkValidity(), false);
      assert.equal(new doc.defaultView.FormData(form).has("confirm"), false);
      form.elements.confirm.checked = true;
      assert.equal(new doc.defaultView.FormData(form).get("confirm"), "1");
    }
    if (action === "estimate") {
      assert.equal(form.elements.date.type, "date");
      assert.equal(form.elements.consumed.min, "0.01");
      assert.equal(form.elements.left.value, "0");
    }
    assert.deepEqual(
      [...new doc.defaultView.FormData(form).keys()],
      fields.map((f) => f.replace("?", "")),
    );
    for (const field of fields) {
      const input = form.elements.namedItem(field.replace("?", ""));
      if (input.type !== "hidden") assert.ok(input.labels[0].textContent.trim());
      assert.equal(input.required, !field.endsWith("?"));
      if (["consumed", "currentConsumed", "left"].includes(input.name)) {
        assert.equal(input.type, "number");
        input.value = "1.5";
        assert.equal(input.checkValidity(), true);
        input.value = "-1";
        assert.equal(input.checkValidity(), false);
      }
    }
    if (action === "edit") {
      assert.equal(form.elements.name.value, task.name);
      assert.equal(form.elements.type.value, "devel");
      assert.equal(form.elements.pri.value, "2");
      assert.equal(form.elements.desc.value, task.description);
      assert.equal(form.elements.descRevision.value, task.descriptionRevision);
      assert.equal(
        doc.querySelector(".gateway-brand img").getAttribute("src"),
        "/desk/valimart-petal.png",
      );
      assert.equal(doc.querySelector("main img"), null);
      const longer = documentOf(taskPage({ ...task, descriptionRevision: "", actions: ["edit"] }));
      assert.equal(longer.forms[0].elements.namedItem("desc"), null);
      assert.equal(form.elements.estStarted.value, "2026-11-24");
      assert.equal(form.elements.deadline.value, "2026-11-30");
      assert.equal(form.elements.estimate.value, "3.5");
      const parent = documentOf(taskPage({ ...task, isParent: true, actions: ["edit"] }));
      assert.equal(parent.forms[0].elements.namedItem("estimate"), null);
      const custom = documentOf(taskPage({ ...task, type: "custom", actions: ["edit"] }));
      assert.equal(custom.forms[0].elements.namedItem("type"), null);
    }
    if (action === "finish") {
      assert.equal(form.elements.realStarted.type, "datetime-local");
      assert.equal(form.elements.realStarted.getAttribute("value"), "2026-11-24T08:00:32");
      assert.equal(form.elements.realStarted.step, "1");
      assert.equal(form.elements.finishedDate.getAttribute("value"), "2026-11-24T12:23:12");
      assert.equal(form.elements.finishedDate.step, "1");
      assert.equal(form.elements.finishedDate.type, "datetime-local");
    }
  }
});

test("read-only detail treats upstream text as text and never infers actions from status", () => {
  const sample = {
    ...task,
    name: "<strong>任务</strong>",
    executionName: "<i>执行</i>",
    assigneeName: "<b>姓名</b>",
    status: "<em>状态</em>",
    description: "<strong>plain display content</strong>",
    activity: [
      { action: "canceled", actor: "<i>员工</i>", date: "2026-11-28", comment: "<b>备注</b>" },
    ],
    team: [{ name: "<b>成员</b>", consumed: 0.75, left: 2 }],
    nativeUrl: "https://zentao.example.invalid/tasks/task-view-12.html",
    actions: ["toString", "unknown"],
  };
  const doc = documentOf(taskPage(sample));
  assert.equal(doc.forms.length, 0);
  assert.equal(documentOf(taskPage({ ...sample, actions: "restart" })).forms.length, 0);
  assert.equal(doc.querySelector("main strong, main i, main b, main em"), null);
  assert.match(doc.querySelector("main").textContent, /plain display content/);
  assert.match(doc.querySelector("main").textContent, /取消任务/);
  assert.match(doc.querySelector("main").textContent, /<b>成员<\/b>/);
  assert.equal(
    doc.querySelector('a[href="/desk/tasks/12/native"][target="_blank"]').textContent,
    "打开禅道原页",
  );
  for (const key of ["name", "executionName", "assigneeName", "assignedTo", "deadline", "status"]) {
    assert.ok(doc.querySelector("main").textContent.includes(sample[key]), key);
  }
});

test("team progress form requires exact personal hours without prefilling task totals", () => {
  const doc = documentOf(taskPage({ ...task, isTeam: true, actions: ["start", "restart"] }));
  assert.equal(doc.forms.length, 2);
  for (const form of doc.forms) {
    assert.equal(form.elements.consumed.value, "");
    assert.equal(form.elements.left.value, "");
    assert.equal(form.elements.left.min, "0.01");
    assert.match(form.textContent, /本人累计已消耗工时/);
  }
});
