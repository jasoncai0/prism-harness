import type { CanonicalMessage, HandoffPacket, LaneRole, ProviderId } from "./ir.js";

export interface ContextOptions {
  /** Number of recent non-system messages to always keep unmasked */
  recentVerbatimCount?: number;
  /** Tool outputs larger than this char threshold get pointer-masked once older than recentVerbatimCount */
  maskThresholdChars?: number;
  /** Hysteresis high watermark: only trigger masking when approximateChars exceeds this */
  highWatermarkChars?: number;
  /** Hysteresis low watermark: stop masking once approximateChars drops below this */
  lowWatermarkChars?: number;
  /** Minimum turns between consecutive masking passes so KV Cache stays warm */
  maskCooldownTurns?: number;
}

/**
 * KV-Cache Friendly Context Manager (V0.2 Hysteresis Edition).
 *
 * Guarantees:
 * 1. Message[0] is a 100% immutable static system prefix (never contains timestamps or dynamic state).
 * 2. Pinned State Block (hard constraints & ruled-out hypotheses) is never lost during masking/reset.
 * 3. Hysteresis Observation Masking (high/low watermarks + turn cooldown) prevents per-turn prefix thrashing.
 * 4. Cancel-safe dangling tool_call healing + Context Poisoning checkpoint reset.
 */
export class LaneContext {
  private readonly staticSystemPrompt: string;
  private readonly pinnedConstraints: string[];
  private messages: CanonicalMessage[] = [];
  private readonly recentVerbatimCount: number;
  private readonly maskThresholdChars: number;
  private readonly highWatermarkChars: number;
  private readonly lowWatermarkChars: number;
  private readonly maskCooldownTurns: number;
  private lastMaskTurn = -999;
  private lastPruneTurn = -999;

  constructor(
    public readonly lane: LaneRole,
    public readonly provider: ProviderId,
    staticSystemPrompt: string,
    pinnedConstraints: string[] = [],
    opts: ContextOptions = {}
  ) {
    this.staticSystemPrompt = staticSystemPrompt;
    this.pinnedConstraints = [...pinnedConstraints];
    this.recentVerbatimCount = opts.recentVerbatimCount ?? 6;
    this.maskThresholdChars = opts.maskThresholdChars ?? 2500;
    this.highWatermarkChars = opts.highWatermarkChars ?? 90_000;
    this.lowWatermarkChars = opts.lowWatermarkChars ?? 45_000;
    this.maskCooldownTurns = opts.maskCooldownTurns ?? 5;

    this.messages.push({
      role: "system",
      content: this.buildImmutableSystemPrompt(),
      createdAt: 0,
    });
  }

  private buildImmutableSystemPrompt(): string {
    if (this.pinnedConstraints.length === 0) return this.staticSystemPrompt;
    const pinned = this.pinnedConstraints.map((c, i) => `${i + 1}. ${c}`).join("\n");
    return `${this.staticSystemPrompt}\n\n[PINNED_HARD_CONSTRAINTS - NEVER VIOLATE]\n${pinned}`;
  }

  append(msg: Omit<CanonicalMessage, "createdAt"> & { createdAt?: number }): void {
    this.messages.push({
      ...msg,
      createdAt: msg.createdAt ?? Date.now(),
    });
  }

  appendTailNotice(notice: string): void {
    this.append({
      role: "user",
      content: `[HARNESS_NOTICE]\n${notice}`,
    });
  }

