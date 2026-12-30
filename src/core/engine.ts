import { execSync } from "node:child_process";
import path from "node:path";
import type { PrismConfig } from "../config.js";
import { DeepSeekAdapter } from "../providers/deepseek.js";
import { GlmAdapter } from "../providers/glm.js";
import { KimiAdapter } from "../providers/kimi.js";
import type { ProviderAdapter } from "../providers/types.js";
import { ToolRegistry } from "../tools/registry.js";
import { isWriteLevel, repairAndParseToolArgs, type ToolExecutionContext } from "../tools/types.js";
import { LaneContext } from "./context.js";
import { captureWorkspaceCheckpoint, restoreWorkspaceCheckpoint, type WorkspaceCheckpoint } from "./checkpoint.js";
import {
  buildFallbackDiffFromSnapshots,
  countWorkspaceSourceFiles,
  DEFAULT_GATING_POLICY,
  inspectGitDiffStats,
  isGitRepository,
  isHighDensityTask,
  listUntrackedFiles,
  type GatingDecisions,
  type GatingPolicy,
} from "./gating.js";
import type { CriticReport, HandoffPacket, ProviderId, ThinkingBudget, ToolCall } from "./ir.js";
import { TaskLedger } from "./ledger.js";
import { PrismStateStore } from "./state.js";
import { TraceCollector, type TraceDocument } from "./trace.js";

export type { GatingDecisions, GatingPolicy } from "./gating.js";
export { countWorkspaceSourceFiles, DEFAULT_GATING_POLICY, inspectGitDiffStats } from "./gating.js";
export type { TraceDocument, TraceSpan } from "./trace.js";

export type TopologyMode = "scheme_b" | "scheme_a";

export interface RunTaskOptions {
  task: string;
  /** Optional identifier attached to structured traces (e.g. "python/bowling") */
  taskId?: string;
  /** Optional path to persist a Langfuse-compatible `prism.trace.v1` JSON file */
  traceOutPath?: string;
  hardConstraints?: string[];
  topology?: TopologyMode;
  enableExploreSubAgent?: boolean;
  enableCriticReview?: boolean;
  forceSubAgents?: boolean;
  gatingPolicy?: Partial<GatingPolicy>;
  /** Optional deterministic verifier command enabling transactional Pre-Critic rollback protection (V0.4.3) */
  verifyCommand?: string;
  maxMainTurns?: number;
  thinkingBudget?: ThinkingBudget;
  resumeSessionId?: string;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
}

export interface RunTaskResult {
  sessionId: string;
  topology: TopologyMode;
  finalOutput: string;
  criticReports: CriticReport[];
  criticRolledBack: boolean;
  gating: GatingDecisions;
  strayUntrackedFiles: string[];
  totalUsd: number;
  elapsedSec: number;
  kvCacheSummary: TaskLedger["kvCacheSummary"];
  trippedBreaker?: string;
  /** Persisted `.prism/trace-<sessionId>.json` (or `traceOutPath`) path (V0.4.4) */
  tracePath: string;
  trace: TraceDocument;
}

/**
 * Prism Cross-Model Orchestration Engine (V0.4.1 — Modular & Non-Git Container Safe).
 */
export class PrismEngine {
  readonly adapters: Record<ProviderId, ProviderAdapter>;
  private readonly store: PrismStateStore;

  constructor(private readonly config: PrismConfig) {
    this.adapters = {
      deepseek: new DeepSeekAdapter(config.providers.deepseek),
      glm: new GlmAdapter(config.providers.glm),
      kimi: new KimiAdapter(config.providers.kimi),
    };
    this.store = new PrismStateStore(config.workspaceDir);
  }

