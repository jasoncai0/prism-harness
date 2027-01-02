import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismConfig } from "../config.js";
import { GlmAdapter } from "../providers/glm.js";
import { KimiAdapter } from "../providers/kimi.js";
import { repairAndParseToolArgs } from "../tools/types.js";
import { LaneContext } from "./context.js";
import { PrismEngine, type RunTaskOptions } from "./engine.js";
import { compactDiffForCritic, inspectGitDiffStats, shouldTriggerSecondCandidate, type AdaptiveBoNDecisionInput } from "./gating.js";
import { TaskLedger } from "./ledger.js";

export { shouldTriggerSecondCandidate, type AdaptiveBoNDecisionInput };

export interface CandidateOutcome {
  candidateId: number;
  thinkingBudget: "medium" | "high";
  passedVerifier: boolean;
  crossTestPasses: number;
  crossTestFails: number;
  diffLines: number;
  usd: number;
  elapsedSec: number;
  patch: string;
  worktreeDir?: string;
}

export interface BestOfNResult {
  winnerIndex: number | null;
  selectionReason: string;
  candidates: CandidateOutcome[];
  totalUsd: number;
}

function extractRustInlineTestBlock(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, "utf8");
  const idx = content.indexOf("#[cfg(test)]");
  if (idx < 0) return null;
  return content.slice(idx);
}

/**
 * Runs candidate B's inline #[cfg(test)] block against candidate A's implementation
 * in candidate A's isolated worktree (and restores candidate A's file afterwards).
 * Returns "pass" | "fail" | "compile_error" | "skip".
 */
function runRustCrossTest(targetWtDir: string, peerTestBlock: string | null): "pass" | "fail" | "compile_error" | "skip" {
  if (!peerTestBlock) return "skip";
  const libPath = path.join(targetWtDir, "src", "lib.rs");
  if (!fs.existsSync(libPath)) return "skip";
  const original = fs.readFileSync(libPath, "utf8");
  const implOnly = original.split("#[cfg(test)]")[0] ?? original;
  try {
    fs.writeFileSync(libPath, `${implOnly.trimEnd()}\n\n${peerTestBlock}\n`, "utf8");
    execSync("cargo test --offline --lib", { cwd: targetWtDir, encoding: "utf8", timeout: 45_000, stdio: ["pipe", "pipe", "pipe"] });
    return "pass";
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    const out = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    if (/could not compile|error\[E\d+\]/i.test(out) && !/test result: FAILED/i.test(out)) {
      return "compile_error";
    }
    return "fail";
  } finally {
    fs.writeFileSync(libPath, original, "utf8");
  }
}

async function runTieBreakerJudge(
  baseConfig: PrismConfig,
  task: string,
  candidates: CandidateOutcome[]
): Promise<{ winnerId: number | null; usd: number; reason: string }> {
  const glm = new GlmAdapter(baseConfig.providers.glm);
  const kimi = new KimiAdapter(baseConfig.providers.kimi);
  const primary = baseConfig.criticProvider === "kimi" ? kimi : glm;
  const secondary = baseConfig.criticProvider === "kimi" ? glm : kimi;
  const judge = primary.isConfigured() ? primary : secondary.isConfigured() ? secondary : null;
  if (!judge || candidates.length < 2) {
    return { winnerId: null, usd: 0, reason: "judge_unconfigured" };
  }
  const ledger = new TaskLedger({
    maxUsdPerTask: 0.2,
    maxWallClockSec: 120,
    maxIdenticalErrorStreak: 3,
    maxReadOnlyStreak: 8,
  });
  const ctx = new LaneContext(
    "critic",
    judge.id,
    [
      "You are an impartial code judge comparing two candidate patches that both compiled and passed self-tests.",
      "Select the candidate that more faithfully satisfies EVERY specification detail and edge case (exact delimiters, no unrequested panics on void/() mutators, no exponential blowup, clean API/macro hygiene).",
      "Keep internal reasoning concise and output ONLY the raw JSON object without markdown fences.",
      'Return ONLY valid JSON: {"winner": 1 | 2, "reason": "one concise sentence"}',
    ].join("\n\n")
  );
  const diffSnippets = candidates
    .map((c) => `=== CANDIDATE #${c.candidateId} (diff=${c.diffLines}L) ===\n${compactDiffForCritic(c.patch, 5000)}`)
    .join("\n\n");
  ctx.append({ role: "user", content: `Specification:\n${task.slice(0, 4000)}\n\n${diffSnippets}` });

  try {
    const res = await judge.complete({
      lane: "critic",
      messages: ctx.getMessages(),
      tools: [],
      thinkingBudget: "low",
      temperature: 0.1,
      maxTokens: baseConfig.criticMaxTokens,
    });
    ledger.recordUsage(res.usage);
    const parsed = repairAndParseToolArgs(res.content);
    if (parsed.ok) {
      const winnerId = Number(parsed.args.winner);
      if (candidates.some((c) => c.candidateId === winnerId)) {
        return {
          winnerId,
          usd: ledger.totalUsd,
          reason: `${judge.id}_judge(${String(parsed.args.reason ?? "").slice(0, 80)})`,
        };
      }
    }
    return { winnerId: null, usd: ledger.totalUsd, reason: "judge_invalid_choice" };
  } catch {
    return { winnerId: null, usd: ledger.totalUsd, reason: "judge_error" };
  }
}

