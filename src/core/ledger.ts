import crypto from "node:crypto";
import type { ProviderId, UsageStats } from "./ir.js";

export interface CircuitBreakerLimits {
  maxUsdPerTask: number;
  maxWallClockSec: number;
  maxIdenticalErrorStreak: number;
  maxReadOnlyStreak: number;
}

export type TripReason =
  | { tripped: false }
  | { tripped: true; code: "BUDGET_EXCEEDED" | "WALL_CLOCK_TIMEOUT" | "DOOM_LOOP_ERROR" | "DOOM_LOOP_READONLY"; detail: string };

/**
 * Tracks real server-reported token usage, KV cache hit rates per provider,
 * and enforces the Triple Hard Circuit Breakers (D8).
 */
export class TaskLedger {
  private readonly startedAt = Date.now();
  private readonly records: UsageStats[] = [];
  private readonly errorHashWindow: string[] = [];
  private readOnlyStreak = 0;

  constructor(private readonly limits: CircuitBreakerLimits) {}

  recordUsage(stats: UsageStats): void {
    this.records.push(stats);
  }

  recordToolOutcome(opts: { isError: boolean; errorText?: string; isWriteTool: boolean }): void {
    if (opts.isWriteTool) {
      this.readOnlyStreak = 0;
    } else {
      this.readOnlyStreak += 1;
    }

    if (opts.isError && opts.errorText) {
      const normalized = opts.errorText.trim().slice(0, 500);
      const hash = crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 12);
      this.errorHashWindow.push(hash);
      if (this.errorHashWindow.length > 10) this.errorHashWindow.shift();
    } else if (!opts.isError && opts.isWriteTool) {
      this.errorHashWindow.length = 0;
    }
  }

  get totalUsd(): number {
    return this.records.reduce((sum, r) => sum + r.estimatedUsd, 0);
  }

  get elapsedSec(): number {
    return (Date.now() - this.startedAt) / 1000;
  }

  get kvCacheSummary(): Record<ProviderId, { calls: number; inputTokens: number; cachedTokens: number; hitRate: number; usd: number }> {
    const base = (): { calls: number; inputTokens: number; cachedTokens: number; hitRate: number; usd: number } => ({
      calls: 0,
      inputTokens: 0,
      cachedTokens: 0,
      hitRate: 0,
      usd: 0,
    });
    const out: Record<ProviderId, ReturnType<typeof base>> = {
      deepseek: base(),
      glm: base(),
      kimi: base(),
    };
    for (const r of this.records) {
      const bucket = out[r.provider];
      bucket.calls += 1;
      bucket.inputTokens += r.inputTokens;
      bucket.cachedTokens += r.cachedInputTokens;
      bucket.usd += r.estimatedUsd;
    }
    for (const key of Object.keys(out) as ProviderId[]) {
      const b = out[key];
      b.hitRate = b.inputTokens > 0 ? b.cachedTokens / b.inputTokens : 0;
    }
    return out;
  }

  /**
   * Renders a compact, human-readable telemetry summary suitable for logs/CLI output.
   * Includes total USD, elapsed seconds, and per-provider calls + KV cache hit percentage
   * (only providers with calls > 0 are listed).
   */
  formatTelemetrySummary(): string {
    const lines: string[] = [
      `total_usd=$${this.totalUsd.toFixed(4)}`,
      `elapsed_sec=${this.elapsedSec.toFixed(1)}s`,
    ];
    const summary = this.kvCacheSummary;
    for (const provider of ["deepseek", "glm", "kimi"] as ProviderId[]) {
      const s = summary[provider];
      if (s.calls > 0) {
        lines.push(`  ${provider}: calls=${s.calls} kv_hit=${(s.hitRate * 100).toFixed(1)}%`);
      }
    }
    return lines.join("\n");
  }

  checkCircuitBreakers(): TripReason {
    if (this.totalUsd >= this.limits.maxUsdPerTask) {
      return {
        tripped: true,
        code: "BUDGET_EXCEEDED",
        detail: `Task cost $${this.totalUsd.toFixed(4)} reached cap $${this.limits.maxUsdPerTask.toFixed(2)}`,
      };
    }
    if (this.elapsedSec >= this.limits.maxWallClockSec) {
      return {
        tripped: true,
        code: "WALL_CLOCK_TIMEOUT",
        detail: `Elapsed ${this.elapsedSec.toFixed(1)}s reached limit ${this.limits.maxWallClockSec}s`,
      };
    }
    if (this.errorHashWindow.length >= this.limits.maxIdenticalErrorStreak) {
      const tail = this.errorHashWindow.slice(-this.limits.maxIdenticalErrorStreak);
      if (tail.every((h) => h === tail[0])) {
        return {
          tripped: true,
          code: "DOOM_LOOP_ERROR",
          detail: `Identical error hash (${tail[0]}) repeated ${this.limits.maxIdenticalErrorStreak} times`,
        };
      }
    }
    if (this.readOnlyStreak >= this.limits.maxReadOnlyStreak) {
      return {
        tripped: true,
        code: "DOOM_LOOP_READONLY",
        detail: `${this.readOnlyStreak} consecutive read-only steps without progress`,
      };
    }
    return { tripped: false };
  }

  resetDoomLoopCounters(): void {
    this.errorHashWindow.length = 0;
    this.readOnlyStreak = 0;
  }
}
