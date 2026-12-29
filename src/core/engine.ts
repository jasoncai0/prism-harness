import { execSync } from "node:child_process";
import type { PrismConfig } from "../config.js";
import { DeepSeekAdapter } from "../providers/deepseek.js";
import { GlmAdapter } from "../providers/glm.js";
import { KimiAdapter } from "../providers/kimi.js";
import type { ProviderAdapter } from "../providers/types.js";
import { ToolRegistry } from "../tools/registry.js";
import { isWriteLevel, repairAndParseToolArgs, type ToolExecutionContext } from "../tools/types.js";
import { LaneContext } from "./context.js";
import type { CriticReport, HandoffPacket, ProviderId, ThinkingBudget } from "./ir.js";
import { TaskLedger } from "./ledger.js";
import { PrismStateStore } from "./state.js";

export interface RunTaskOptions {
  task: string;
  hardConstraints?: string[];
  enableExploreSubAgent?: boolean;
  enableCriticReview?: boolean;
  maxMainTurns?: number;
  thinkingBudget?: ThinkingBudget;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
}

export interface RunTaskResult {
  sessionId: string;
  finalOutput: string;
  criticReports: CriticReport[];
  totalUsd: number;
  elapsedSec: number;
  kvCacheSummary: TaskLedger["kvCacheSummary"];
  trippedBreaker?: string;
}