/**
 * Worktree-Isolated Best-of-N Solver with Cross-Test & Heterogeneous Judge Selection (V0.7):
 * Runs N independent attempts in isolated Git worktrees (Candidate #1 fast chat+escalate,
 * Candidate #2 deepseek-reasoner), cross-tests passing candidates against each other's
 * self-tests, breaks ties with an independent GLM Judge, applies the winning patch cleanly,
 * and prunes all temporary worktrees.
 */
export async function runBestOfN(
  baseConfig: PrismConfig,
  taskOpts: RunTaskOptions,
  verifyCommand: string,
  n = 2
): Promise<BestOfNResult> {
  const worktrees: string[] = [];
  const candidates: CandidateOutcome[] = [];
  const log = taskOpts.onLog ?? (() => {});
  let judgeUsd = 0;

  try {
    const tasks = Array.from({ length: n }, (_, idx) => async (): Promise<CandidateOutcome> => {
      const wtDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-bon-${idx + 1}-`));
      worktrees.push(wtDir);
      execSync(`git worktree add --detach "${wtDir}" HEAD`, { cwd: baseConfig.workspaceDir, stdio: "ignore" });

      const candBudget: "medium" | "high" = idx === 0 ? "medium" : "high";
      const candConfig: PrismConfig = {
        ...baseConfig,
        workspaceDir: wtDir,
        maxUsdPerTask: baseConfig.maxUsdPerTask / n,
      };
      const engine = new PrismEngine(candConfig);
      try {
        log(`[best-of-n] Starting candidate #${idx + 1} (${candBudget}) in isolated worktree...`);
        const res = await engine.runTask({
          ...taskOpts,
          traceOutPath: undefined,
          thinkingBudget: candBudget,
          onLog: (line) => log(`[cand#${idx + 1}] ${line}`),
        });

        let passedVerifier = false;
        try {
          execSync(verifyCommand, { cwd: wtDir, stdio: "pipe", timeout: 60_000 });
          passedVerifier = true;
        } catch {
          passedVerifier = false;
        }

        const stats = inspectGitDiffStats(wtDir);
        try {
          execSync("git add -N -- . ':(exclude).prism' ':(exclude)target' ':(exclude)Cargo.lock' ':(exclude)__pycache__'", {
            cwd: wtDir,
            stdio: "ignore",
          });
        } catch {
          // ignore
        }
        const patch = execSync(
          "git diff -- . ':(exclude).prism' ':(exclude)target' ':(exclude)Cargo.lock' ':(exclude)__pycache__'",
          {
            cwd: wtDir,
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024,
          }
        );
        return {
          candidateId: idx + 1,
          thinkingBudget: candBudget,
          passedVerifier,
          crossTestPasses: 0,
          crossTestFails: 0,
          diffLines: stats.changedLines,
          usd: res.totalUsd,
          elapsedSec: res.elapsedSec,
          patch,
          worktreeDir: wtDir,
        };
      } finally {
        engine.close();
      }
    });

    const settled = await Promise.all(tasks.map((fn) => fn()));
    candidates.push(...settled);

    const passing = candidates.filter((c) => c.passedVerifier && c.patch.trim().length > 0);
    let winner: CandidateOutcome | undefined;
    let selectionReason = "no_passing_candidate";

    if (passing.length === 1) {
      winner = passing[0];
      selectionReason = `only_passing_candidate(#${winner.candidateId})`;
    } else if (passing.length >= 2) {
      // Cross-test Rust inline self-tests pairwise while worktrees are still alive
      const isRust = fs.existsSync(path.join(baseConfig.workspaceDir, "Cargo.toml"));
      if (isRust) {
        const testBlocks = new Map<number, string | null>();
        for (const c of passing) {
          testBlocks.set(c.candidateId, c.worktreeDir ? extractRustInlineTestBlock(path.join(c.worktreeDir, "src", "lib.rs")) : null);
        }
        for (const target of passing) {
          for (const peer of passing) {
            if (target.candidateId === peer.candidateId || !target.worktreeDir) continue;
            const outcome = runRustCrossTest(target.worktreeDir, testBlocks.get(peer.candidateId) ?? null);
            if (outcome === "pass") target.crossTestPasses += 1;
            else if (outcome === "fail") target.crossTestFails += 1;
          }
        }
      }

      const scored = [...passing].sort(
        (a, b) =>
          b.crossTestPasses - b.crossTestFails - (a.crossTestPasses - a.crossTestFails) ||
          a.crossTestFails - b.crossTestFails
      );
      const topScore = scored[0].crossTestPasses - scored[0].crossTestFails;
      const secondScore = scored[1].crossTestPasses - scored[1].crossTestFails;

      if (scored[0].crossTestPasses > 0 && topScore > secondScore) {
        winner = scored[0];
        selectionReason = `cross_test_winner(#${winner.candidateId}, +${winner.crossTestPasses}/-${winner.crossTestFails})`;
      } else {
        const judged = await runTieBreakerJudge(baseConfig, taskOpts.task, passing.slice(0, 2));
        judgeUsd = judged.usd;
        if (judged.winnerId !== null) {
          winner = passing.find((c) => c.candidateId === judged.winnerId) ?? scored[0];
          selectionReason = judged.reason;
        } else {
          // Prefer deepseek-reasoner candidate on tie, else minimal diff
          winner = passing.find((c) => c.thinkingBudget === "high") ?? scored[0];
          selectionReason = `tie_fallback(#${winner.candidateId})`;
        }
      }
    }

    let winnerIndex: number | null = null;
    if (winner) {
      winnerIndex = winner.candidateId;
      const patchFile = path.join(os.tmpdir(), `prism-winner-${Date.now()}-${winner.candidateId}.patch`);
      fs.writeFileSync(patchFile, winner.patch, "utf8");
      try {
        execSync(`git apply "${patchFile}"`, { cwd: baseConfig.workspaceDir, stdio: "pipe" });
        log(`[best-of-n] Applied winner candidate #${winner.candidateId} (${selectionReason}, diff=${winner.diffLines}L).`);
      } finally {
        fs.rmSync(patchFile, { force: true });
      }
    }

    return {
      winnerIndex,
      selectionReason,
      candidates: candidates.map(({ worktreeDir: _wt, ...rest }) => rest),
      totalUsd: candidates.reduce((s, c) => s + c.usd, 0) + judgeUsd,
    };
  } finally {
    for (const wt of worktrees) {
      try {
        execSync(`git worktree remove --force "${wt}"`, { cwd: baseConfig.workspaceDir, stdio: "ignore" });
      } catch {
        fs.rmSync(wt, { recursive: true, force: true });
      }
    }
    try {
      execSync("git worktree prune", { cwd: baseConfig.workspaceDir, stdio: "ignore" });
    } catch {
      // ignore
    }
  }
}