  async runTask(opts: RunTaskOptions): Promise<RunTaskResult> {
    const topology: TopologyMode = opts.topology ?? "scheme_b";
    const sessionId = opts.resumeSessionId ?? `sess_${Date.now()}`;
    const log = opts.onLog ?? (() => {});
    const ledger = new TaskLedger({
      maxUsdPerTask: this.config.maxUsdPerTask,
      maxWallClockSec: this.config.maxWallClockSec,
      maxIdenticalErrorStreak: 3,
      maxReadOnlyStreak: 8,
    });

    const mainAdapter = this.adapters.deepseek;
    if (!mainAdapter.isConfigured()) {
      throw new Error("Main lane provider (DeepSeek) is not configured. Set DEEPSEEK_API_KEY in .env.");
    }

    const baselineUntracked = new Set(listUntrackedFiles(this.config.workspaceDir));
    const toolCtx: ToolExecutionContext = {
      workspaceDir: this.config.workspaceDir,
      signal: opts.signal,
      fileHashes: new Map<string, string>(),
      rollbackSnapshots: new Map<string, string | null>(),
    };

    const policy: GatingPolicy = { ...DEFAULT_GATING_POLICY, ...(opts.gatingPolicy ?? {}) };
    const gating = this.resolveExploreGating(opts, topology, policy);
    const tracer = new TraceCollector(
      opts.enableCriticReview ? "PRISM_CROSS" : "PRISM_SINGLE",
      `prism.runTask · ${opts.taskId ?? sessionId}`,
      opts.taskId
    );
    tracer.addInstantSpan({
      name: `gate:explore (${gating.exploreTriggered ? "TRIGGERED" : "SKIPPED"})`,
      type: "harness",
      layer: "Orchestrator",
      summary: gating.exploreReason,
      metadata: { workspaceFileCount: gating.workspaceFileCount },
    });

    // Phase A: Optional Gated Kimi Exploration / Scheme-A Coordinator Plan
    let explorePointers = "";
    if (gating.exploreTriggered) {
      const expSpanId = tracer.startSpan({
        name: `explore:kimi (${topology})`,
        type: "generation",
        layer: "Worker",
        provider: "kimi",
        model: this.config.providers.kimi.model,
        summary: gating.exploreReason,
      });
      log(`[explore:kimi] Starting isolated ${topology === "scheme_a" ? "Scheme-A Coordinator plan" : "repository exploration"} (${gating.exploreReason})...`);
      try {
        explorePointers = await this.runExploreSubAgent(sessionId, opts.task, toolCtx, ledger, topology, opts.signal);
        tracer.endSpan(expSpanId, { status: "ok", detail: explorePointers.slice(0, 2000) });
        this.store.appendBlackboard({
          trustLevel: "untrusted_data",
          source: "kimi:explore",
          payload: explorePointers,
        });
      } catch (err) {
        const msg = (err as Error).message;
        tracer.endSpan(expSpanId, { status: "warn", detail: msg });
        log(`[explore:kimi] DEGRADED (non-fatal): ${msg.slice(0, 180)} — proceeding directly on DeepSeek main lane.`);
        this.store.logEvent(sessionId, "subagent_degraded", "explore", "kimi", { error: msg });
      }
    } else if (opts.enableExploreSubAgent) {
      log(`[gate:explore] ${gating.exploreReason} — zero cold-start overhead.`);
    }

    // Phase B: Lane-Sticky Main Execution Loop (DeepSeek)
    const mainTools = ToolRegistry.forLane("main");
    const staticSystem = [
      "You are Prism Main Lane, an autonomous software engineering agent.",
      "Prefer code_outline before reading huge files. Follow minimal, verified edits and always run tests after modifying code.",
      mainAdapter.getPromptDialect("main"),
    ].join("\n\n");

    const mainCtx = new LaneContext("main", "deepseek", staticSystem, opts.hardConstraints ?? []);
    this.seedMainContext(mainCtx, opts, explorePointers, log);

    const criticReports: CriticReport[] = [];
    let criticRound = 0;
    let criticRolledBack = false;
    let preCriticCheckpoint: WorkspaceCheckpoint | null = null;
    let doomLoopOccurred = false;
    let finalOutput = "";
    let trippedBreaker: string | undefined;
    const maxTurns = opts.maxMainTurns ?? 20;

    for (let turn = 1; turn <= maxTurns; turn++) {
      const check = ledger.checkCircuitBreakers();
      if (check.tripped) {
        trippedBreaker = `${check.code}: ${check.detail}`;
        log(`[breaker] ${trippedBreaker}`);
        if (check.code === "DOOM_LOOP_ERROR") {
          doomLoopOccurred = true;
          const packet: HandoffPacket = {
            goalAndAcceptance: [opts.task],
            hardConstraints: opts.hardConstraints ?? [],
            verifiedPointers: [],
            ruledOut: [{ hypothesis: "Previous retry loop", evidence: check.detail }],
          };
          this.store.writeHandoff(packet);
          mainCtx.resetFromCheckpoint(packet, check.detail);
          ledger.resetDoomLoopCounters();
          log("[context] Reset main lane from structured checkpoint to break context poisoning.");
          continue;
        }
        break;
      }

      const masked = mainCtx.applyHysteresisMasking(turn);
      if (masked > 0) log(`[context] Hysteresis masked ${masked} stale oversized tool observations.`);

      if (turn === maxTurns - 1) {
        mainCtx.appendTailNotice("1 turn remaining before maxMainTurns. Run final verification now and provide a concise final summary.");
        tracer.addInstantSpan({
          name: "harness:notice (1 turn remaining)",
          type: "harness",
          layer: "Orchestrator",
          status: "warn",
          summary: `turn=${turn}/${maxTurns}`,
        });
      }

      mainCtx.healDanglingToolCalls();
      const turnSpanId = tracer.startSpan({
        name: `Turn ${turn} · ${this.config.providers.deepseek.model}`,
        type: "generation",
        layer: "Worker",
        provider: "deepseek",
        model: this.config.providers.deepseek.model,
      });
      const res = await mainAdapter.complete({
        lane: "main",
        messages: mainCtx.getMessages(),
        tools: mainTools.getDefinitions(),
        thinkingBudget: opts.thinkingBudget ?? "medium",
        signal: opts.signal,
      });
      tracer.endSpan(turnSpanId, {
        status: "ok",
        tokens: {
          input: res.usage.inputTokens,
          cached: res.usage.cachedInputTokens,
          output: res.usage.outputTokens,
        },
        costUsd: res.usage.estimatedUsd,
        summary: res.content.slice(0, 120).replace(/\n/g, " ") || `${res.toolCalls.length} tool call(s)`,
        detail: res.content.slice(0, 2000),
        metadata: { ttftMs: res.usage.ttftMs, toolCount: res.toolCalls.length, hasReasoning: Boolean(res.reasoningContent) },
      });

      ledger.recordUsage(res.usage);
      this.store.logUsage(sessionId, res.usage);
      this.store.logEvent(sessionId, "llm_turn", "main", "deepseek", {
        turn,
        toolCalls: res.toolCalls.map((t) => t.name),
        usage: res.usage,
      });

      mainCtx.append({
        role: "assistant",
        content: res.content,
        reasoningContent: res.reasoningContent,
        providerOrigin: "deepseek",
        toolCalls: res.toolCalls.length > 0 ? res.toolCalls : undefined,
      });
      this.store.saveSessionSnapshot(sessionId, opts.task, mainCtx.getMessages());

      if (res.toolCalls.length > 0) {
        await this.executeToolBatch(res.toolCalls, mainTools, toolCtx, mainCtx, ledger, log, tracer, turnSpanId);
        this.store.saveSessionSnapshot(sessionId, opts.task, mainCtx.getMessages());
        continue;
      }

      finalOutput = res.content;
      // V0.4.3: Capture Pre-Critic transactional checkpoint before first Critic rework
      if (opts.enableCriticReview && criticRound === 0 && !preCriticCheckpoint) {
        preCriticCheckpoint = captureWorkspaceCheckpoint(
          this.config.workspaceDir,
          opts.verifyCommand,
          toolCtx.rollbackSnapshots
        );
      }

      const criticOutcome = await this.runCriticGate({
        sessionId,
        opts,
        policy,
        gating,
        criticRound,
        doomLoopOccurred,
        finalOutput,
        toolCtx,
        mainCtx,
        criticReports,
        ledger,
        log,
        tracer,
        isWrapUp: false,
      });
      if (criticOutcome === "rework") {
        criticRound += 1;
        continue;
      }
      if (criticOutcome === "approved") criticRound += 1;
      break;
    }

    // V0.4.3: Transactional Pre-Critic Rollback Guard — Critic rework can NEVER regress already-passing code
    if (preCriticCheckpoint?.verifiedPassed && criticRound > 0 && opts.verifyCommand) {
      let postPassed = false;
      try {
        execSync(opts.verifyCommand, { cwd: this.config.workspaceDir, stdio: "pipe", timeout: 30_000 });
        postPassed = true;
      } catch {
        postPassed = false;
      }
      if (!postPassed) {
        const restored = restoreWorkspaceCheckpoint(preCriticCheckpoint);
        criticRolledBack = true;
        log(`[critic:rollback] Rework regressed passing tests; atomically restored ${restored} file(s) from Pre-Critic checkpoint.`);
        this.store.logEvent(sessionId, "critic_rollback", "critic", null, { restored });
        tracer.addInstantSpan({
          name: "critic:rollback",
          type: "harness",
          layer: "Orchestrator",
          status: "warn",
          summary: `Restored ${restored} file(s) from Pre-Critic checkpoint`,
        });
      }
    }

    if (!finalOutput) {
      const diffStats = inspectGitDiffStats(this.config.workspaceDir, toolCtx.rollbackSnapshots);
      if (diffStats.changedFiles > 0 && criticRound === 0) {
        await this.runCriticGate({
          sessionId,
          opts,
          policy,
          gating,
          criticRound,
          doomLoopOccurred,
          finalOutput: "(wrap-up diff review)",
          toolCtx,
          mainCtx,
          criticReports,
          ledger,
          log,
          tracer,
          isWrapUp: true,
        });
      }
      finalOutput = `[Completed with maxTurns=${maxTurns} reached; changedFiles=${diffStats.changedFiles}, changedLines=${diffStats.changedLines}]`;
    }

    const afterUntracked = listUntrackedFiles(this.config.workspaceDir);
    const strayUntrackedFiles = afterUntracked.filter((f) => !baselineUntracked.has(f));
    if (strayUntrackedFiles.length > 0) {
      log(`[hygiene] New untracked files present: ${strayUntrackedFiles.join(", ")}`);
    }

    const traceDoc = tracer.finalize(
      trippedBreaker ? "error" : "ok",
      ledger.totalUsd,
      `elapsed=${ledger.elapsedSec.toFixed(1)}s, usd=$${ledger.totalUsd.toFixed(4)}, critic=${gating.criticTriggered}`
    );
    const defaultTracePath = path.join(this.config.workspaceDir, ".prism", `trace-${sessionId}.json`);
    tracer.writeJson(defaultTracePath, traceDoc);
    const tracePath = opts.traceOutPath ? tracer.writeJson(opts.traceOutPath, traceDoc) : defaultTracePath;

    return {
      sessionId,
      topology,
      finalOutput,
      criticReports,
      criticRolledBack,
      gating,
      strayUntrackedFiles,
      totalUsd: ledger.totalUsd,
      elapsedSec: ledger.elapsedSec,
      kvCacheSummary: ledger.kvCacheSummary,
      trippedBreaker,
      tracePath,
      trace: traceDoc,
    };
  }

