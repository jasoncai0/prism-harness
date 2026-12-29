/**
 * Canonical Message IR, Handoff Protocol & Blackboard Contracts (D4, D7).
 * Provider-specific fields (e.g. DeepSeek reasoning_content) are strictly isolated
 * per-lane and never leaked across heterogeneous model boundaries.
 */

export type ProviderId = "deepseek" | "glm" | "kimi";

export type LaneRole = "main" | "explore" | "critic" | "fast";

export type SideEffectLevel = "L0" | "L1" | "L2";

export type ThinkingBudget = "off" | "low" | "medium" | "high";

export interface ToolDefinition {
  name: string;
  description: string;
  sideEffectLevel: SideEffectLevel;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface ToolResult {
  toolCallId: string;
  name: string;
  content: string;
  isError: boolean;
  cancelled?: boolean;
  exitCode?: number;
}

export interface CanonicalMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Isolated reasoning trace — NEVER forwarded to a different provider lane */
  reasoningContent?: string;
  /** Originating provider for reasoning isolation checks */
  providerOrigin?: ProviderId;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  /** Marks observation-masked historical messages */
  masked?: boolean;
  createdAt: number;
}

export interface UsageStats {
  provider: ProviderId;
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  ttftMs: number;
  totalMs: number;
  estimatedUsd: number;
  serverReportedUsage: boolean;
}

/**
 * 4-field structured Handoff contract (D7) — passes first-hand pointers & evidence,
 * never lossy free-text summaries.
 */
export interface HandoffPacket {
  goalAndAcceptance: string[];
  hardConstraints: string[];
  verifiedPointers: Array<{
    path: string;
    lines?: string;
    symbol?: string;
    note: string;
  }>;
  ruledOut: Array<{
    hypothesis: string;
    evidence: string;
  }>;
  artifacts?: {
    gitDiffSummary?: string;
    failingCommand?: string;
    exitCode?: number;
  };
}

/**
 * Data-plane separation on the shared blackboard to prevent indirect Prompt Injection
 * across heterogeneous models.
 */
export interface BlackboardEntry {
  id: string;
  trustLevel: "trusted_instruction" | "untrusted_data";
  source: string;
  createdAt: number;
  payload: string;
}

export interface CriticFinding {
  severity: "Blocker" | "Bug" | "Nit";
  location: string;
  description: string;
  suggestedFix?: string;
}

export interface CriticReport {
  verdict: "approve" | "request_changes";
  findings: CriticFinding[];
  rawSummary: string;
}

/**
 * Deterministic stable JSON stringify (sorted keys) so Tool Schemas never
 * accidentally bust KV Cache prefixes due to key ordering drift.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}
