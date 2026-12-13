// Native Pi tools over the shared research engine (skills/pi-data-search/bin).
// Operator policy comes from trusted operator configuration -- environment
// variables or the operator settings file (extensionSettings["pi-data-search"])
// -- never from tool arguments or call-supplied extensionSettings: a model can
// request a query, a URL, and shorter bounds, but cannot enable paid
// providers, hosted keyless backends, authenticated sessions, or
// private-network destinations. The settings file is read directly (not via
// effective session settings) so call-supplied overrides cannot widen policy,
// and so policy reaches child sessions on transports that spawn fresh
// processes without the parent environment (e.g. Herdr panes).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { collect, searchQuery } from "../skills/pi-data-search/bin/search.mjs";
import { PROVIDER_REGISTRY, providerStatus } from "../skills/pi-data-search/bin/discovery.mjs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function operatorSettings(): Record<string, unknown> {
  try {
    const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
    const parsed = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as { extensionSettings?: Record<string, unknown> };
    const namespace = parsed.extensionSettings?.["pi-data-search"];
    return namespace && typeof namespace === "object" ? (namespace as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function operatorAllowHostedKeyless(): boolean {
  return process.env.RESEARCH_ALLOW_HOSTED_KEYLESS === "1" || operatorSettings().allowHostedKeyless === true;
}

function operatorCeiling(name: string, fallback: number, hardMax: number): number {
  const fromEnv = Number(process.env[name]);
  if (Number.isSafeInteger(fromEnv) && fromEnv > 0) return Math.min(fromEnv, hardMax);
  const fromSettings = Number(operatorSettings()[name]);
  if (Number.isSafeInteger(fromSettings) && fromSettings > 0) return Math.min(fromSettings, hardMax);
  return fallback;
}

function boundedDeadlineMs(requested: unknown): number {
  const ceiling = operatorCeiling("RESEARCH_TOOL_DEADLINE_MS", 120_000, 600_000);
  const requestedMs = typeof requested === "number" && Number.isFinite(requested) ? requested : ceiling;
  return Math.min(Math.max(1_000, Math.floor(requestedMs)), ceiling);
}

function boundedMaxCandidates(requested: unknown): number {
  const ceiling = operatorCeiling("RESEARCH_TOOL_MAX_CANDIDATES", 5, 20);
  const requestedCount = typeof requested === "number" && Number.isSafeInteger(requested) ? requested : ceiling;
  return Math.min(Math.max(1, requestedCount), ceiling);
}

// Finite cumulative ceilings (NATIVE-01/02): operator-owned defaults, never
// infinite; tool arguments may only lower them. Per-response caps stay in the
// engine (RESEARCH_MAX_BYTES) and are distinct from these cumulative bounds.
function boundedMaxAttempts(requested: unknown): number {
  const ceiling = operatorCeiling("RESEARCH_TOOL_MAX_ATTEMPTS", 12, 60);
  const value = typeof requested === "number" && Number.isSafeInteger(requested) ? requested : ceiling;
  return Math.min(Math.max(1, value), ceiling);
}

function boundedMaxResponseBytes(requested: unknown): number {
  const ceiling = operatorCeiling("RESEARCH_TOOL_MAX_RESPONSE_BYTES", 2_000_000, 10_000_000);
  const value = typeof requested === "number" && Number.isFinite(requested) ? requested : ceiling;
  return Math.min(Math.max(1, Math.floor(value)), ceiling);
}

// Documented input bounds (NATIVE-09), enforced before any network call.
const MAX_QUERY_CHARS = 1000;
const MAX_URL_CHARS = 4096;

function badInput(message: string): unknown {
  return { records: [], failures: [], truncated: false, omitted: 0, omittedRecords: 0, omittedFailures: 0, skipped: 0, status: "failed", code: "BAD_INPUT", message };
}

function toolResult(bundle: unknown, startedAt?: number, extraDetails?: Record<string, unknown>) {
  const status = (bundle as { status?: string } | null)?.status ?? "unknown";
  const records = (bundle as { records?: unknown[] } | null)?.records;
  const text = JSON.stringify(bundle);
  const budget = (bundle as { details?: { budget?: { attemptsUsed?: number; responseBytes?: number } } } | null)?.details?.budget;
  return {
    content: [{ type: "text" as const, text }],
    // Bounded runtime metrics (NATIVE-10): measured here, never fabricated.
    details: {
      status,
      records: Array.isArray(records) ? records.length : 0,
      ...(startedAt === undefined ? {} : { elapsedMs: Math.round(performance.now() - startedAt) }),
      outputBytes: Buffer.byteLength(text, "utf8"),
      ...(budget?.attemptsUsed === undefined ? {} : { attempts: budget.attemptsUsed }),
      ...(budget?.responseBytes === undefined ? {} : { responseBytes: budget.responseBytes }),
      ...extraDetails,
    },
  };
}

function failureResult(error: unknown, startedAt?: number) {
  const code = (error as { code?: string } | null)?.code ?? "RESEARCH_FAILED";
  return toolResult({
    records: [],
    failures: [],
    truncated: false,
    omitted: 0,
    omittedRecords: 0,
    omittedFailures: 0,
    skipped: 0,
    status: "failed",
    code,
  }, startedAt);
}

export default function researchExtension(pi: ExtensionAPI) {
  // Duplicate-load guard: Pi may discover this module twice in this repo
  // (project-local .pi/extensions shim + package pi.extensions). The second
  // load must be a no-op instead of a duplicate-tool registration conflict.
  // Symbol.for is shared across module instances; globalThis is per-session.
  const guardKey = Symbol.for("pi-data-search.researchExtension");
  const guard = globalThis as Record<symbol, unknown>;
  if (guard[guardKey]) return;
  guard[guardKey] = true;
  pi.registerTool({
    name: "research_search",
    label: "Research Search",
    description: "Search the web and return a bounded evidence bundle (records with citations, failures, operational status). Candidates are not evidence; only retrieved records are.",
    promptSnippet: "Discover sources for a query and return cited evidence",
    promptGuidelines: ["Use research_search when facts need web evidence with citations; prefer it over guessing sources."],
    parameters: Type.Object({
      query: Type.String({ minLength: 1, maxLength: MAX_QUERY_CHARS, description: "Research query" }),
      maxCandidates: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Max discovery candidates to retrieve (further clamped by operator policy)" })),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 1000, description: "Overall deadline in ms; shorter than the operator ceiling only" })),
      maxAttempts: Type.Optional(Type.Integer({ minimum: 1, description: "Cumulative logical attempt ceiling; shorter than the operator ceiling only" })),
      maxResponseBytes: Type.Optional(Type.Integer({ minimum: 1, description: "Cumulative response-byte ceiling; shorter than the operator ceiling only" })),
    }),
    async execute(_toolCallId, params, signal) {
      const startedAt = performance.now();
      if (typeof params.query !== "string" || params.query.length === 0 || params.query.length > MAX_QUERY_CHARS) {
        return toolResult(badInput(`query must be 1-${MAX_QUERY_CHARS} characters`), startedAt);
      }
      try {
        const bundle = await searchQuery(params.query, {
          signal: signal ?? undefined,
          deadlineMs: boundedDeadlineMs(params.deadlineMs),
          maxCandidates: boundedMaxCandidates(params.maxCandidates),
          maxAttempts: boundedMaxAttempts(params.maxAttempts),
          maxResponseBytes: boundedMaxResponseBytes(params.maxResponseBytes),
          maxChars: operatorCeiling("RESEARCH_TOOL_MAX_CHARS", 12_000, 50_000),
          allowHostedKeyless: operatorAllowHostedKeyless(),
        });
        return toolResult(bundle, startedAt);
      } catch (error) {
        return failureResult(error, startedAt);
      }
    },
  });

  pi.registerTool({
    name: "research_read",
    label: "Research Read",
    description: "Fetch one known public URL and return it as a bounded evidence record with citation. Private-network and credential-bearing destinations are refused by the engine.",
    promptSnippet: "Read one known URL as cited evidence",
    promptGuidelines: ["Use research_read for a specific known URL when research_search candidates are not the right source."],
    parameters: Type.Object({
      url: Type.String({ minLength: 1, maxLength: MAX_URL_CHARS, description: "Public http(s) URL to read" }),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 1000, description: "Deadline in ms; shorter than the operator ceiling only" })),
      maxAttempts: Type.Optional(Type.Integer({ minimum: 1, description: "Cumulative logical attempt ceiling; shorter than the operator ceiling only" })),
      maxResponseBytes: Type.Optional(Type.Integer({ minimum: 1, description: "Cumulative response-byte ceiling; shorter than the operator ceiling only" })),
    }),
    async execute(_toolCallId, params, signal) {
      const startedAt = performance.now();
      if (typeof params.url !== "string" || params.url.length === 0 || params.url.length > MAX_URL_CHARS) {
        return toolResult(badInput(`url must be 1-${MAX_URL_CHARS} characters`), startedAt);
      }
      try {
        const bundle = await collect([params.url], {
          signal: signal ?? undefined,
          deadlineMs: boundedDeadlineMs(params.deadlineMs),
          maxAttempts: boundedMaxAttempts(params.maxAttempts),
          maxResponseBytes: boundedMaxResponseBytes(params.maxResponseBytes),
          maxChars: operatorCeiling("RESEARCH_TOOL_MAX_CHARS", 12_000, 50_000),
        });
        return toolResult(bundle, startedAt);
      } catch (error) {
        return failureResult(error, startedAt);
      }
    },
  });

  pi.registerTool({
    name: "research_status",
    label: "Research Status",
    description: "Report passive discovery-provider status (registered/configured/allowed) under current operator policy. Never probes the network or sends queries.",
    promptSnippet: "Check which research providers are configured and allowed",
    promptGuidelines: ["Use research_status to explain why research_search may return NO_SEARCH_PROVIDER before retrying."],
    parameters: Type.Object({}),
    async execute() {
      const startedAt = performance.now();
      const policy = { allowHostedKeyless: operatorAllowHostedKeyless() };
      const discovery = PROVIDER_REGISTRY.map((provider) => providerStatus(policy, {}, provider));
      // Discovery and retrieval reported separately (NATIVE-05/06): passive
      // only, functional state stays unknown without a live probe.
      const retrieval = [{ id: "direct-fetch", registered: true, configured: true, allowed: true, reachable: "unknown", functional: "unknown" }];
      const status = discovery.some((provider) => provider.allowed && provider.configured) ? "configured" : "discovery_unconfigured";
      return toolResult({ status, discovery, retrieval, policy }, startedAt, { discoveryProviders: discovery.length });
    },
  });
}
