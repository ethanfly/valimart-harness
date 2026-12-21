import assert from "node:assert/strict";
import { createZCodeApp } from "../../../apps/zcode-cli/packages/bootstrap/src/app/create-app.ts";
import { ProviderRegistry } from "../../../packages/provider/src/registry.ts";
import {
  createEmployeeModelSource,
  createEmployeeMemoryRuntime,
  employeeModelTransport,
} from "../../../packages/provider-node/src/employee-model-runtime/index.ts";
const binding = JSON.parse(process.env.HUILIMA_MEMORY_FIXTURE_BINDING);
const source = createEmployeeModelSource(binding);
await source.refresh();
const snapshot = await source.read();
assert.equal(snapshot.providers.length, 1);
const provider = snapshot.providers[0];
const note = process.env.HUILIMA_MEMORY_FIXTURE_NOTE;
let confirmationCount = 0;
const runtime = await createZCodeApp({
  skipUserConfig: true,
  providerRegistry: new ProviderRegistry(snapshot.providers),
  employeeMemoryRuntime: createEmployeeMemoryRuntime(binding),
  modelTransport: employeeModelTransport(binding),
  permissionBroker: {
    async requestPermission(request) {
      assert.equal(request.toolName, "KRouterRemember");
      assert.deepEqual(request.input, { text: note });
      assert.equal(request.optionsPolicy, "no-always-allow");
      confirmationCount++;
      return { decision: "allow" };
    },
  },
  runtimeConfig: {
    workingDirectory: process.env.HUILIMA_MEMORY_FIXTURE_WORKSPACE,
    memory: { enabled: false },
    titleGeneration: { enabled: false },
    mode: "yolo",
    modelStreaming: "off",
    toolSearch: { mode: "off" },
    modelSelection: {
      providerId: provider.providerId,
      modelId: provider.models[0].modelId,
      options: { reasoningLevel: "default" },
    },
  },
});
try {
  const result = await runtime.submitPrompt(
    "What is the rollbackcheck release phrase? Verify release rollback.",
  );
  assert.match(result.response, /blue-flower/);
  console.log(result.response);
  const saved = await runtime.submitPrompt(`Please remember this note: ${note}`);
  assert.match(saved.response, /confirmed personal memory write/);
  assert.equal(confirmationCount, 1);
} finally {
  await runtime.close();
}