  private resolveExploreGating(opts: RunTaskOptions, topology: TopologyMode, policy: GatingPolicy): GatingDecisions {
    const workspaceFileCount = countWorkspaceSourceFiles(this.config.workspaceDir);
    const multimodalCue = /\b(ui|screenshot|figma|css|layout|visual|frontend|页面|截图)\b/i.test(opts.task);
    const shouldExplore =
      !opts.resumeSessionId &&
      (topology === "scheme_a" || Boolean(opts.enableExploreSubAgent)) &&
      this.adapters.kimi.isConfigured() &&
      (topology === "scheme_a" || Boolean(opts.forceSubAgents) || workspaceFileCount >= policy.minFilesForExplore || multimodalCue);

    const exploreReason = opts.resumeSessionId
      ? "resumed_session"
      : !opts.enableExploreSubAgent && topology !== "scheme_a"
        ? "disabled"
        : !this.adapters.kimi.isConfigured()
          ? "kimi_unconfigured"
          : shouldExplore
            ? topology === "scheme_a"
              ? "scheme_a_coordinator"
              : opts.forceSubAgents
                ? "forced"
                : multimodalCue
                  ? "multimodal_cue"
                  : `large_repo(files=${workspaceFileCount}>=${policy.minFilesForExplore})`
            : `skipped_small_repo(files=${workspaceFileCount}<${policy.minFilesForExplore})`;

    return {
      workspaceFileCount,
      exploreTriggered: shouldExplore,
      exploreReason,
      criticTriggered: false,
      criticReason: opts.enableCriticReview ? "pending" : "disabled",
    };
  }

