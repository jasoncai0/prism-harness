import type { CanonicalMessage, LaneRole, ProviderId, ThinkingBudget, ToolCall, ToolDefinition, UsageStats } from "../core/ir.js";

export interface ProviderRequest {
  lane: LaneRole;
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  thinkingBudget: ThinkingBudget;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
}

export interface ProviderResponse {
  content: string;
  reasoningContent?: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: UsageStats;
}

export interface ProviderAdapter {
  readonly id: ProviderId;
  readonly model: string;
  isConfigured(): boolean;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
  /** Provider-specific prompt dialect addendum (isolated per model to prevent cross-model prompt poisoning) */
  getPromptDialect(lane: LaneRole): string;
}

/**
 * Priority token-bucket rate limiter per provider.
 * Main lane always gets priority over background Explore/Critic workers so hot KV cache never starves.
 */
export class PriorityRateLimiter {
  private readonly queue: Array<{ priority: number; resolve: () => void }> = [];
  private active = 0;

  constructor(private readonly maxConcurrent: number) {}

  async acquire(priority: "main" | "sub"): Promise<() => void> {
    const score = priority === "main" ? 1 : 0;
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return () => this.release();
    }
    await new Promise<void>((resolve) => {
      this.queue.push({ priority: score, resolve });
      this.queue.sort((a, b) => b.priority - a.priority);
    });
    this.active += 1;
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next.resolve();
  }
}
