// Native Pi tools over the shared research engine (skills/pi-data-search/bin).
// Operator policy comes from the environment (trusted operator configuration),
// never from tool arguments: a model can request a query, a URL, and shorter
// bounds, but cannot enable paid providers, hosted keyless backends,
// authenticated sessions, or private-network destinations.
import { Type } from "typebox";
import { collect, searchQuery } from "../skills/pi-data-search/bin/search.mjs";
import { PROVIDER_REGISTRY, providerStatus } from "../skills/pi-data-search/bin/discovery.mjs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function operatorAllowHostedKeyless(): boolean {
  return process.env.RESEARCH_ALLOW_HOSTED_KEYLESS === "1";
}

function operatorCeiling(name: string, fallback: number, hardMax: number): number {
  const parsed = Number(process.env[name]);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, hardMax);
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

function toolResult(bundle: unknown) {
  const status = (bundle as { status?: string } | null)?.status ?? "unknown";
  const records = (bundle as { records?: unknown[] } | null)?.records;
  return {
    content: [{ type: "text" as const, text: JSON.stringify(bundle) }],
    details: { status, records: Array.isArray(records) ? records.length : 0 },
  };
}

function failureResult(error: unknown) {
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
  });
}

export default function researchExtension(pi: ExtensionAPI) {
  pi.registerTool({
    name: "research_search",
    label: "Research Search",
    description: "Search the web and return a bounded evidence bundle (records with citations, failures, operational status). Candidates are not evidence; only retrieved records are.",
    promptSnippet: "Discover sources for a query and return cited evidence",
    promptGuidelines: ["Use research_search when facts need web evidence with citations; prefer it over guessing sources."],
    parameters: Type.Object({
      query: Type.String({ minLength: 1, description: "Research query" }),
      maxCandidates: Type.Optional(Type.Integer({ minimum: 1, maximum: 20, description: "Max discovery candidates to retrieve (further clamped by operator policy)" })),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 1000, description: "Overall deadline in ms; shorter than the operator ceiling only" })),
    }),
    async execute(_toolCallId, params, signal) {
      try {
        const bundle = await searchQuery(params.query, {
          signal: signal ?? undefined,
          deadlineMs: boundedDeadlineMs(params.deadlineMs),
          maxCandidates: boundedMaxCandidates(params.maxCandidates),
          maxChars: operatorCeiling("RESEARCH_TOOL_MAX_CHARS", 12_000, 50_000),
          allowHostedKeyless: operatorAllowHostedKeyless(),
        });
        return toolResult(bundle);
      } catch (error) {
        return failureResult(error);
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
      url: Type.String({ minLength: 1, description: "Public http(s) URL to read" }),
      deadlineMs: Type.Optional(Type.Integer({ minimum: 1000, description: "Deadline in ms; shorter than the operator ceiling only" })),
    }),
    async execute(_toolCallId, params, signal) {
      try {
        const bundle = await collect([params.url], {
          signal: signal ?? undefined,
          deadlineMs: boundedDeadlineMs(params.deadlineMs),
          maxChars: operatorCeiling("RESEARCH_TOOL_MAX_CHARS", 12_000, 50_000),
        });
        return toolResult(bundle);
      } catch (error) {
        return failureResult(error);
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
      const policy = { allowHostedKeyless: operatorAllowHostedKeyless() };
      const providers = PROVIDER_REGISTRY.map((provider) => providerStatus(policy, {}, provider));
      return toolResult({ providers, policy });
    },
  });
}
