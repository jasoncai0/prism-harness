import fs from "node:fs";
import path from "node:path";

export type SpanType = "trace" | "generation" | "thinking" | "tool" | "critic" | "harness" | "bug";
export type SpanLayer = "Orchestrator" | "Worker" | "Tool" | "Critic";
export type SpanStatus = "ok" | "warn" | "error";

export interface SpanTokens {
  input: number;
  cached: number;
  output: number;
}

export interface TraceSpan {
  id: string;
  parentId?: string;
  name: string;
  type: SpanType;
  layer: SpanLayer;
  startMs: number;
  endMs: number;
  durationMs: number;
  status: SpanStatus;
  provider?: string;
  model?: string;
  tokens?: SpanTokens;
  costUsd?: number;
  summary?: string;
  detail?: string;
  metadata?: Record<string, unknown>;
}

export interface TraceDocument {
  schemaVersion: "prism.trace.v1";
  traceId: string;
  taskId?: string;
  harness: string;
  startedAt: string;
  durationMs: number;
  status: SpanStatus;
  totalUsd: number;
  spans: TraceSpan[];
}

/**
 * Lightweight, Langfuse-compatible structured Span Tracer for Prism Harness (V0.4.4).
 * Records Orchestrator, Worker, Tool, and Critic spans with exact timestamps,
 * token/KV-cache metrics, and layer attribution for post-hoc root-cause analysis.
 */
export class TraceCollector {
  readonly traceId: string;
  readonly startedAtMs: number;
  private readonly spans: TraceSpan[] = [];
  private readonly openSpans = new Map<string, TraceSpan>();
  private seq = 0;

  constructor(
    readonly harness: string,
    readonly rootName: string,
    readonly taskId?: string
  ) {
    this.startedAtMs = Date.now();
    this.traceId = `tr_${this.startedAtMs}_${Math.random().toString(36).slice(2, 8)}`;
    this.startSpan({
      id: "root",
      name: rootName,
      type: "trace",
      layer: "Orchestrator",
    });
  }

  startSpan(opts: {
    id?: string;
    parentId?: string;
    name: string;
    type: SpanType;
    layer: SpanLayer;
    provider?: string;
    model?: string;
    summary?: string;
    detail?: string;
    metadata?: Record<string, unknown>;
  }): string {
    const id = opts.id ?? `sp_${++this.seq}`;
    const relStart = Math.max(0, Date.now() - this.startedAtMs);
    const span: TraceSpan = {
      id,
      parentId: opts.parentId ?? (id === "root" ? undefined : "root"),
      name: opts.name,
      type: opts.type,
      layer: opts.layer,
      startMs: relStart,
      endMs: relStart,
      durationMs: 0,
      status: "ok",
      provider: opts.provider,
      model: opts.model,
      summary: opts.summary,
      detail: opts.detail,
      metadata: opts.metadata,
    };
    this.spans.push(span);
    this.openSpans.set(id, span);
    return id;
  }

  endSpan(
    id: string,
    patch?: {
      status?: SpanStatus;
      tokens?: SpanTokens;
      costUsd?: number;
      summary?: string;
      detail?: string;
      durationMsOverride?: number;
      metadata?: Record<string, unknown>;
    }
  ): void {
    const span = this.openSpans.get(id);
    if (!span) return;
    const nowRel = Math.max(span.startMs, Date.now() - this.startedAtMs);
    span.endMs = patch?.durationMsOverride !== undefined ? span.startMs + patch.durationMsOverride : nowRel;
    span.durationMs = Math.max(0, span.endMs - span.startMs);
    if (patch?.status) span.status = patch.status;
    if (patch?.tokens) span.tokens = patch.tokens;
    if (patch?.costUsd !== undefined) span.costUsd = patch.costUsd;
    if (patch?.summary !== undefined) span.summary = patch.summary;
    if (patch?.detail !== undefined) span.detail = patch.detail;
    if (patch?.metadata) span.metadata = { ...(span.metadata ?? {}), ...patch.metadata };
    this.openSpans.delete(id);
  }

  addInstantSpan(opts: {
    parentId?: string;
    name: string;
    type: SpanType;
    layer: SpanLayer;
    status?: SpanStatus;
    summary?: string;
    detail?: string;
    metadata?: Record<string, unknown>;
  }): string {
    const id = this.startSpan(opts);
    this.endSpan(id, { status: opts.status ?? "ok", durationMsOverride: 1 });
    return id;
  }

  finalize(status: SpanStatus, totalUsd: number, summary?: string): TraceDocument {
    // Close any remaining open non-root spans defensively
    for (const id of [...this.openSpans.keys()]) {
      if (id !== "root") this.endSpan(id, { status: "warn" });
    }
    this.endSpan("root", { status, costUsd: totalUsd, summary });
    const root = this.spans[0];
    return {
      schemaVersion: "prism.trace.v1",
      traceId: this.traceId,
      taskId: this.taskId,
      harness: this.harness,
      startedAt: new Date(this.startedAtMs).toISOString(),
      durationMs: root?.durationMs ?? Math.max(0, Date.now() - this.startedAtMs),
      status,
      totalUsd,
      spans: this.spans,
    };
  }

