import type { CanonicalMessage, LaneRole, ProviderId, ThinkingBudget, ToolCall, ToolDefinition, UsageStats } from "../core/ir.js";

export interface ProviderRequest {
  lane: LaneRole;
  messages: CanonicalMessage[];
  tools: ToolDefinition[];
  thinkingBudget: ThinkingBudget;
  temperature?: number;
  maxTokens?: number;
  /** Optional model override within the same provider (e.g., fast non-reasoning fallback on truncation) */
  modelOverride?: string;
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
 * Combined Concurrency + Sliding-Window RPM Token Bucket Rate Limiter (V0.2 P1 #5).
 * - Main lane always takes priority over background Explore/Critic workers.
 * - Enforces per-minute RPM cap so starter-tier providers (e.g. Kimi RPM=3) never burst into HTTP 429.
 */
export class PriorityRateLimiter {
  private readonly queue: Array<{ priority: number; resolve: () => void }> = [];
  private readonly requestTimestamps: number[] = [];
  private active = 0;

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxRpm = 60,
    private readonly windowMs = 60_000
  ) {}

  async acquire(priority: "main" | "sub", signal?: AbortSignal): Promise<() => void> {
    const score = priority === "main" ? 1 : 0;
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
        const entry = { priority: score, resolve };
        this.queue.push(entry);
        this.queue.sort((a, b) => b.priority - a.priority);
        signal?.addEventListener(
          "abort",
          () => {
            const idx = this.queue.indexOf(entry);
            if (idx >= 0) this.queue.splice(idx, 1);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true }
        );
      });
    }
    this.active += 1;

    try {
      await this.waitForRpmSlot(signal);
    } catch (err) {
      this.release();
      throw err;
    }

    return () => this.release();
  }

  private async waitForRpmSlot(signal?: AbortSignal): Promise<void> {
    while (true) {
      const now = Date.now();
      while (this.requestTimestamps.length > 0 && now - this.requestTimestamps[0] >= this.windowMs) {
        this.requestTimestamps.shift();
      }
      if (this.requestTimestamps.length < this.maxRpm) {
        this.requestTimestamps.push(now);
        return;
      }
      const waitMs = Math.max(50, this.windowMs - (now - this.requestTimestamps[0]) + 50);
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
        const t = setTimeout(resolve, waitMs);
        signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true }
        );
      });
    }
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next.resolve();
  }
}
