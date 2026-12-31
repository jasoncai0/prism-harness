import type { ProviderConfig } from "../config.js";
import type { LaneRole } from "../core/ir.js";
import { executeStreamingCompletion } from "./openai-compat.js";
import { PriorityRateLimiter, type ProviderAdapter, type ProviderRequest, type ProviderResponse } from "./types.js";

/**
 * Zhipu GLM Native Adapter (Primary Heterogeneous Critic & Structured Verifier).
 * - Endpoint: https://open.bigmodel.cn/api/paas/v4
 * - Enforces Blocker / Bug / Nit severity contract when operating in Critic lane.
 */
export class GlmAdapter implements ProviderAdapter {
  readonly id = "glm" as const;
  private readonly limiter = new PriorityRateLimiter(3);

  constructor(private readonly config: ProviderConfig) {}

  get model(): string {
    return this.config.model;
  }

  isConfigured(): boolean {
    return this.config.apiKey.trim().length > 0;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    return executeStreamingCompletion(this.config, req.modelOverride ?? this.config.model, req, this.limiter, {
      forwardSameProviderReasoning: false,
      includeStreamUsage: true,
    });
  }

  getPromptDialect(lane: LaneRole): string {
    if (lane === "critic") {
      return [
        "Model Dialect (GLM Independent Critic):",
        "- Classify every finding strictly as Blocker, Bug, or Nit.",
        "- Only return verdict='request_changes' if there is at least one Blocker or reproducible Bug.",
        "- Never propose out-of-scope refactoring or style rewrites beyond the requested diff.",
      ].join("\n");
    }
    return "Model Dialect (GLM): Output strict valid JSON for tool calls and keep answers concise.";
  }
}