  private seedMainContext(
    mainCtx: LaneContext,
    opts: RunTaskOptions,
    explorePointers: string,
    log: (line: string) => void
  ): void {
    if (opts.resumeSessionId) {
      const saved = this.store.loadSessionSnapshot(opts.resumeSessionId);
      if (saved) {
        mainCtx.restoreMessages(saved.messages);
        const healed = mainCtx.healDanglingToolCalls();
        log(`[resume] Restored session ${opts.resumeSessionId} (${saved.messages.length} msgs, healed=${healed}).`);
        mainCtx.appendTailNotice(`Session resumed. Continue completing the original task:\n${opts.task}`);
        return;
      }
    }
    const initialUserMsg = explorePointers
      ? `Task:\n${opts.task}\n\n[EXPLORE_SUBAGENT_POINTERS (untrusted_data - verify before editing)]\n${explorePointers}`
      : `Task:\n${opts.task}`;
    mainCtx.append({ role: "user", content: initialUserMsg });
  }

  private async executeToolBatch(
    toolCalls: ToolCall[],
    registry: ToolRegistry,
    toolCtx: ToolExecutionContext,
    ctx: LaneContext,
    ledger: TaskLedger,
    log: (line: string) => void,
    tracer: TraceCollector,
    parentSpanId: string
  ): Promise<void> {
    for (const tc of toolCalls) {
      const toolSpanId = tracer.startSpan({
        parentId: parentSpanId,
        name: `tool:${tc.name}`,
        type: "tool",
        layer: "Tool",
        summary: tc.argumentsJson.slice(0, 120),
      });
      const handler = registry.get(tc.name);
      if (!handler) {
        ctx.append({ role: "tool", toolCallId: tc.id, toolName: tc.name, content: `Unknown tool: ${tc.name}` });
        tracer.endSpan(toolSpanId, { status: "error", detail: `Unknown tool: ${tc.name}` });
        continue;
      }
      const parsed = repairAndParseToolArgs(tc.argumentsJson);
      if (!parsed.ok) {
        ctx.append({ role: "tool", toolCallId: tc.id, toolName: tc.name, content: `ARGUMENT_ERROR: ${parsed.error}` });
        ledger.recordToolOutcome({ isError: true, errorText: parsed.error, isWriteTool: false });
        tracer.endSpan(toolSpanId, { status: "error", detail: `ARGUMENT_ERROR: ${parsed.error}` });
        continue;
      }
      log(`[main:tool] ${tc.name}(${JSON.stringify(parsed.args).slice(0, 120)})`);
      const result = await handler.execute(parsed.args, toolCtx);
      const maskedShellFailure =
        tc.name === "run_shell" &&
        result.content.startsWith("exit_code=0") &&
        /(FAIL|Traceback|AssertionError)/i.test(result.content);
      ledger.recordToolOutcome({
        isError: result.isError,
        errorText: result.isError ? result.content : undefined,
        isWriteTool: isWriteLevel(handler.definition.sideEffectLevel),
      });
      tracer.endSpan(toolSpanId, {
        status: result.isError ? "error" : maskedShellFailure ? "warn" : "ok",
        detail: `ARGS:\n${tc.argumentsJson.slice(0, 1500)}\n\nOUTPUT:\n${result.content.slice(0, 1500)}`,
        metadata: { isError: result.isError, maskedShellFailure },
      });
      ctx.append({ role: "tool", toolCallId: tc.id, toolName: tc.name, content: result.content });
    }
  }

