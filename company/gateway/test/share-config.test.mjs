import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeShareConfig } from "../share-config-schema.mjs";

const config = (server) => ({ mcpServers: [server], skills: [] });
test("shared MCP accepts URL transports and normalizes streamableHttp to CLI http", () => {
  for (const type of ["http", "streamableHttp", "sse"]) {
    const result = normalizeShareConfig(
      config({ name: "docs", type, url: "https://example.test/mcp" }),
    );
    assert.equal(result.mcpServers[0].type, type === "sse" ? "sse" : "http");
  }
});
test("shared MCP refuses stdio, missing/unknown transport, commands and env", () => {
  for (const type of ["stdio", "unknown", undefined, null, 123]) {
    assert.equal(
      normalizeShareConfig(
        config({ name: "docs", type, url: "https://example.test/mcp", command: "node" }),
      ),
      null,
    );
  }
  for (const extra of [{ command: "node" }, { args: [] }, { env: {} }]) {
    assert.equal(
      normalizeShareConfig(
        config({ name: "docs", type: "http", url: "https://example.test/mcp", ...extra }),
      ),
      null,
    );
  }
});
test("shared MCP validates URL and disallows credential and hop headers", () => {
  for (const url of [
    "http://",
    "file:///etc/passwd",
    "https://user:pass@example.test/mcp",
    "https://example.test/mcp#fragment",
  ]) {
    assert.equal(normalizeShareConfig(config({ name: "docs", type: "http", url })), null);
  }
  for (const headers of [
    { Authorization: "Bearer secret" },
    { COOKIE: "session=secret" },
    { Host: "other.test" },
    { Origin: "https://other.test" },
    { "X-Test": "value\r\nInjected: yes" },
  ]) {
    assert.equal(
      normalizeShareConfig(
        config({ name: "docs", type: "http", url: "https://example.test/mcp", headers }),
      ),
      null,
    );
  }
  assert.deepEqual(
    normalizeShareConfig(
      config({
        name: "docs",
        type: "sse",
        url: "https://example.test/sse",
        headers: { "X-Tenant": "test" },
      }),
    ).mcpServers[0].headers,
    { "X-Tenant": "test" },
  );
});