  healDanglingToolCalls(): number {
    const answered = new Set<string>();
    for (const m of this.messages) {
      if (m.role === "tool" && m.toolCallId) answered.add(m.toolCallId);
    }

    let healed = 0;
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
        const missing = m.toolCalls.filter((tc) => !answered.has(tc.id));
        for (const tc of missing) {
          this.append({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({
              status: "cancelled_by_user",
              note: "Tool execution was interrupted before completion. Check workspace state before retrying.",
            }),
          });
          healed += 1;
        }
        break;
      }
      if (m.role === "user") break;
    }
    return healed;
  }

  /**
   * Hysteresis Observation Masking (fixes V0.1 P0 #2):
   * Only fires when approximateChars >= highWatermarkChars AND cooldown has elapsed,
   * masking oldest oversized observations down to lowWatermarkChars in one batch.
   */
  applyHysteresisMasking(currentTurn: number): number {
    if (this.approximateChars < this.highWatermarkChars) return 0;
    if (currentTurn - this.lastMaskTurn < this.maskCooldownTurns) return 0;

    const cutoff = Math.max(1, this.messages.length - this.recentVerbatimCount);
    let maskedCount = 0;
    for (let i = 1; i < cutoff; i++) {
      if (this.approximateChars <= this.lowWatermarkChars) break;
      const m = this.messages[i];
      if (m.role === "tool" && !m.masked && m.content.length > this.maskThresholdChars) {
        const lines = m.content.split("\n");
        const firstLine = lines[0]?.slice(0, 140) ?? "";
        const lastLine = lines[lines.length - 1]?.slice(0, 140) ?? "";
        m.content = `[OBSERVATION_MASKED tool=${m.toolName ?? "unknown"} original_chars=${m.content.length}]\nhead: ${firstLine}\ntail: ${lastLine}\n(Re-read or re-run if full details are needed.)`;
        m.masked = true;
        maskedCount += 1;
      }
    }
    if (maskedCount > 0) {
      this.lastMaskTurn = currentTurn;
    }
    return maskedCount;
  }

  /**
   * Semantic Superseded-Error Pruning (V0.8 #3):
   * When multiple failing run_shell outputs accumulate during long debug loops,
   * collapses older superseded shell error logs (> keepRecentRuns ago) into 1-line summaries
   * while NEVER touching source file reads or the latest shell runs.
   */
  pruneSupersededShellErrors(currentTurn: number, keepRecentRuns = 2): number {
    if (currentTurn - this.lastPruneTurn < Math.max(2, Math.floor(this.maskCooldownTurns / 2))) {
      return 0;
    }
    const failingShellIndices: number[] = [];
    for (let i = 1; i < this.messages.length; i++) {
      const m = this.messages[i];
      if (
        m.role === "tool" &&
        m.toolName === "run_shell" &&
        !m.masked &&
        m.content.length > 400 &&
        !/^exit_code=0\b/.test(m.content)
      ) {
        failingShellIndices.push(i);
      }
    }
    if (failingShellIndices.length <= keepRecentRuns) return 0;

    const toPrune = failingShellIndices.slice(0, failingShellIndices.length - keepRecentRuns);
    let pruned = 0;
    for (const idx of toPrune) {
      const m = this.messages[idx];
      const firstLine = m.content.split("\n").slice(0, 2).join(" | ").slice(0, 160);
      m.content = `[SUPERSEDED_SHELL_ERROR original_chars=${m.content.length}] ${firstLine} (superseded by newer run_shell output)`;
      m.masked = true;
      pruned += 1;
    }
    if (pruned > 0) {
      this.lastPruneTurn = currentTurn;
    }
    return pruned;
  }

  resetFromCheckpoint(packet: HandoffPacket, reason: string): void {
    const systemMsg = this.messages[0];
    this.messages = [systemMsg];
    this.append({
      role: "user",
      content: [
        `[CONTEXT_RESET reason="${reason}"]`,
        "Previous failed retry history was cleared to prevent anchoring bias.",
        "Resume cleanly from this verified HandoffPacket:",
        JSON.stringify(packet, null, 2),
      ].join("\n"),
    });
  }

  /** Restore persisted messages for `prism resume <sessionId>` while keeping immutable prefix */
  restoreMessages(saved: CanonicalMessage[]): void {
    if (saved.length === 0) return;
    this.messages = [this.messages[0], ...saved.filter((m) => m.role !== "system")];
  }

  getMessages(): CanonicalMessage[] {
    return this.messages;
  }

  get approximateChars(): number {
    return this.messages.reduce((sum, m) => sum + m.content.length, 0);
  }
}
