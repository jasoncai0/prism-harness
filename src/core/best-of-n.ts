import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismConfig } from "../config.js";
import { PrismEngine, type RunTaskOptions } from "./engine.js";
import { inspectGitDiffStats } from "./gating.js";

export interface CandidateOutcome {
  candidateId: number;
  passedVerifier: boolean;
  diffLines: number;
  usd: number;
  elapsedSec: number;
  patch: string;
}

export interface BestOfNResult {
  winnerIndex: number | null;
  candidates: CandidateOutcome[];
  totalUsd: number;
}

/**
 * Worktree-Isolated Best-of-N Solver (V0.4):
 * Runs N independent attempts in isolated Git worktrees (zero cross-pollution),
 * evaluates each with a deterministic verifier command, picks the passing candidate
 * with minimal diff lines, applies its patch to the main workspace, and prunes worktrees.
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

  try {
    const tasks = Array.from({ length: n }, (_, idx) => async (): Promise<CandidateOutcome> => {
      const wtDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-bon-${idx + 1}-`));
      worktrees.push(wtDir);
      execSync(`git worktree add --detach "${wtDir}" HEAD`, { cwd: baseConfig.workspaceDir, stdio: "ignore" });

      const candConfig: PrismConfig = {
        ...baseConfig,
        workspaceDir: wtDir,
        maxUsdPerTask: baseConfig.maxUsdPerTask / n,
      };
      const engine = new PrismEngine(candConfig);
      try {
        log(`[best-of-n] Starting candidate #${idx + 1} in isolated worktree...`);
        const res = await engine.runTask({
          ...taskOpts,
          thinkingBudget: idx === 0 ? "medium" : "high",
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
        // Intent-to-add untracked files (excluding .prism/) so git diff captures newly created files cleanly
        try {
          execSync("git add -N -- . ':(exclude).prism'", { cwd: wtDir, stdio: "ignore" });
        } catch {
          // ignore if no untracked files
        }
        const patch = execSync("git diff -- . ':(exclude).prism'", {
          cwd: wtDir,
          encoding: "utf8",
          maxBuffer: 4 * 1024 * 1024,
        });
        return {
          candidateId: idx + 1,
          passedVerifier,
          diffLines: stats.changedLines,
          usd: res.totalUsd,
          elapsedSec: res.elapsedSec,
          patch,
        };
      } finally {
        engine.close();
      }
    });

    const settled = await Promise.all(tasks.map((fn) => fn()));
    candidates.push(...settled);

    const passing = candidates
      .filter((c) => c.passedVerifier && c.patch.trim().length > 0)
      .sort((a, b) => a.diffLines - b.diffLines || a.usd - b.usd);

    let winnerIndex: number | null = null;
    if (passing.length > 0) {
      const winner = passing[0];
      winnerIndex = winner.candidateId;
      const patchFile = path.join(os.tmpdir(), `prism-winner-${Date.now()}.patch`);
      fs.writeFileSync(patchFile, winner.patch, "utf8");
      try {
        execSync(`git apply "${patchFile}"`, { cwd: baseConfig.workspaceDir, stdio: "pipe" });
        log(`[best-of-n] Applied winner candidate #${winner.candidateId} (diff=${winner.diffLines}L, usd=$${winner.usd.toFixed(4)}).`);
      } finally {
        fs.rmSync(patchFile, { force: true });
      }
    }

    return {
      winnerIndex,
      candidates,
      totalUsd: candidates.reduce((s, c) => s + c.usd, 0),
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