  writeJson(filePath: string, doc: TraceDocument): string {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(doc, null, 2), "utf8");
    return filePath;
  }
}

/**
 * Normalizes `dsh headless --json` NDJSON events into the unified `prism.trace.v1` schema
 * so DSH and Prism traces can be diffed side-by-side in the same Langfuse-style viewer.
 */
export function buildDshTraceDocument(
  taskId: string,
  events: Array<Record<string, unknown>>,
  elapsedSec: number,
  passed: boolean
): TraceDocument {
  const totalMs = Math.max(1, Math.round(elapsedSec * 1000));
  const stepStarts = events.filter((e) => e.type === "status" && e.phase === "step_start").length || 1;
  const avgStepMs = Math.round(totalMs / stepStarts);

  const spans: TraceSpan[] = [
    {
      id: "root",
      name: `DSH_OFFICIAL · ${taskId}`,
      type: "trace",
      layer: "Orchestrator",
      startMs: 0,
      endMs: totalMs,
      durationMs: totalMs,
      status: passed ? "ok" : "error",
      summary: `${passed ? "PASS" : "FAIL"} in ${stepStarts} steps (${elapsedSec.toFixed(1)}s)`,
    },
  ];

  let curStepId = "root";
  let curStepStart = 0;
  let seq = 0;

  for (const e of events) {
    if (e.type === "status" && e.phase === "step_start") {
      const stepNum = Number(e.step ?? ++seq);
      curStepId = `dsh_step_${stepNum}`;
      curStepStart = Math.max(0, (stepNum - 1) * avgStepMs);
      spans.push({
        id: curStepId,
        parentId: "root",
        name: `Step ${stepNum} · deepseek-reasoner`,
        type: "generation",
        layer: "Worker",
        provider: "deepseek",
        model: "deepseek-reasoner",
        startMs: curStepStart,
        endMs: Math.min(totalMs, curStepStart + avgStepMs),
        durationMs: avgStepMs,
        status: "ok",
      });
    } else if (e.type === "thinking" && typeof e.text === "string" && e.text.length > 0) {
      spans.push({
        id: `dsh_think_${++seq}`,
        parentId: curStepId,
        name: `reasoning (${e.text.length} chars)`,
        type: "thinking",
        layer: "Worker",
        startMs: curStepStart,
        endMs: curStepStart + Math.round(avgStepMs * 0.6),
        durationMs: Math.round(avgStepMs * 0.6),
        status: "ok",
        summary: e.text.slice(0, 120).replace(/\n/g, " "),
        detail: e.text.slice(0, 4000),
      });
    } else if (e.type === "tool_call") {
      const toolName = String(e.tool ?? "unknown");
      spans.push({
        id: `dsh_tool_${++seq}`,
        parentId: curStepId,
        name: `tool:${toolName}`,
        type: "tool",
        layer: "Tool",
        startMs: curStepStart + Math.round(avgStepMs * 0.6),
        endMs: curStepStart + Math.round(avgStepMs * 0.9),
        durationMs: Math.round(avgStepMs * 0.3),
        status: "ok",
        summary: JSON.stringify(e.input ?? {}).slice(0, 120),
        detail: `INPUT:\n${JSON.stringify(e.input ?? {}, null, 2).slice(0, 2000)}`,
        metadata: { callId: e.callId },
      });
    } else if (e.type === "tool_result") {
      const match = [...spans].reverse().find((s) => s.type === "tool" && s.metadata?.callId === e.callId);
      const resStr = String(e.result ?? "");
      if (match) {
        if (/FAIL|Traceback|setup failed/i.test(resStr)) match.status = "warn";
        match.detail = `${match.detail ?? ""}\n\nRESULT (${String(e.status ?? "ok")}):\n${resStr.slice(0, 2000)}`;
      }
    } else if (e.type === "status" && e.phase === "step_end" && e.usage && typeof e.usage === "object") {
      const stepSpan = spans.find((s) => s.id === curStepId);
      const u = e.usage as Record<string, number>;
      if (stepSpan) {
        stepSpan.tokens = {
          input: u.inputTokens ?? 0,
          cached: u.cacheReadTokens ?? 0,
          output: u.outputTokens ?? 0,
        };
      }
    }
  }

  return {
    schemaVersion: "prism.trace.v1",
    traceId: `dsh_${Date.now()}_${taskId.replace(/\W+/g, "_")}`,
    taskId,
    harness: "DSH_OFFICIAL",
    startedAt: new Date().toISOString(),
    durationMs: totalMs,
    status: passed ? "ok" : "error",
    totalUsd: 0,
    spans,
  };
}