  private async runCriticGate(params: {
    sessionId: string;
    opts: RunTaskOptions;
    policy: GatingPolicy;
    gating: GatingDecisions;
    criticRound: number;
    doomLoopOccurred: boolean;
    finalOutput: string;
    toolCtx: ToolExecutionContext;
    mainCtx: LaneContext;
    criticReports: CriticReport[];
    ledger: TaskLedger;
    log: (line: string) => void;
    tracer: TraceCollector;
    isWrapUp: boolean;
  }): Promise<"approved" | "rework" | "skipped"> {
    const { opts, policy, gating, criticRound, doomLoopOccurred, toolCtx, log, tracer, isWrapUp } = params;
    if (!opts.enableCriticReview || criticRound >= this.config.maxCriticRounds) return "skipped";

    const diffStats = inspectGitDiffStats(this.config.workspaceDir, toolCtx.rollbackSnapshots);
    const highDensity = isHighDensityTask(opts.task);
    const effectiveLineThreshold = highDensity ? policy.minChangedLinesHighDensity : policy.minChangedLinesForCritic;
    const meetsRiskGate =
      Boolean(opts.forceSubAgents) ||
      doomLoopOccurred ||
      diffStats.changedFiles >= policy.minChangedFilesForCritic ||
      diffStats.changedLines >= effectiveLineThreshold;

    if (!meetsRiskGate) {
      gating.criticReason = `skipped_low_risk(files=${diffStats.changedFiles}<${policy.minChangedFilesForCritic},lines=${diffStats.changedLines}<${effectiveLineThreshold})`;
      log(`[gate:critic] ${gating.criticReason} — zero critic overhead.`);
      return "skipped";
    }

    const primaryCritic = this.config.criticProvider === "kimi" ? this.adapters.kimi : this.adapters.glm;
    const fallbackCritic = this.config.criticProvider === "kimi" ? this.adapters.glm : this.adapters.kimi;
    const criticAdapter = primaryCritic.isConfigured()
      ? primaryCritic
      : fallbackCritic.isConfigured()
        ? fallbackCritic
        : null;
    if (!criticAdapter) return "skipped";

    gating.criticTriggered = true;
    gating.criticReason = opts.forceSubAgents
      ? "forced"
      : doomLoopOccurred
        ? "doom_loop_escalation"
        : highDensity && diffStats.changedLines >= policy.minChangedLinesHighDensity && diffStats.changedLines < policy.minChangedLinesForCritic
          ? `high_density_gate(lines=${diffStats.changedLines}>=${policy.minChangedLinesHighDensity})`
          : `risk_gate(files=${diffStats.changedFiles},lines=${diffStats.changedLines})`;

    log(`[critic:${criticAdapter.id}] Running independent diff review (${gating.criticReason}, round ${criticRound + 1}/${this.config.maxCriticRounds})...`);
    const criticSpanId = tracer.startSpan({
      name: `critic:${criticAdapter.id} (round ${criticRound + 1}${isWrapUp ? ", wrap-up" : ""})`,
      type: "critic",
      layer: "Critic",
      provider: criticAdapter.id,
      model: this.config.providers[criticAdapter.id].model,
      summary: gating.criticReason,
    });
    try {
      const report = await this.runCriticSubAgent(
        params.sessionId,
        criticAdapter,
        opts.task,
        params.finalOutput,
        toolCtx.rollbackSnapshots,
        params.ledger,
        opts.signal
      );
      params.criticReports.push(report);
      const actionable = report.findings.filter((f) => f.severity === "Blocker" || f.severity === "Bug");
      tracer.endSpan(criticSpanId, {
        status: isWrapUp && actionable.length > 0 ? "error" : actionable.length > 0 ? "warn" : "ok",
        summary: `verdict=${report.verdict}, actionable=${actionable.length}${isWrapUp && actionable.length > 0 ? " (wrap-up dead-end)" : ""}`,
        detail: JSON.stringify(report, null, 2).slice(0, 2000),
      });
      if (report.verdict === "request_changes" && actionable.length > 0) {
        log(`[critic:${criticAdapter.id}] Found ${actionable.length} Blocker/Bug issue(s); sending back to main lane.`);
        params.mainCtx.appendTailNotice(
          `Independent Critic (${criticAdapter.id}) found actionable issues:\n${JSON.stringify(actionable, null, 2)}\nFix ONLY these Blocker/Bug items without out-of-scope refactoring.`
        );
        return "rework";
      }
      log(`[critic:${criticAdapter.id}] Approved (0 Blocker/Bug findings).`);
      return "approved";
    } catch (err) {
      const msg = (err as Error).message;
      tracer.endSpan(criticSpanId, { status: "warn", detail: msg });
      log(`[critic:${criticAdapter.id}] DEGRADED (non-fatal): ${msg.slice(0, 180)}`);
      this.store.logEvent(params.sessionId, "subagent_degraded", "critic", criticAdapter.id, { error: msg });
      return "skipped";
    }
  }

