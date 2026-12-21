import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { renderEndpointModels, renderModelCapacityDefaults } from "../model-management.mjs";
import { modelManagementScript } from "../model-management-script.mjs";
import { modelManagementStyles } from "../model-management-styles.mjs";

const endpoint = "https://models.example.test/v1";
const entry = (patch = {}) => ({
  endpoint,
  models: ["existing"],
  protocols: ["responses"],
  ...patch,
});
const catalog = {
  models: [
    { endpoint, rawId: "existing", contextWindow: 131072, maxOutputTokens: 8192 },
    { endpoint, rawId: "candidate" },
    { endpoint: "https://other.test/v1", rawId: "foreign" },
  ],
};
const parse = (html) => new JSDOM(html).window.document;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const response = (models, revision = "fresh-revision") => ({
  ok: true,
  status: 200,
  json: async () => ({ endpoint, revision, models: models.map((id) => ({ id })) }),
});
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
function browser(t, fetch, entries = [entry()]) {
  const dom = new JSDOM(
    entries.map((value) => renderEndpointModels(value, catalog, "initial-revision")).join(""),
    {
      url: "https://gateway.test/admin/settings/endpoints",
      runScripts: "outside-only",
      pretendToBeVisual: true,
    },
  );
  t.after(() => dom.window.close());
  dom.window.fetch = fetch;
  dom.window.AbortController = AbortController;
  for (const dialog of dom.window.document.querySelectorAll("dialog")) {
    dialog.showModal = () => {
      dialog.setAttribute("open", "");
    };
    dialog.close = () => {
      dialog.removeAttribute("open");
      dialog.dispatchEvent(new dom.window.Event("close"));
    };
  }
  dom.window.eval(modelManagementScript);
  return { window: dom.window, document: dom.window.document };
}

test("explicit arrays alone own table rows; empty arrays never revive catalog or orphan metadata", () => {
  const doc = parse(
    renderEndpointModels(
      entry({ models: [], modelOptions: { ghost: { contextWindow: 1234 } } }),
      catalog,
      "rev",
    ),
  );
  assert.equal(doc.querySelectorAll("tbody tr[data-model-row]").length, 0);
  assert.match(doc.querySelector("tbody").textContent, /尚未添加模型/);
  assert.doesNotMatch(doc.querySelector("tbody").textContent, /ghost|candidate|existing|foreign/);
  assert.equal(
    doc.querySelector('[data-model-manual] [name="action"]').value,
    "add-selected-models",
  );
  assert.equal(doc.querySelector('[data-model-manual] [name="revision"]').value, "rev");
  assert.equal(doc.querySelector('[data-model-manual] [name="selectedModel"]').maxLength, 512);
  assert.equal(doc.querySelectorAll('[value="pull-models"]').length, 0);
});

test("legacy automatic rows come only from endpoint catalog, never become picker preselection", () => {
  const doc = parse(
    renderEndpointModels(entry({ models: null, modelOptions: { ghost: {} } }), catalog, "rev"),
  );
  assert.deepEqual(
    [...doc.querySelectorAll("[data-model-row]")].map((row) => row.dataset.modelId),
    ["existing", "candidate"],
  );
  assert.match(doc.body.textContent, /当前为自动发现，确认选择后改为手动列表/);
  assert.deepEqual(
    JSON.parse(doc.querySelector("[data-model-management]").dataset.modelSelected),
    [],
  );
});