export interface AdaptiveBestOf2Result extends BestOfNResult {
  secondCandidateTriggered: boolean;
  gateReason: string;
}

/**
 * Cost-Optimal Adaptive Best-of-2 Solver (V0.7.1):
 * Runs Candidate #1 first; only spawns isolated Candidate #2 (`deepseek-reasoner`) +
 * Cross-Test / GLM-Judge selection when Candidate #1 exhibits failure or uncertainty.
 */
export async function runAdaptiveBestOf2(
  baseConfig: PrismConfig,
  taskOpts: RunTaskOptions,
  verifyCommand: string,
  highUncertaintyMode = false
): Promise<AdaptiveBestOf2Result> {
  const worktrees: string[] = [];
  const log = taskOpts.onLog ?? (() => {});
  let judgeUsd = 0;

  const runCandidate = async (candidateId: number, budget: "medium" | "high"): Promise<{
    outcome: CandidateOutcome;
    reasonerEscalated: boolean;
    criticReworked: boolean;
  }> => {
    const wtDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-abon-${candidateId}-`));
    worktrees.push(wtDir);
    execSync(`git worktree add --detach "${wtDir}" HEAD`, { cwd: baseConfig.workspaceDir, stdio: "ignore" });

    const candConfig: PrismConfig = {
      ...baseConfig,
      workspaceDir: wtDir,
      maxUsdPerTask: baseConfig.maxUsdPerTask * 0.6,
    };
    const engine = new PrismEngine(candConfig);
    try {
      const res = await engine.runTask({
        ...taskOpts,
        traceOutPath: undefined,
        thinkingBudget: budget,
        onLog: (line) => log(`[cand#${candidateId}] ${line}`),
      });
      let passedVerifier = false;
      try {
        execSync(verifyCommand, { cwd: wtDir, stdio: "pipe", timeout: 60_000 });
        passedVerifier = true;
      } catch {
        passedVerifier = false;
      }
      const stats = inspectGitDiffStats(wtDir);
      try {
        execSync("git add -N -- . ':(exclude).prism' ':(exclude)target' ':(exclude)Cargo.lock' ':(exclude)__pycache__'", {
          cwd: wtDir,
          stdio: "ignore",
        });
      } catch {
        // ignore
      }
      const patch = execSync(
        "git diff -- . ':(exclude).prism' ':(exclude)target' ':(exclude)Cargo.lock' ':(exclude)__pycache__'",
        { cwd: wtDir, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }
      );
      return {
        outcome: {
          candidateId,
          thinkingBudget: budget,
          passedVerifier,
          crossTestPasses: 0,
          crossTestFails: 0,
          diffLines: stats.changedLines,
          usd: res.totalUsd,
          elapsedSec: res.elapsedSec,
          patch,
          worktreeDir: wtDir,
        },
        reasonerEscalated: res.reasonerEscalated,
        criticReworked: res.criticReports.some((r) => r.verdict === "request_changes"),
      };
    } finally {
      engine.close();
    }
  };

  try {
    // Stage 1: Fast Single-Lane Pass
    const first = await runCandidate(1, "medium");
    const candidates: CandidateOutcome[] = [first.outcome];
    const gate = shouldTriggerSecondCandidate({
      passedVerifier: first.outcome.passedVerifier,
      reasonerEscalated: first.reasonerEscalated,
      criticReworked: first.criticReworked,
      highUncertaintyMode,
      diffLines: first.outcome.diffLines,
    });

    if (!gate.trigger) {
      log(`[adaptive-bon2] Fast 1x exit (${gate.reason}, diff=${first.outcome.diffLines}L, usd=$${first.outcome.usd.toFixed(4)}).`);
      if (first.outcome.patch.trim().length > 0) {
        const pf = path.join(os.tmpdir(), `prism-abon-win-${Date.now()}.patch`);
        fs.writeFileSync(pf, first.outcome.patch, "utf8");
        try {
          execSync(`git apply "${pf}"`, { cwd: baseConfig.workspaceDir, stdio: "pipe" });
        } finally {
          fs.rmSync(pf, { force: true });
        }
      }
      return {
        winnerIndex: first.outcome.passedVerifier ? 1 : null,
        selectionReason: gate.reason,
        secondCandidateTriggered: false,
        gateReason: gate.reason,
        candidates: candidates.map(({ worktreeDir: _wt, ...rest }) => rest),
        totalUsd: first.outcome.usd,
      };
    }

    // Stage 2: Escalated 2nd Independent Reasoner Candidate
    log(`[adaptive-bon2] Triggering Candidate #2 on deepseek-reasoner (${gate.reason})...`);
    const second = await runCandidate(2, "high");
    candidates.push(second.outcome);

    const passing = candidates.filter((c) => c.passedVerifier && c.patch.trim().length > 0);
    let winner: CandidateOutcome | undefined;
    let selectionReason = "no_passing_candidate";

    if (passing.length === 1) {
      winner = passing[0];
      selectionReason = `only_passing_candidate(#${winner.candidateId})`;
    } else if (passing.length >= 2) {
      const isRust = fs.existsSync(path.join(baseConfig.workspaceDir, "Cargo.toml"));
      if (isRust) {
        const testBlocks = new Map<number, string | null>();
        for (const c of passing) {
          testBlocks.set(c.candidateId, c.worktreeDir ? extractRustInlineTestBlock(path.join(c.worktreeDir, "src", "lib.rs")) : null);
        }
        for (const target of passing) {
          for (const peer of passing) {
            if (target.candidateId === peer.candidateId || !target.worktreeDir) continue;
            const outcome = runRustCrossTest(target.worktreeDir, testBlocks.get(peer.candidateId) ?? null);
            if (outcome === "pass") target.crossTestPasses += 1;
            else if (outcome === "fail") target.crossTestFails += 1;
          }
        }
      }
      const scored = [...passing].sort(
        (a, b) =>
          b.crossTestPasses - b.crossTestFails - (a.crossTestPasses - a.crossTestFails) ||
          a.crossTestFails - b.crossTestFails
      );
      const topScore = scored[0].crossTestPasses - scored[0].crossTestFails;
      const secondScore = scored[1].crossTestPasses - scored[1].crossTestFails;

      if (scored[0].crossTestPasses > 0 && topScore > secondScore) {
        winner = scored[0];
        selectionReason = `cross_test_winner(#${winner.candidateId}, +${winner.crossTestPasses}/-${winner.crossTestFails})`;
      } else {
        const judged = await runTieBreakerJudge(baseConfig, taskOpts.task, passing.slice(0, 2));
        judgeUsd = judged.usd;
        if (judged.winnerId !== null) {
          winner = passing.find((c) => c.candidateId === judged.winnerId) ?? scored[0];
          selectionReason = judged.reason;
        } else {
          winner = passing.find((c) => c.thinkingBudget === "high") ?? scored[0];
          selectionReason = `tie_fallback(#${winner.candidateId})`;
        }
      }
    }

    if (winner) {
      const pf = path.join(os.tmpdir(), `prism-abon-win-${Date.now()}-${winner.candidateId}.patch`);
      fs.writeFileSync(pf, winner.patch, "utf8");
      try {
        execSync(`git apply "${pf}"`, { cwd: baseConfig.workspaceDir, stdio: "pipe" });
      } finally {
        fs.rmSync(pf, { force: true });
      }
    }

    return {
      winnerIndex: winner?.candidateId ?? null,
      selectionReason,
      secondCandidateTriggered: true,
      gateReason: gate.reason,
      candidates: candidates.map(({ worktreeDir: _wt, ...rest }) => rest),
      totalUsd: candidates.reduce((s, c) => s + c.usd, 0) + judgeUsd,
    };
  } finally {
    for (const wt of worktrees) {
      try {
        execSync(`git worktree remove --force "${wt}"`, { cwd: baseConfig.workspaceDir, stdio: "ignore" });
      } catch {
        fs.rmSync(wt, { recursive: true, force: true });
      }
    }
    try {
      execSync("git worktree prune", { cwd: baseConfig.workspaceDir, stdio: "ignore" });
    } catch {
      // ignore
    }
  }
}