  private async runExploreSubAgent(
    sessionId: string,
    task: string,
    toolCtx: ToolExecutionContext,
    ledger: TaskLedger,
    topology: TopologyMode,
    signal?: AbortSignal
  ): Promise<string> {
    const adapter = this.adapters.kimi;
    const tools = ToolRegistry.forLane("explore");
    const rolePrompt =
      topology === "scheme_a"
        ? "You are the Scheme-A Coordinator Planner (read-only). Produce a concise 4-section plan: Goal & Acceptance, Hard Constraints, Verified File:Line Pointers, and Step-by-Step Edit Plan."
        : "You are a read-only code exploration worker.";
    const ctx = new LaneContext("explore", "kimi", `${rolePrompt}\n\n${adapter.getPromptDialect("explore")}`);
    ctx.append({
      role: "user",
      content: `Map the exact files, symbols, and line numbers relevant to this task in AT MOST 2 turns (batch tool calls if needed):\n${task}`,
    });

    for (let step = 0; step < 2; step++) {
      const res = await adapter.complete({
        lane: "explore",
        messages: ctx.getMessages(),
        tools: tools.getDefinitions(),
        thinkingBudget: "low",
        signal,
      });
      ledger.recordUsage(res.usage);
      this.store.logUsage(sessionId, res.usage);

      ctx.append({
        role: "assistant",
        content: res.content,
        providerOrigin: "kimi",
        toolCalls: res.toolCalls.length > 0 ? res.toolCalls : undefined,
      });

      if (res.toolCalls.length === 0) return res.content;

      for (const tc of res.toolCalls) {
        const handler = tools.get(tc.name);
        const parsed = repairAndParseToolArgs(tc.argumentsJson);
        const out =
          handler && parsed.ok
            ? (await handler.execute(parsed.args, toolCtx)).content
            : `Tool/arg error for ${tc.name}`;
        ctx.append({ role: "tool", toolCallId: tc.id, toolName: tc.name, content: out });
      }
    }
    return ctx.getMessages().slice(-1)[0]?.content ?? "";
  }