test("one compact table uses valid independent row forms and escaped values", () => {
  const malicious = '"><script>leak()</script>';
  const html = renderEndpointModels(
    entry({
      models: ["existing", malicious],
      modelOptions: {
        existing: {
          contextWindow: 262144,
          maxOutputTokens: 32768,
          reasoningLevels: ["low", "high"],
          defaultReasoningLevel: "high",
          supportsImage: true,
        },
      },
    }),
    catalog,
    'rev"escaped',
  );
  const doc = parse(html);
  assert.equal(doc.querySelectorAll("table").length, 1);
  assert.equal(doc.querySelectorAll("table form, form form, script, [onclick]").length, 0);
  assert.deepEqual(
    [...doc.querySelectorAll("th")].map((node) => node.textContent),
    ["模型 ID", "上下文", "最大输出", "模型参数", "操作"],
  );
  assert.equal(doc.querySelectorAll("tbody tr[data-model-row]").length, 2);
  for (const control of doc.querySelectorAll("td input, td select, td button")) {
    assert.ok(control.form, `${control.outerHTML} must belong to a form`);
    assert.ok(control.getAttribute("form"));
  }
  const context = doc.querySelector('td [name="contextWindow"]');
  assert.equal(context.value, "262144");
  assert.equal(context.min, "0");
  assert.equal(doc.querySelector('td [name="maxOutputTokens"]').min, "0");
  assert.equal(doc.querySelector('td [name="defaultReasoningLevel"]').value, "high");
  const vision = doc.querySelector('tr[data-model-id="existing"] [name="supportsImage"]');
  assert.equal(vision.value, "true");
  assert.equal(vision.form, context.form);
  assert.match(vision.closest("details").querySelector("summary").textContent, /支持识图/);
  assert.equal(doc.querySelector('form [name="revision"]').value, 'rev"escaped');
  assert.equal(doc.querySelectorAll("[data-model-row]")[1].dataset.modelId, malicious);
  assert.equal(
    doc
      .querySelector('form [name="action"][value="save-model-options"]')
      .form.elements.namedItem("rawId").value,
    "existing",
  );
});

test("image-only rows omit the vision control", () => {
  for (const protocols of [["images"], ["responses", "images"]]) {
    const doc = parse(renderEndpointModels(entry({
      protocols,
      modelOptions: { existing: { imageOnly: true, supportsImage: true } },
    }), catalog, "rev"));
    assert.equal(doc.querySelector('[name="supportsImage"]'), null);
    assert.equal(doc.querySelector("[data-model-reasoning] summary").textContent, "仅生图");
  }
});

test("form IDs are distinct per endpoint and reasoning grades use protocol intersection", () => {
  const doc = parse(
    renderEndpointModels(
      entry({ protocols: ["responses", "messages", "images"] }),
      catalog,
      "one",
    ) + renderEndpointModels(entry({ endpoint: "https://another.test/v1" }), catalog, "two"),
  );
  const ids = [...doc.querySelectorAll("[id]")].map((node) => node.id);
  assert.equal(ids.length, new Set(ids).size);
  for (const root of doc.querySelectorAll("[data-model-management]")) {
    assert.equal(
      doc.getElementById(root.querySelector("[data-model-discover]").getAttribute("aria-controls"))
        .tagName,
      "DIALOG",
    );
  }
  const firstRow = doc.querySelector("[data-model-row]");
  assert.equal(firstRow.querySelector('[name="reasoningLevel"][value="none"]'), null);
  assert.ok(firstRow.querySelector('[name="reasoningLevel"][value="max"]'));
  assert.ok(firstRow.querySelector("details summary"));
});

test("enterprise capacity form submits inherited zero or positive values without choosing models", () => {
  const doc = parse(renderModelCapacityDefaults({ contextWindow: 262144, maxOutputTokens: 0 }));
  const form = doc.querySelector("form");
  assert.equal(form.action, "/admin/settings/endpoints");
  assert.equal(form.elements.namedItem("action").value, "save-model-defaults");
  assert.equal(form.elements.namedItem("mode").value, "model");
  assert.equal(form.elements.namedItem("contextWindow").value, "262144");
  assert.equal(form.elements.namedItem("maxOutputTokens").value, "");
  assert.equal(form.elements.namedItem("contextWindow").min, "0");
  assert.equal(form.querySelector('[name="models"], [name="selectedModel"]'), null);
  assert.match(form.textContent, /0.*元数据/);
  assert.equal(
    parse(renderModelCapacityDefaults()).querySelector('[name="contextWindow"]').value,
    "",
  );
  assert.equal(typeof modelManagementStyles, "string");
  assert.match(modelManagementStyles, /@media/);
  assert.doesNotMatch(modelManagementScript, /innerHTML|insertAdjacentHTML/);
});

