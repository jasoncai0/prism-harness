import type { CanonicalMessage, HandoffPacket, LaneRole, ProviderId } from "./ir.js";

export interface ContextOptions {
  /** Number of recent non-system messages to always keep unmasked */
  recentVerbatimCount?: number;
  /** Tool outputs larger than this char threshold get pointer-masked once older than recentVerbatimCount */
  maskThresholdChars?: number;
}

/**
 * KV-Cache Friendly Context Manager (D7 + Optimization 5 & 6).
 *
 * Guarantees:
 * 1. Message[0] is a 100% immutable static system prefix (never contains timestamps or dynamic state).
 * 2. Pinned State Block (hard constraints & ruled-out hypotheses) is never lost during masking/reset.
 * 3. Dynamic notices (external file edits, reminders) are strictly appended to the tail.
 * 4. Context Poisoning Reset discards failed retry noise and restarts cleanly from a HandoffPacket.
 */
export class LaneContext {
  private readonly staticSystemPrompt: string;
  private readonly pinnedConstraints: string[];
  private messages: CanonicalMessage[] = [];
  private readonly recentVerbatimCount: number;
  private readonly maskThresholdChars: number;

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

    // Immutable index-0 system message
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

  /**
   * Append volatile notice at the tail only (never mutate prefix).
   */
  appendTailNotice(notice: string): void {
    this.append({
      role: "user",
      content: `[HARNESS_NOTICE]\n${notice}`,
    });
  }

  /**
   * Cancel-safe state recovery: if the last assistant message had tool_calls without matching
   * tool_results (e.g. Ctrl+C / timeout), synthesize cancelled tool_result messages so the next
   * API call never fails with HTTP 400.
   */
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
   * Observation Masking: replaces old oversized tool outputs with compact pointer placeholders
   * while preserving recent turns verbatim. Call only when context budget requires pruning.
   */
  applyObservationMasking(): number {
    const cutoff = Math.max(1, this.messages.length - this.recentVerbatimCount);
    let maskedCount = 0;
    for (let i = 1; i < cutoff; i++) {
      const m = this.messages[i];
      if (m.role === "tool" && !m.masked && m.content.length > this.maskThresholdChars) {
        const firstLine = m.content.split("\n")[0]?.slice(0, 140) ?? "";
        const lastLine = m.content.split("\n").slice(-1)[0]?.slice(0, 140) ?? "";
        m.content = `[OBSERVATION_MASKED tool=${m.toolName ?? "unknown"} original_chars=${m.content.length}]\nhead: ${firstLine}\ntail: ${lastLine}\n(Re-read the file or re-run the tool if you need full details.)`;
        m.masked = true;
        maskedCount += 1;
      }
    }
    return maskedCount;
  }

  /**
   * Context Poisoning Breaker: intentionally drops stale failed retry history and restarts
   * from a clean structured HandoffPacket while retaining the immutable static prefix.
   */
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

  getMessages(): CanonicalMessage[] {
    return this.messages;
  }

  get approximateChars(): number {
    return this.messages.reduce((sum, m) => sum + m.content.length, 0);
  }
}
