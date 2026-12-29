import type { ProviderConfig } from "../config.js";
import type { LaneRole } from "../core/ir.js";
import { executeStreamingCompletion } from "./openai-compat.js";
import { PriorityRateLimiter, type ProviderAdapter, type ProviderRequest, type ProviderResponse } from "./types.js";

/**
 * DeepSeek Native Adapter (Main Lane workhorse: Coordinator + Primary Coding).
 * - Preserves prompt_cache_hit_tokens accounting.
 * - Uses deepseek-reasoner when thinkingBudget === "high", deepseek-chat otherwise.
 * - Keeps reasoning_content strictly inside DeepSeek's own lane.
 */
export class DeepSeekAdapter implements ProviderAdapter {
  readonly id = "deepseek" as const;
  private readonly limiter = new PriorityRateLimiter(4);

  constructor(private readonly config: ProviderConfig) {}

  get model(): string {
    return this.config.model;
  }

  isConfigured(): boolean {
    return this.config.apiKey.trim().length > 0;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const useReasoner = req.thinkingBudget === "high" && Boolean(this.config.reasonerModel);
    const model = useReasoner ? this.config.reasonerModel : this.config.model;
    return executeStreamingCompletion(this.config, model, req, this.limiter, {
      forwardSameProviderReasoning: useReasoner,
      includeStreamUsage: true,
    });
  }

  getPromptDialect(lane: LaneRole): string {
    if (lane === "main") {
      return [
        "Model Dialect (DeepSeek Main Lane):",
        "- Prefer minimal, exact search_replace edits with 3+ lines of unique surrounding context.",
        "- Verify every non-trivial code edit by running tests or typecheck via run_shell.",
        "- Never repeat an identical failing command more than twice; revise your hypothesis first.",
      ].join("\n");
    }
    return "Model Dialect (DeepSeek): Be concise, deterministic, and strictly adhere to JSON tool schemas.";
  }
}
