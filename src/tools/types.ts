import type { SideEffectLevel, ToolDefinition } from "../core/ir.js";

export interface ToolExecutionContext {
  workspaceDir: string;
  signal?: AbortSignal;
  /** Tracks last observed file content hash to detect external user edits */
  fileHashes: Map<string, string>;
  /** Stores original file contents prior to first L1 mutation for transactional rollback (V0.3) */
  rollbackSnapshots?: Map<string, string | null>;
  /** Approval callback for L2 irreversible/external actions */
  approveL2?: (toolName: string, args: Record<string, unknown>) => Promise<boolean>;
  /** Optional command regexes blocked unconditionally (e.g. out-of-workspace benchmark dirs in eval mode, V0.8.2) */
  blockedCommandPatterns?: RegExp[];
}

export interface ToolExecutionResult {
  content: string;
  isError: boolean;
  exitCode?: number;
}

export interface ToolHandler {
  definition: ToolDefinition;
  execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult>;
}

/**
 * Deterministic Tool Call JSON self-healing (Optimization 3):
 * Repairs common LLM JSON flaws (markdown fences, trailing commas) before failing the turn.
 */
export function repairAndParseToolArgs(raw: string): { ok: true; args: Record<string, unknown>; repaired: boolean } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, args: {}, repaired: false };

  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ok: true, args: parsed as Record<string, unknown>, repaired: false };
    }
    return { ok: false, error: "Tool arguments must be a JSON object." };
  } catch {
    // Attempt deterministic repair: strip ```json fences & trailing commas
    let candidate = trimmed
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .replace(/,\s*([}\]])/g, "$1");
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { ok: true, args: parsed as Record<string, unknown>, repaired: true };
      }
      return { ok: false, error: "Repaired JSON is not an object." };
    } catch (err) {
      return { ok: false, error: `Invalid JSON arguments: ${(err as Error).message}` };
    }
  }
}

export function isWriteLevel(level: SideEffectLevel): boolean {
  return level === "L1" || level === "L2";
}
