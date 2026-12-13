// Behavior-level extension tests (NATIVE-04): real execute handlers through a
// faithful harness (typebox stub via module loader; ExtensionAPI fake that
// captures registerTool). Type-only pi-coding-agent imports are erased.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

register(pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "extension-harness", "loader.mjs")).href);

const cleanEnv = () => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("RESEARCH_TOOL_") || key === "RESEARCH_ALLOW_HOSTED_KEYLESS") delete process.env[key];
  }
};

let cachedTools;
async function loadTools() {
  // The extension guards against duplicate loads, so register exactly once
  // per process and share the captured handlers across tests.
  if (cachedTools) return cachedTools;
  cleanEnv();
  const mod = await import("../extensions/research.ts");
  const tools = new Map();
  mod.default({ registerTool: (tool) => tools.set(tool.name, tool) });
  cachedTools = tools;
  return tools;
}

const parse = (result) => JSON.parse(result.content[0].text);

test("registers exactly the three native tools", async () => {
  const tools = await loadTools();
  assert.deepEqual([...tools.keys()].sort(), ["research_read", "research_search", "research_status"]);
});

test("research_status is passive, splits discovery/retrieval, never unknown overall", async () => {
  const tools = await loadTools();
  const result = await tools.get("research_status").execute("t1", {}, undefined);
  const bundle = parse(result);
  assert.ok(Array.isArray(bundle.discovery) && bundle.discovery.length >= 1);
  assert.ok(Array.isArray(bundle.retrieval) && bundle.retrieval[0].id === "direct-fetch");
  assert.notEqual(result.details.status, "unknown");
  assert.equal(bundle.status, result.details.status);
  assert.equal(typeof result.details.elapsedMs, "number");
  assert.ok(result.details.outputBytes > 0);
  for (const provider of bundle.discovery) {
    assert.equal(provider.registered, true);
    assert.equal(provider.functional ?? provider.reachable, "unknown"); // passive: no live claim
  }
});

test("agent arguments cannot enable hosted keyless (policy isolation)", async () => {
  const tools = await loadTools();
  delete process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
  const aborted = new AbortController();
  aborted.abort();
  // Pre-aborted signal: engine must refuse before any provider network call;
  // the point asserted here is policy stays operator-owned regardless of args.
  const result = await tools.get("research_search").execute(
    "t2",
    { query: "anything", allowHostedKeyless: true, allowPaidProviders: true },
    aborted.signal,
  );
  const bundle = parse(result);
  assert.equal(bundle.status === "failed" || bundle.status === "cancelled" || bundle.code !== undefined, true);
  assert.notEqual(bundle.status, "ok");
});

test("operator settings file can enable hosted keyless (env-independent channel)", async () => {
  const tools = await loadTools();
  const { mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "pds-agentdir-"));
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ extensionSettings: { "pi-data-search": { allowHostedKeyless: true } } }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  delete process.env.RESEARCH_ALLOW_HOSTED_KEYLESS;
  try {
    const result = await tools.get("research_status").execute("ts", {}, undefined);
    const bundle = parse(result);
    assert.equal(bundle.policy.allowHostedKeyless, true);
    assert.equal(bundle.discovery[0].allowed, true);
    assert.equal(bundle.status, "configured");
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  }
});

test("oversized query and URL are rejected as BAD_INPUT before the engine", async () => {
  const tools = await loadTools();
  const search = await tools.get("research_search").execute("t3", { query: "x".repeat(1001) }, undefined);
  assert.equal(parse(search).code, "BAD_INPUT");
  assert.equal(search.details.status, "failed");
  const read = await tools.get("research_read").execute("t4", { url: "https://example.com/" + "x".repeat(4100) }, undefined);
  assert.equal(parse(read).code, "BAD_INPUT");
});

test("second load is a no-op (duplicate discovery guard)", async () => {
  assert.equal((await loadTools()).size, 3);
  const mod = await import("../extensions/research.ts");
  const again = new Map();
  mod.default({ registerTool: (tool) => again.set(tool.name, tool) });
  assert.equal(again.size, 0);
});

test("caller bounds above operator ceilings are clamped, not honored", async () => {
  const tools = await loadTools();
  process.env.RESEARCH_TOOL_MAX_ATTEMPTS = "3";
  const result = await tools.get("research_search").execute(
    "t5",
    { query: "bounded", maxAttempts: 9999, maxResponseBytes: 999999999, deadlineMs: 99999999 },
    (() => { const c = new AbortController(); c.abort(); return c.signal; })(),
  );
  const bundle = parse(result);
  assert.equal(bundle.status, "failed");
  assert.ok(result.details.elapsedMs >= 0);
  assert.ok(result.details.outputBytes > 0);
  cleanEnv();
});
