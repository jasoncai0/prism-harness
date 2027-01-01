import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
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
import { hasZeroTestsExecuted, runAdversarialTestAudit } from "./adversarial-test.js";
import {
  buildFallbackDiffFromSnapshots,
  compactDiffForCritic,
  countWorkspaceSourceFiles,
  DEFAULT_GATING_POLICY,
  inspectGitDiffStats,
  isGitRepository,
  isHighDensityTask,
  listUntrackedFiles,
  shouldUseReasonerEntry,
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

/**
 * Deterministically prefetches verified code slices from Explore sub-agent `path:line` pointers (V0.8 #6)
 * and seeds `fileHashes` so the Main Lane can edit immediately on Turn 1 without redundant read_file turns.
 */
export function prefetchExploreSnippets(
  workspaceDir: string,
  exploreText: string,
  fileHashes?: Map<string, string>,
  maxSlices = 4,
  windowLines = 30
): string {
  if (!exploreText.trim()) return "";
  const seen = new Set<string>();
  const slices: string[] = [];
  const regex = /\b([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8}):(\d+)(?:-(\d+))?\b/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(exploreText)) !== null && slices.length < maxSlices) {
    const rel = m[1];
    const startNum = Math.max(1, Number(m[2]));
    const endNum = m[3] ? Number(m[3]) : startNum + windowLines - 1;
    const key = `${rel}:${startNum}`;
    if (seen.has(key)) continue;
    const abs = path.resolve(workspaceDir, rel);
    if (!abs.startsWith(path.resolve(workspaceDir)) || !fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 256 * 1024) continue;
      const raw = fs.readFileSync(abs, "utf8");
      if (fileHashes && !fileHashes.has(abs)) {
        fileHashes.set(abs, crypto.createHash("sha256").update(raw).digest("hex"));
      }
      const lines = raw.split("\n");
      const from = Math.max(1, startNum - 2);
      const to = Math.min(lines.length, Math.max(from + 5, Math.min(endNum, from + windowLines)));
      const numbered = lines.slice(from - 1, to).map((line, i) => `${from + i}: ${line}`).join("\n");
      slices.push(`--- ${rel} (lines ${from}-${to} of ${lines.length}) ---\n${numbered}`);
      seen.add(key);
    } catch {
      // skip unreadable file
    }
  }
  return slices.join("\n\n");
}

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
  /** Optional deterministic verifier command enabling transactional Pre-Critic rollback & escalate-on-fail (V0.4.3+) */
  verifyCommand?: string;
  /** Auto-escalate main lane to deepseek-reasoner on repeated shell failures or failed verification (default true, V0.5) */
  enableAdaptiveReasoner?: boolean;
  /** V0.6 P0 #1: Run heterogeneous adversarial self-test generation (GLM writes spec-driven tests executed by compiler) */
  enableAdversarialTests?: boolean;
  /** V0.6 P0 #2: Reject exit_code=0 when 0 tests actually executed (prevents Hidden-Test false-green exits) */
  requireNonZeroTests?: boolean;
  /** V0.6 P1: Enable Dual-Entry Routing (high-complexity tasks start Turn 1 directly on deepseek-reasoner) */
  enableDualEntry?: boolean;
  /** V0.8.2: Optional shell command regexes blocked unconditionally (e.g. workspace boundary in evals) */
  blockedShellPatterns?: RegExp[];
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
  reasonerEscalated: boolean;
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
      maxReadOnlyStreak: 24,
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
      blockedCommandPatterns: opts.blockedShellPatterns,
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
    // Keep staticSystem 100% invariant across tasks/workspaces to preserve 90%+ cross-task KV Cache hits.
    const mainTools = ToolRegistry.forLane("main");
    const staticSystem = [
      "You are Prism Main Lane, an autonomous software engineering agent.",
      "Prefer code_outline before reading huge files. Read small files (<300 lines) in a single read_file call rather than tiny chunks. Follow minimal, verified edits, always run tests after modifying code, write any self-tests inside #[cfg(test)] mod self_tests in the solution file rather than stray tests/selftest.rs files, and stop immediately once all tests pass without unnecessary rewrites.",
      mainAdapter.getPromptDialect("main"),
    ].join("\n\n");

    const mainCtx = new LaneContext("main", "deepseek", staticSystem, opts.hardConstraints ?? []);
    const prefetchedSlices = explorePointers
      ? prefetchExploreSnippets(this.config.workspaceDir, explorePointers, toolCtx.fileHashes)
      : "";
    this.seedMainContext(mainCtx, opts, explorePointers, prefetchedSlices, log);

    const criticReports: CriticReport[] = [];
    let criticRound = 0;
    let criticRolledBack = false;
    let preCriticCheckpoint: WorkspaceCheckpoint | null = null;
    let doomLoopOccurred = false;
    let finalOutput = "";
    let trippedBreaker: string | undefined;
    const maxTurns = opts.maxMainTurns ?? 20;
    let turnBudget = maxTurns;
    const allowAdaptiveReasoner = opts.enableAdaptiveReasoner !== false;
    let activeThinkingBudget: ThinkingBudget = opts.thinkingBudget ?? "medium";
    let reasonerEscalated = false;
    if (opts.enableDualEntry && activeThinkingBudget !== "high") {
      const entry = shouldUseReasonerEntry(opts.task, this.config.workspaceDir);
      if (entry.useReasoner) {
        activeThinkingBudget = "high";
        reasonerEscalated = true;
        log(`[dual_entry] Starting Turn 1 directly on deepseek-reasoner (${entry.reason}).`);
        tracer.addInstantSpan({
          name: "dual_entry:deepseek-reasoner",
          type: "harness",
          layer: "Orchestrator",
          status: "ok",
          summary: entry.reason,
        });
      }
    }
    let verifyRescueUsed = false;
    let wrapUpEscapeUsed = false;
    let adversarialAuditUsed = false;
    let stuckCoachInjected = false;
    let consecutiveShellFailures = 0;
    let consecutiveWriteTurnsWithoutShell = 0;
    let lastShellSummary = "";

    for (let turn = 1; turn <= turnBudget; turn++) {
      const check = ledger.checkCircuitBreakers();
      if (check.tripped) {
        trippedBreaker = `${check.code}: ${check.detail}`;
        log(`[breaker] ${trippedBreaker}`);
        if (check.code === "DOOM_LOOP_ERROR") {
          doomLoopOccurred = true;
          if (allowAdaptiveReasoner && !reasonerEscalated) {
            activeThinkingBudget = "high";
            reasonerEscalated = true;
            log("[escalate:reasoner] Doom-loop detected — escalating main lane to deepseek-reasoner.");
            tracer.addInstantSpan({
              name: "escalate:deepseek-reasoner (doom_loop)",
              type: "harness",
              layer: "Orchestrator",
              status: "warn",
              summary: check.detail,
            });
          }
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
      const prunedErrs = mainCtx.pruneSupersededShellErrors(turn);
      if (prunedErrs > 0) log(`[context] Pruned ${prunedErrs} superseded failing run_shell output(s).`);

      if (turn === turnBudget - 1) {
        mainCtx.appendTailNotice("1 turn remaining before maxMainTurns. Run final verification now and provide a concise final summary.");
        tracer.addInstantSpan({
          name: "harness:notice (1 turn remaining)",
          type: "harness",
          layer: "Orchestrator",
          status: "warn",
          summary: `turn=${turn}/${turnBudget}`,
        });
      }

      // V0.8.3: Long-Horizon Non-Convergence Escalation — cap at turn 10 so raising maxMainTurns preserves timely R1 escalation
      const longHorizonTurn = Math.min(10, Math.max(8, Math.floor(maxTurns * 0.55)));
      if (allowAdaptiveReasoner && !reasonerEscalated && turn >= longHorizonTurn) {
        activeThinkingBudget = "high";
        reasonerEscalated = true;
        log(`[escalate:reasoner] Long-horizon task (turn=${turn}/${maxTurns}) — escalating main lane to deepseek-reasoner.`);
        tracer.addInstantSpan({
          name: "escalate:deepseek-reasoner (long_horizon)",
          type: "harness",
          layer: "Orchestrator",
          status: "warn",
          summary: `turn=${turn}/${maxTurns}`,
        });
      }

      mainCtx.healDanglingToolCalls();
      const usingReasoner = activeThinkingBudget === "high" && Boolean(this.config.providers.deepseek.reasonerModel);
      const activeModel = usingReasoner
        ? (this.config.providers.deepseek.reasonerModel as string)
        : this.config.providers.deepseek.model;
      const turnSpanId = tracer.startSpan({
        name: `Turn ${turn} · ${activeModel}`,
        type: "generation",
        layer: "Worker",
        provider: "deepseek",
        model: activeModel,
      });
      const res = await mainAdapter.complete({
        lane: "main",
        messages: mainCtx.getMessages(),
        tools: mainTools.getDefinitions(),
        thinkingBudget: activeThinkingBudget,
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
        model: activeModel,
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
        const batchStats = await this.executeToolBatch(
          res.toolCalls,
          mainTools,
          toolCtx,
          mainCtx,
          ledger,
          log,
          tracer,
          turnSpanId
        );
        this.store.saveSessionSnapshot(sessionId, opts.task, mainCtx.getMessages());
        if (batchStats.lastShellOutput) {
          lastShellSummary = batchStats.lastShellOutput.slice(0, 800);
        }
        if (batchStats.shellRan) {
          consecutiveWriteTurnsWithoutShell = 0;
        } else if (batchStats.writeRan) {
          consecutiveWriteTurnsWithoutShell += 1;
          if (consecutiveWriteTurnsWithoutShell >= 3) {
            consecutiveWriteTurnsWithoutShell = 0;
            mainCtx.appendTailNotice(
              "You have modified files for 3 consecutive turns without running verification. Run your compile/test command via run_shell now before making further edits."
            );
            tracer.addInstantSpan({
              name: "harness:write_without_verify_guard",
              type: "harness",
              layer: "Orchestrator",
              status: "warn",
              summary: "3 consecutive write turns without run_shell",
            });
          }
        }
        if (batchStats.shellFailed) {
          consecutiveShellFailures += 1;
          if (consecutiveShellFailures >= 2 && !stuckCoachInjected) {
            stuckCoachInjected = true;
            mainCtx.appendTailNotice(
              "2 consecutive test/shell runs failed. Stop trial-and-error edits: read the relevant file in full if needed, explicitly state the exact root cause in 1–2 sentences (e.g. recursion cycle, edge-case condition), then apply one clean fix and re-run the test without truncating the error head."
            );
            tracer.addInstantSpan({
              name: "harness:stuck_coach (2 shell fails)",
              type: "harness",
              layer: "Orchestrator",
              status: "warn",
              summary: `consecutiveShellFailures=${consecutiveShellFailures}`,
            });
          }
          if (allowAdaptiveReasoner && !reasonerEscalated && consecutiveShellFailures >= 2) {
            activeThinkingBudget = "high";
            reasonerEscalated = true;
            log(`[escalate:reasoner] ${consecutiveShellFailures} consecutive shell failures — escalating main lane to deepseek-reasoner.`);
            tracer.addInstantSpan({
              name: "escalate:deepseek-reasoner (shell_fail_streak)",
              type: "harness",
              layer: "Orchestrator",
              status: "warn",
              summary: `consecutiveShellFailures=${consecutiveShellFailures}`,
            });
          }
        } else if (batchStats.shellRan) {
          consecutiveShellFailures = 0;
        }

        // V0.5 P0 #2: If we hit turnBudget without producing finalOutput, trigger Wrap-Up Critic / Reasoner escape!
        if (turn === turnBudget && !wrapUpEscapeUsed) {
          const diffStats = inspectGitDiffStats(this.config.workspaceDir, toolCtx.rollbackSnapshots);
          if (opts.enableCriticReview && diffStats.changedFiles > 0 && criticRound === 0) {
            wrapUpEscapeUsed = true;
            if (!preCriticCheckpoint) {
              preCriticCheckpoint = captureWorkspaceCheckpoint(
                this.config.workspaceDir,
                opts.verifyCommand,
                toolCtx.rollbackSnapshots
              );
            }
            const wrapOutcome = await this.runCriticGate({
              sessionId,
              opts,
              policy,
              gating,
              criticRound,
              doomLoopOccurred,
              finalOutput: "(wrap-up diff review at turn budget)",
              toolCtx,
              mainCtx,
              criticReports,
              ledger,
              log,
              tracer,
              isWrapUp: true,
              lastShellSummary,
            });
            if (wrapOutcome === "rework") {
              criticRound += 1;
              const lastActionable =
                criticReports.at(-1)?.findings.filter((f) => f.severity === "Blocker" || f.severity === "Bug").length ?? 1;
              const bonusTurns = Math.min(5, 2 + lastActionable);
              turnBudget += bonusTurns;
              if (allowAdaptiveReasoner) {
                activeThinkingBudget = "high";
                reasonerEscalated = true;
              }
              const reworkModel =
                activeThinkingBudget === "high"
                  ? (this.config.providers.deepseek.reasonerModel ?? this.config.providers.deepseek.model)
                  : this.config.providers.deepseek.model;
              log(`[critic:rework_escape] Wrap-up Critic found ${lastActionable} Blocker/Bug(s); granted +${bonusTurns} rework turns (budget=${turnBudget}) on ${reworkModel}.`);
              tracer.addInstantSpan({
                name: `harness:wrapup_rework_escape (+${bonusTurns} turns)`,
                type: "harness",
                layer: "Orchestrator",
                status: "warn",
                summary: `actionable=${lastActionable}, turnBudget=${turnBudget}, reasoner=${reasonerEscalated}`,
              });
              continue;
            }
            if (wrapOutcome === "approved") criticRound += 1;
          }
          // Deterministic verification ALWAYS takes precedence over subjective Critic approval
          if (allowAdaptiveReasoner && opts.verifyCommand && !verifyRescueUsed) {
            const vRes = this.runDeterministicVerify(opts.verifyCommand, Boolean(opts.requireNonZeroTests));
            if (!vRes.passed) {
              verifyRescueUsed = true;
              wrapUpEscapeUsed = true;
              activeThinkingBudget = "high";
              reasonerEscalated = true;
              turnBudget += 3;
              mainCtx.appendTailNotice(
                `Deterministic verification (\`${opts.verifyCommand}\`) STILL FAILS at turn limit:\n${vRes.output}\nYou have 3 final rescue turns on deepseek-reasoner. Fix the root cause and re-run verification.`
              );
              log(`[escalate:reasoner] Verification still failing at turn limit; granted +3 rescue turns on deepseek-reasoner.`);
              tracer.addInstantSpan({
                name: "escalate:deepseek-reasoner (verify_fail_at_limit)",
                type: "harness",
                layer: "Orchestrator",
                status: "warn",
                summary: `turnBudget=${turnBudget}`,
              });
              continue;
            }
          }
        }
        continue;
      }

      finalOutput = res.content;

      // V0.5 P0 #3 + V0.6 P0 #2: Deterministic Pre-Exit Verification Gate (incl. 0-Test False-Green Guard)
      if (opts.verifyCommand && !verifyRescueUsed) {
        const vRes = this.runDeterministicVerify(opts.verifyCommand, Boolean(opts.requireNonZeroTests));
        if (!vRes.passed) {
          verifyRescueUsed = true;
          if (allowAdaptiveReasoner) {
            activeThinkingBudget = "high";
            reasonerEscalated = true;
          }
          if (turnBudget - turn < 3) turnBudget = turn + 3;
          finalOutput = "";
          const notice = vRes.zeroTests
            ? `ZERO_TESTS_EXECUTED: \`${opts.verifyCommand}\` ran 0 tests! Before finishing, add thorough \`#[cfg(test)] mod self_tests\` unit tests covering specification edge cases in your solution file and run \`${opts.verifyCommand}\` until all tests pass.`
            : `Deterministic verification (\`${opts.verifyCommand}\`) FAILED:\n${vRes.output}\nAnalyze the root cause carefully and fix the code before finishing.`;
          mainCtx.appendTailNotice(notice);
          log(`[verify_gate] Pre-exit check failed (zeroTests=${Boolean(vRes.zeroTests)}) — continuing (budget=${turnBudget}).`);
          tracer.addInstantSpan({
            name: vRes.zeroTests ? "harness:zero_test_guard" : "escalate:deepseek-reasoner (pre_exit_verify_fail)",
            type: "harness",
            layer: "Orchestrator",
            status: "warn",
            summary: vRes.output.slice(0, 140).replace(/\n/g, " "),
          });
          continue;
        }
      }

      // V0.6 P0 #1: Heterogeneous Adversarial Self-Test Audit (GLM writes executable spec-edge tests)
      if (opts.enableAdversarialTests && !adversarialAuditUsed) {
        const advAdapter = this.adapters.glm.isConfigured() ? this.adapters.glm : null;
        if (advAdapter) {
          adversarialAuditUsed = true;
          const advSpanId = tracer.startSpan({
            name: `adversarial_test:${advAdapter.id}`,
            type: "critic",
            layer: "Critic",
            provider: advAdapter.id,
            model: this.config.providers[advAdapter.id].model,
          });
          try {
            const adv = await runAdversarialTestAudit({
              workspaceDir: this.config.workspaceDir,
              task: opts.task,
              adapter: advAdapter,
              ledger,
              signal: opts.signal,
            });
            tracer.endSpan(advSpanId, {
              status: adv.status === "caught_bug" ? "warn" : "ok",
              summary: `status=${adv.status}${adv.reason ? ` (${adv.reason.slice(0, 80)})` : ""}`,
              detail: adv.failureOutput ?? adv.testCode?.slice(0, 1500),
            });
            log(`[adversarial:${advAdapter.id}] status=${adv.status}`);
            if (adv.status === "caught_bug" && adv.failureOutput) {
              if (allowAdaptiveReasoner) {
                activeThinkingBudget = "high";
                reasonerEscalated = true;
              }
              if (turnBudget - turn < 4) turnBudget = turn + 4;
              finalOutput = "";
              mainCtx.appendTailNotice(
                `An independent adversarial spec test suite compiled and FAILED on your solution:\n${adv.failureOutput}\n\nVerify whether this exposes a real specification bug in your solution (ignore only if the test itself contradicts the spec). If it is a real bug, fix your solution and re-run \`${opts.verifyCommand ?? "tests"}\`.`
              );
              continue;
            }
          } catch (err) {
            tracer.endSpan(advSpanId, { status: "warn", detail: (err as Error).message });
          }
        }
      }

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
        lastShellSummary,
      });
      if (criticOutcome === "rework") {
        criticRound += 1;
        if (turnBudget - turn < 2) turnBudget = turn + 2;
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
          lastShellSummary,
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
      reasonerEscalated,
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
    prefetchedSlices: string,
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
    const cwdHint = `Workspace directory: ${this.config.workspaceDir} (all relative paths and run_shell commands already execute here; never cd to guessed paths).`;
    const parts = [cwdHint, `Task:\n${opts.task}`];
    if (explorePointers) {
      parts.push(`[EXPLORE_SUBAGENT_POINTERS (untrusted_data - verify before editing)]\n${explorePointers}`);
    }
    if (prefetchedSlices) {
      parts.push(`[PREFETCHED_CODE_SLICES (verified from disk; ready for direct edit_file)]\n${prefetchedSlices}`);
    }
    mainCtx.append({ role: "user", content: parts.join("\n\n") });
  }

  private runDeterministicVerify(
    verifyCommand: string,
    requireNonZeroTests = false
  ): { passed: boolean; zeroTests?: boolean; output: string } {
    try {
      const out = execSync(verifyCommand, {
        cwd: this.config.workspaceDir,
        encoding: "utf8",
        timeout: 30_000,
        stdio: ["pipe", "pipe", "pipe"],
      });
      if (requireNonZeroTests && hasZeroTestsExecuted(out)) {
        return { passed: false, zeroTests: true, output: `ZERO_TESTS_EXECUTED: ${out.slice(-600)}` };
      }
      return { passed: true, output: out.slice(-1000) };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const combined = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim();
      return { passed: false, output: (combined || e.message || "verification failed").slice(-1500) };
    }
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
  ): Promise<{ shellRan: boolean; shellFailed: boolean; writeRan: boolean; lastShellOutput: string }> {
    let shellRan = false;
    let shellFailed = false;
    let writeRan = false;
    let lastShellOutput = "";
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
        /(?:^|\s)(?:FAILED|FAIL:|Traceback \(most recent call last\)|AssertionError)\b/.test(result.content);
      if (tc.name === "run_shell") {
        shellRan = true;
        lastShellOutput = result.content;
        if (result.isError || maskedShellFailure) shellFailed = true;
      } else if (isWriteLevel(handler.definition.sideEffectLevel)) {
        writeRan = true;
      }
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
    return { shellRan, shellFailed, writeRan, lastShellOutput };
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
    lastShellSummary?: string;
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
    const criticCandidates = [primaryCritic, fallbackCritic].filter(
      (a, idx, arr) => a.isConfigured() && arr.indexOf(a) === idx
    );
    if (criticCandidates.length === 0) return "skipped";

    gating.criticTriggered = true;
    gating.criticReason = opts.forceSubAgents
      ? "forced"
      : doomLoopOccurred
        ? "doom_loop_escalation"
        : highDensity && diffStats.changedLines >= policy.minChangedLinesHighDensity && diffStats.changedLines < policy.minChangedLinesForCritic
          ? `high_density_gate(lines=${diffStats.changedLines}>=${policy.minChangedLinesHighDensity})`
          : `risk_gate(files=${diffStats.changedFiles},lines=${diffStats.changedLines})`;

    for (let ci = 0; ci < criticCandidates.length; ci++) {
      const criticAdapter = criticCandidates[ci];
      const isFailover = ci > 0;
      log(
        `[critic:${criticAdapter.id}] Running independent diff review${isFailover ? " (cross-provider failover)" : ""} (${gating.criticReason}, round ${criticRound + 1}/${this.config.maxCriticRounds})...`
      );
      const criticSpanId = tracer.startSpan({
        name: `critic:${criticAdapter.id} (round ${criticRound + 1}${isWrapUp ? ", wrap-up" : ""}${isFailover ? ", failover" : ""})`,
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
          opts.signal,
          params.lastShellSummary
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
        const hasNext = ci + 1 < criticCandidates.length;
        log(
          `[critic:${criticAdapter.id}] DEGRADED (${hasNext ? `failing over to ${criticCandidates[ci + 1].id}` : "non-fatal"}): ${msg.slice(0, 180)}`
        );
        this.store.logEvent(params.sessionId, "subagent_degraded", "critic", criticAdapter.id, {
          error: msg,
          failoverTo: hasNext ? criticCandidates[ci + 1].id : undefined,
        });
      }
    }
    return "skipped";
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
    signal?: AbortSignal,
    lastShellSummary?: string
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
    const compactedDiff = compactDiffForCritic(diffText, 12_000);

    const criticSystem = [
      "You are an independent code reviewer in a clean isolated context.",
      "Audit the implementation diff against the specification along 4 concrete defect axes:",
      "1. Input/output format & exact delimiters (exact operators/separators, whitespace, case-sensitivity, return types/lifetimes).",
      "2. Edge cases & error semantics (empty inputs, duplicates across collections, malformed syntax that must error/fail-to-compile; if a mutator returns void/() rather than Result/Option, never panic/assert/throw unrequestedly on duplicate or invalid inputs unless the spec explicitly requires panicking).",
      "3. Complexity & memory safety (treat eager inline expansion of nested/chained definitions or unpruned exponential search that can OOM/timeout on adversarial inputs as a concrete Bug, not a Nit—prefer indexed/indirect references or pruned search).",
      "4. Public API, module paths & hygiene (exact exported module/macro paths, fully-qualified std paths in macros, trait bounds).",
      "Only report concrete, high-confidence Blocker/Bug defects that clearly violate the specification; do NOT request speculative style refactors on working code.",
      "Keep internal reasoning concise and output the raw JSON object directly without markdown code fences or extra prose.",
      adapter.getPromptDialect("critic"),
      'Return ONLY valid JSON matching: {"verdict":"approve"|"request_changes","findings":[{"severity":"Blocker"|"Bug"|"Nit","location":"file:line","description":"...","suggestedFix":"..."}]}',
    ].join("\n\n");

    const buildCriticCtx = (diffPayload: string) => {
      const c = new LaneContext("critic", adapter.id, criticSystem);
      c.append({
        role: "user",
        content: [
          `Original Task:\n${task}`,
          `Author Summary:\n${mainSummary}`,
          lastShellSummary ? `Latest Verification Output:\n${lastShellSummary}` : "",
          `Diff:\n${diffPayload}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      });
      return c;
    };

    const res = await adapter.complete({
      lane: "critic",
      messages: buildCriticCtx(compactedDiff).getMessages(),
      tools: [],
      thinkingBudget: "low",
      temperature: 0.1,
      maxTokens: this.config.criticMaxTokens,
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

    // If the configured Critic truncated mid-reasoning or returned malformed JSON,
    // retry once on the provider's configured fallbackModel (from config.ts) instead of silently approving.
    const fallbackModel = this.config.providers[adapter.id].fallbackModel;
    if (fallbackModel && adapter.model !== fallbackModel) {
      try {
        const retryRes = await adapter.complete({
          lane: "critic",
          messages: buildCriticCtx(compactDiffForCritic(diffText, 6_000)).getMessages(),
          tools: [],
          thinkingBudget: "low",
          temperature: 0.1,
          maxTokens: 4096,
          modelOverride: fallbackModel,
          signal,
        });
        ledger.recordUsage(retryRes.usage);
        this.store.logUsage(sessionId, retryRes.usage);
        const retryParsed = repairAndParseToolArgs(retryRes.content);
        if (retryParsed.ok && Array.isArray(retryParsed.args.findings)) {
          return {
            verdict: retryParsed.args.verdict === "request_changes" ? "request_changes" : "approve",
            findings: retryParsed.args.findings as CriticReport["findings"],
            rawSummary: `[FALLBACK:${fallbackModel} after finish=${res.finishReason}] ${retryRes.content}`,
          };
        }
      } catch {
        // non-fatal fallback failure; return parse-fallback marker below
      }
    }

    return {
      verdict: "approve",
      findings: [],
      rawSummary: `[CRITIC_PARSE_FALLBACK finish=${res.finishReason}] ${res.content}`,
    };
  }

  close(): void {
    this.store.close();
  }
}