test("picker discovers read-only, searches, selects visible new IDs and preserves disabled joined IDs", async (t) => {
  const calls = [];
  const dangerous = '<img src=x onerror="leak()">';
  const { document, window } = browser(t, async (url, init) => {
    calls.push({ url, init });
    return response(["existing", "alpha", "beta", dangerous, "alpha"]);
  });
  const trigger = document.querySelector("[data-model-discover]");
  trigger.click();
  assert.equal(document.querySelector("dialog").open, true);
  assert.equal(document.activeElement, document.querySelector("[data-model-search]"));
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/admin/settings/endpoints/discover");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(new URLSearchParams(calls[0].init.body).get("endpoint"), endpoint);
  const candidates = [
    ...document.querySelectorAll('[data-model-candidates] input[name="selectedModel"]'),
  ];
  assert.equal(candidates.length, 4);
  assert.equal(candidates.find((input) => input.value === "existing").checked, true);
  assert.equal(candidates.find((input) => input.value === "existing").disabled, true);
  assert.equal(candidates.find((input) => input.value === "alpha").checked, false);
  assert.equal(document.querySelector("[data-model-confirm]").disabled, true);
  assert.equal(document.querySelectorAll("[data-model-candidates] img").length, 0);
  assert.match(document.querySelector("[data-model-candidates]").textContent, /<img/);
  const search = document.querySelector("[data-model-search]");
  search.value = "alp";
  search.dispatchEvent(new window.Event("input"));
  document.querySelector("[data-model-select-visible]").click();
  assert.deepEqual(
    candidates.filter((input) => input.checked && !input.disabled).map((input) => input.value),
    ["alpha"],
  );
  assert.equal(document.querySelector("[data-model-confirm]").disabled, false);
  document.querySelector("[data-model-clear]").click();
  assert.equal(document.querySelector("[data-model-confirm]").disabled, true);
  document.querySelector("[data-model-select-visible]").click();
  const form = document.querySelector("[data-model-picker-form]");
  const payload = new window.FormData(form);
  assert.equal(payload.get("revision"), "fresh-revision");
  assert.equal(payload.get("action"), "add-selected-models");
  assert.deepEqual(payload.getAll("selectedModel"), ["alpha"]);
  document.querySelector("[data-model-close]").click();
  assert.equal(document.querySelector("dialog").open, false);
  assert.equal(document.activeElement, trigger);
  assert.equal(calls.length, 1, "cancel must not issue a write");
});

test("automatic mode discovery preselects nothing; Escape aborts without write and refocuses trigger", async (t) => {
  const pending = deferred();
  let signal;
  const { document, window } = browser(
    t,
    (_url, init) => {
      signal = init.signal;
      return pending.promise;
    },
    [entry({ models: null })],
  );
  const trigger = document.querySelector("[data-model-discover]");
  trigger.click();
  const cancel = new window.Event("cancel", { cancelable: true });
  document.querySelector("dialog").dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(signal.aborted, true);
  assert.equal(document.querySelector("dialog").open, false);
  assert.equal(document.activeElement, trigger);
  pending.resolve(response(["existing"]));
  await tick();
  assert.equal(document.querySelectorAll("[data-model-candidates] input").length, 0);
  trigger.click();
  await tick();
  const input = document.querySelector("[data-model-candidates] input");
  assert.equal(input.checked, false);
  assert.equal(input.disabled, false);
});