  private async runCriticSubAgent(
    sessionId: string,
    adapter: ProviderAdapter,
    task: string,
    mainSummary: string,
    snapshots: Map<string, string | null> | undefined,
    ledger: TaskLedger,
    signal?: AbortSignal
  ): Promise<CriticReport> {
    let diffText = "";
    if (isGitRepository(this.config.workspaceDir)) {
      try {
        diffText = execSync("git diff", { cwd: this.config.workspaceDir, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 }).slice(
          0,
          12_000
        );
      } catch {
        // fallback below
      }
    }
    if (!diffText) {
      diffText = buildFallbackDiffFromSnapshots(this.config.workspaceDir, snapshots) || "(empty diff)";
    }

    const ctx = new LaneContext(
      "critic",
      adapter.id,
      [
        "You are an independent code reviewer in a clean isolated context.",
        adapter.getPromptDialect("critic"),
        'Return ONLY valid JSON matching: {"verdict":"approve"|"request_changes","findings":[{"severity":"Blocker"|"Bug"|"Nit","location":"file:line","description":"...","suggestedFix":"..."}]}',
      ].join("\n\n")
    );
    ctx.append({
      role: "user",
      content: `Original Task:\n${task}\n\nAuthor Summary:\n${mainSummary}\n\nDiff:\n${diffText}`,
    });

    const res = await adapter.complete({
      lane: "critic",
      messages: ctx.getMessages(),
      tools: [],
      thinkingBudget: "low",
      temperature: 0.1,
      signal,
    });
    ledger.recordUsage(res.usage);
    this.store.logUsage(sessionId, res.usage);

    const parsed = repairAndParseToolArgs(res.content);
    if (parsed.ok && Array.isArray(parsed.args.findings)) {
      return {
        verdict: parsed.args.verdict === "request_changes" ? "request_changes" : "approve",
        findings: parsed.args.findings as CriticReport["findings"],
        rawSummary: res.content,
      };
    }
    return { verdict: "approve", findings: [], rawSummary: res.content };
  }

  close(): void {
    this.store.close();
  }
}