/**
 * Prism Cross-Model Orchestration Engine (Scheme B — D2):
 * - Main Lane: Locked to DeepSeek (Coordinator + Coding) to maintain 85-95% KV Cache hit rate.
 * - Explore Sub-Lane (Optional): Isolated Kimi window (L0 read-only) returning first-hand pointers.
 * - Critic Sub-Lane (Optional): Isolated GLM window (heterogeneous) reviewing Diff + tests,
 *   strictly bounded to Blocker/Bug findings and <= maxCriticRounds reworks.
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
    const sessionId = `sess_${Date.now()}`;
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

    const fileHashes = new Map<string, string>();
    const toolCtx: ToolExecutionContext = {
      workspaceDir: this.config.workspaceDir,
      signal: opts.signal,
      fileHashes,
    };

    // Optional Phase A: Isolated Kimi Exploration Sub-Agent (clean window, L0 read-only)
    let explorePointers = "";
    if (opts.enableExploreSubAgent && this.adapters.kimi.isConfigured()) {
      log("[explore:kimi] Starting isolated repository exploration...");
      explorePointers = await this.runExploreSubAgent(sessionId, opts.task, toolCtx, ledger, opts.signal);
      this.store.appendBlackboard({
        trustLevel: "untrusted_data",
        source: "kimi:explore",
        payload: explorePointers,
      });
    }

    // Phase B: Lane-Sticky Main Execution Loop (DeepSeek)
    const mainTools = ToolRegistry.forLane("main");
    const staticSystem = [
      "You are Prism Main Lane, an autonomous software engineering agent.",
      "Follow minimal, verified edits. Always run tests/checks after modifying code.",
      mainAdapter.getPromptDialect("main"),
    ].join("\n\n");

    const mainCtx = new LaneContext("main", "deepseek", staticSystem, opts.hardConstraints ?? []);
    const initialUserMsg = explorePointers
      ? `Task:\n${opts.task}\n\n[EXPLORE_SUBAGENT_POINTERS (untrusted_data - verify before editing)]\n${explorePointers}`
      : `Task:\n${opts.task}`;
    mainCtx.append({ role: "user", content: initialUserMsg });

    const criticReports: CriticReport[] = [];
    let criticRound = 0;
    let finalOutput = "";
    let trippedBreaker: string | undefined;
    const maxTurns = opts.maxMainTurns ?? 20;

    for (let turn = 1; turn <= maxTurns; turn++) {
      const check = ledger.checkCircuitBreakers();
      if (check.tripped) {
        trippedBreaker = `${check.code}: ${check.detail}`;
        log(`[breaker] ${trippedBreaker}`);
        if (check.code === "DOOM_LOOP_ERROR") {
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

      // Apply Observation Masking only if context grows very large
      if (mainCtx.approximateChars > 80_000) {
        const masked = mainCtx.applyObservationMasking();
        if (masked > 0) log(`[context] Masked ${masked} stale oversized tool observations.`);
      }

      mainCtx.healDanglingToolCalls();
      const res = await mainAdapter.complete({
        lane: "main",
        messages: mainCtx.getMessages(),
        tools: mainTools.getDefinitions(),
        thinkingBudget: opts.thinkingBudget ?? "medium",
        signal: opts.signal,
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

      if (res.toolCalls.length > 0) {
        for (const tc of res.toolCalls) {
          const handler = mainTools.get(tc.name);
          if (!handler) {
            mainCtx.append({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: `Unknown tool: ${tc.name}`,
            });
            continue;
          }
          const parsed = repairAndParseToolArgs(tc.argumentsJson);
          if (!parsed.ok) {
            mainCtx.append({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: `ARGUMENT_ERROR: ${parsed.error}`,
            });
            ledger.recordToolOutcome({ isError: true, errorText: parsed.error, isWriteTool: false });
            continue;
          }
          log(`[main:tool] ${tc.name}(${JSON.stringify(parsed.args).slice(0, 120)})`);
          const result = await handler.execute(parsed.args, toolCtx);
          ledger.recordToolOutcome({
            isError: result.isError,
            errorText: result.isError ? result.content : undefined,
            isWriteTool: isWriteLevel(handler.definition.sideEffectLevel),
          });
          mainCtx.append({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: result.content,
          });
        }
        continue;
      }

      // Main model claims completion -> optionally run Heterogeneous Critic Gate (GLM)
      finalOutput = res.content;
      if (opts.enableCriticReview && criticRound < this.config.maxCriticRounds) {
        const criticAdapter = this.adapters.glm.isConfigured()
          ? this.adapters.glm
          : this.adapters.kimi.isConfigured()
            ? this.adapters.kimi
            : null;

        if (criticAdapter) {
          criticRound += 1;
          log(`[critic:${criticAdapter.id}] Running independent diff review (round ${criticRound}/${this.config.maxCriticRounds})...`);
          const report = await this.runCriticSubAgent(sessionId, criticAdapter, opts.task, finalOutput, ledger, opts.signal);
          criticReports.push(report);

          const actionable = report.findings.filter((f) => f.severity === "Blocker" || f.severity === "Bug");
          if (report.verdict === "request_changes" && actionable.length > 0) {
            log(`[critic:${criticAdapter.id}] Found ${actionable.length} Blocker/Bug issue(s); sending back to main lane.`);
            mainCtx.appendTailNotice(
              `Independent Critic (${criticAdapter.id}) found actionable issues:\n${JSON.stringify(actionable, null, 2)}\nFix ONLY these Blocker/Bug items without out-of-scope refactoring.`
            );
            continue;
          }
          log(`[critic:${criticAdapter.id}] Approved (0 Blocker/Bug findings).`);
        }
      }
      break;
    }

    return {
      sessionId,
      finalOutput,
      criticReports,
      totalUsd: ledger.totalUsd,
      elapsedSec: ledger.elapsedSec,
      kvCacheSummary: ledger.kvCacheSummary,
      trippedBreaker,
    };
  }

  private async runExploreSubAgent(
    sessionId: string,
    task: string,
    toolCtx: ToolExecutionContext,
    ledger: TaskLedger,
    signal?: AbortSignal
  ): Promise<string> {
    const adapter = this.adapters.kimi;
    const tools = ToolRegistry.forLane("explore");
    const ctx = new LaneContext(
      "explore",
      "kimi",
      `You are a read-only code exploration worker.\n\n${adapter.getPromptDialect("explore")}`
    );
    ctx.append({
      role: "user",
      content: `Map the exact files, symbols, and line numbers relevant to this task:\n${task}`,
    });

    for (let step = 0; step < 5; step++) {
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
    ledger: TaskLedger,
    signal?: AbortSignal
  ): Promise<CriticReport> {
    let gitDiff = "(no git diff available)";
    try {
      gitDiff = execSync("git diff", { cwd: this.config.workspaceDir, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 }).slice(
        0,
        12_000
      );
    } catch {
      // non-git workspace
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
      content: `Original Task:\n${task}\n\nAuthor Summary:\n${mainSummary}\n\nGit Diff:\n${gitDiff || "(empty diff)"}`,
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