test("late responses cannot replace reopened picker, and opening another endpoint aborts the former", async (t) => {
  const first = deferred();
  let count = 0;
  let firstSignal;
  const { document } = browser(t, (_url, init) => {
    count++;
    if (count === 1) {
      firstSignal = init.signal;
      return first.promise;
    }
    return Promise.resolve(response(["fresh"]));
  });
  const trigger = document.querySelector("[data-model-discover]");
  trigger.click();
  document.querySelector("[data-model-close]").click();
  trigger.click();
  await tick();
  first.resolve(response(["stale"]));
  await tick();
  assert.equal(firstSignal.aborted, true);
  assert.deepEqual(
    [...document.querySelectorAll("[data-model-candidates] input")].map((node) => node.value),
    ["fresh"],
  );

  const pending = deferred();
  const signals = [];
  const multi = browser(
    t,
    (_url, init) => {
      signals.push(init.signal);
      return pending.promise;
    },
    [entry(), entry({ endpoint: "https://second.test/v1" })],
  );
  const triggers = multi.document.querySelectorAll("[data-model-discover]");
  triggers[0].click();
  triggers[1].click();
  assert.equal(signals[0].aborted, true);
  assert.equal(multi.document.querySelectorAll("dialog[open]").length, 1);
  assert.equal(multi.document.querySelectorAll("dialog")[1].open, true);
});

test("discovery errors are fixed safe text and retry restores controls and selection", async (t) => {
  let count = 0;
  const { document } = browser(t, async () => {
    if (++count === 1)
      return { ok: false, status: 503, json: async () => ({ error: "secret-service-key" }) };
    return response(["recovered"]);
  });
  document.querySelector("[data-model-discover]").click();
  await tick();
  assert.match(document.querySelector("[data-model-discovery-status]").textContent, /失败/);
  assert.doesNotMatch(document.body.textContent, /secret-service-key/);
  assert.equal(document.querySelector("[data-model-retry]").hidden, false);
  document.querySelector("[data-model-retry]").click();
  await tick();
  assert.equal(document.querySelector("[data-model-retry]").hidden, true);
  assert.equal(document.querySelector("[data-model-discover]").disabled, false);
  assert.equal(document.querySelector("[data-model-candidates] input").value, "recovered");
});

test("reasoning choices enable only declared grades and removing the default resets it to upstream", (t) => {
  const { document, window } = browser(t, async () => response([]));
  const row = document.querySelector("[data-model-row]");
  const low = row.querySelector('[name="reasoningLevel"][value="low"]');
  const select = row.querySelector('[name="defaultReasoningLevel"]');
  assert.equal(select.querySelector('[value="low"]').disabled, true);
  low.checked = true;
  low.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(select.querySelector('[value="low"]').disabled, false);
  select.value = "low";
  low.checked = false;
  low.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(select.value, "default");
});

test("malformed or wrong-endpoint responses never create selectable models or reveal response errors", async (t) => {
  for (const data of [
    null,
    { endpoint: "https://other.test", revision: "r", models: [{ id: "wrong" }] },
    { endpoint, revision: "", models: [{ id: "wrong" }] },
    { endpoint, revision: "r", models: [{ id: "\nwrong" }] },
  ]) {
    const { document } = browser(t, async () => ({ ok: true, json: async () => data }));
    document.querySelector("[data-model-discover]").click();
    await tick();
    assert.equal(document.querySelectorAll("[data-model-candidates] input").length, 0);
    assert.equal(document.querySelector("[data-model-confirm]").disabled, true);
    assert.equal(document.querySelector("[data-model-retry]").hidden, false);
  }
  const { document } = browser(t, async () => {
    throw new Error("模型拉取失败 secret-service-key");
  });
  document.querySelector("[data-model-discover]").click();
  await tick();
  assert.doesNotMatch(document.body.textContent, /secret-service-key/);
});

test("closing during JSON parsing also invalidates the in-flight result", async (t) => {
  const parsing = deferred();
  const { document } = browser(t, async () => ({ ok: true, json: () => parsing.promise }));
  document.querySelector("[data-model-discover]").click();
  await tick();
  document.querySelector("[data-model-close]").click();
  parsing.resolve({ endpoint, revision: "late", models: [{ id: "late" }] });
  await tick();
  assert.equal(document.querySelector("dialog").open, false);
  assert.equal(document.querySelectorAll("[data-model-candidates] input").length, 0);
  assert.equal(document.querySelector("[data-model-discover]").disabled, false);
});
