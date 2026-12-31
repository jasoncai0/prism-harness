import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface GatingPolicy {
  /** Only dispatch Kimi Explore if workspace has at least this many source files */
  minFilesForExplore: number;
  /** Only dispatch GLM Critic if diff (tracked + untracked) touches at least this many files */
  minChangedFilesForCritic: number;
  /** Or if diff (tracked + untracked) adds/deletes at least this many lines */
  minChangedLinesForCritic: number;
  /** Lower line threshold for high-density logic (parsers, state machines, concurrency, regex, routers) */
  minChangedLinesHighDensity: number;
}

export const DEFAULT_GATING_POLICY: GatingPolicy = {
  minFilesForExplore: 25,
  minChangedFilesForCritic: 2,
  minChangedLinesForCritic: 80,
  minChangedLinesHighDensity: 60,
};

const HIGH_DENSITY_CUE = /\b(parser|parse|lexer|csv|rfc\s*\d+|regex|cron|state.?machine|concurren|mutex|lock|patch|trie|router|semver|dag|topo|cache|ttl|lru|bucket|wildcard)\b/i;

export function isHighDensityTask(task: string): boolean {
  return HIGH_DENSITY_CUE.test(task);
}

export interface GatingDecisions {
  workspaceFileCount: number;
  exploreTriggered: boolean;
  exploreReason: string;
  criticTriggered: boolean;
  criticReason: string;
}

const GATE_IGNORED_DIRS = new Set([".git", "node_modules", "dist", "build", ".prism", ".venv", ".venv-eval", "target", "vendor"]);

export function countWorkspaceSourceFiles(rootDir: string, cap = 500): number {
  let count = 0;
  const walk = (dir: string) => {
    if (count >= cap) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (count >= cap) return;
      if (entry.isDirectory()) {
        if (!GATE_IGNORED_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        count += 1;
      }
    }
  };
  walk(rootDir);
  return count;
}

export function isGitRepository(workspaceDir: string): boolean {
  try {
    execSync("git rev-parse --is-inside-work-tree", { cwd: workspaceDir, stdio: "ignore", timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export function listUntrackedFiles(workspaceDir: string): string[] {
  try {
    const out = execSync("git status --porcelain", { cwd: workspaceDir, encoding: "utf8", timeout: 5000 });
    const files: string[] = [];
    for (const raw of out.split("\n")) {
      if (!raw.startsWith("?? ")) continue;
      const rel = raw.slice(3).trim().replace(/^"|"$/g, "");
      if (!rel || rel.startsWith(".prism/") || rel.startsWith("__pycache__/") || rel.endsWith("/")) continue;
      files.push(rel);
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * Builds an in-memory unified-style diff from L1 rollbackSnapshots for non-git workspaces
 * (e.g., Harbor containers without `.git`), keeping Critic review fully functional.
 */
export function buildFallbackDiffFromSnapshots(
  workspaceDir: string,
  snapshots?: Map<string, string | null>,
  maxChars = 12_000
): string {
  if (!snapshots || snapshots.size === 0) return "";
  const chunks: string[] = [];
  for (const [abs, prev] of snapshots.entries()) {
    const rel = path.relative(workspaceDir, abs);
    const cur = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
    if (prev === cur) continue;
    const prevLines = prev ? prev.split("\n") : [];
    const curLines = cur ? cur.split("\n") : [];
    chunks.push(
      `--- a/${rel}\n+++ b/${rel}\n@@ snapshot_lines=${prevLines.length} -> ${curLines.length} @@\n${curLines.map((l) => `+${l}`).join("\n")}`
    );
  }
  return chunks.join("\n\n").slice(0, maxChars);
}

/**
 * Counts BOTH tracked git diff changes AND newly created untracked files.
 * Backward-compatible: when `workspaceDir` is not a git repo and `snapshots` is provided,
 * falls back cleanly to L1 rollbackSnapshots so Critic gating works in non-git containers.
 */
export function inspectGitDiffStats(
  workspaceDir: string,
  snapshots?: Map<string, string | null>
): {
  changedFiles: number;
  changedLines: number;
  untrackedFiles: string[];
} {
  if (!isGitRepository(workspaceDir)) {
    if (!snapshots || snapshots.size === 0) {
      return { changedFiles: 0, changedLines: 0, untrackedFiles: [] };
    }
    let changedFiles = 0;
    let changedLines = 0;
    const untrackedFiles: string[] = [];
    for (const [abs, prev] of snapshots.entries()) {
      const cur = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      if (prev === cur) continue;
      changedFiles += 1;
      const prevLen = prev ? prev.split("\n").length : 0;
      const curLen = cur ? cur.split("\n").length : 0;
      changedLines += Math.max(Math.abs(curLen - prevLen), Math.min(curLen, 20));
      if (prev === null) untrackedFiles.push(path.relative(workspaceDir, abs));
    }
    return { changedFiles, changedLines, untrackedFiles };
  }

  let changedFiles = 0;
  let changedLines = 0;

  try {
    const out = execSync("git diff --numstat", { cwd: workspaceDir, encoding: "utf8", timeout: 5000 }).trim();
    if (out) {
      for (const line of out.split("\n")) {
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        changedFiles += 1;
        changedLines += (Number(parts[0]) || 0) + (Number(parts[1]) || 0);
      }
    }
  } catch {
    // ignore
  }

  const untrackedFiles = listUntrackedFiles(workspaceDir);
  for (const rel of untrackedFiles) {
    const abs = path.join(workspaceDir, rel);
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      changedFiles += 1;
      const content = fs.readFileSync(abs, "utf8");
      changedLines += content.split("\n").length;
    } catch {
      // ignore disappeared temp files
    }
  }

  return { changedFiles, changedLines, untrackedFiles };
}

/**
 * Generic Dual-Entry Complexity Classifier (V0.6.1 — zero task-specific heuristics):
 * Only triggers Turn-1 `deepseek-reasoner` on universal structural complexity signals
 * (large multi-file repo with explicit architectural refactor intent).
 */
export function shouldUseReasonerEntry(task: string, workspaceDir?: string): { useReasoner: boolean; reason: string } {
  const fileCount = workspaceDir ? countWorkspaceSourceFiles(workspaceDir) : 0;
  const multiModuleRefactor = /\b(architect|refactor\s+across|migrate|redesign|concurrency|deadlock)\b/i.test(task);
  if (fileCount >= 20 && multiModuleRefactor) {
    return { useReasoner: true, reason: `large_repo_architectural_task(files=${fileCount})` };
  }
  return { useReasoner: false, reason: "standard_fast_chat_entry" };
}

export interface AdaptiveBoNDecisionInput {
  passedVerifier: boolean;
  reasonerEscalated: boolean;
  criticReworked: boolean;
  highUncertaintyMode: boolean;
  diffLines: number;
}

/**
 * Pure, generic gating rule for Adaptive Best-of-2 (V0.7.1):
 * - Simple, clean passes exit immediately at 1x cost & 1x latency.
 * - Spawns a 2nd independent `deepseek-reasoner` candidate ONLY on concrete uncertainty signals:
 *   first-pass verifier failure, mid-run R1 escalation, Critic rework, or substantial hidden-test diff (>= 80L).
 */
export function shouldTriggerSecondCandidate(input: AdaptiveBoNDecisionInput): { trigger: boolean; reason: string } {
  if (!input.passedVerifier) return { trigger: true, reason: "first_pass_verify_failed" };
  if (input.reasonerEscalated) return { trigger: true, reason: "first_pass_escalated_to_reasoner" };
  if (input.criticReworked) return { trigger: true, reason: "first_pass_critic_rework" };
  if (input.highUncertaintyMode && input.diffLines >= 200) {
    return { trigger: true, reason: `high_uncertainty_large_diff(${input.diffLines}L>=200)` };
  }
  return { trigger: false, reason: "clean_fast_pass_1x" };
}

/**
 * Compact a git diff for Critic review (V0.8.4):
 * Folds trailing added inline test blocks (e.g. `#[cfg(test)]`) within each file diff so
 * reasoning Critics spend their token budget auditing production code instead of self-test boilerplate.
 */
export function compactDiffForCritic(diffText: string, maxChars = 12_000): string {
  const lines = diffText.split("\n");
  const out: string[] = [];
  let inFoldedTestBlock = false;
  let foldedCount = 0;

  const flushFolded = () => {
    if (foldedCount > 0) {
      out.push(`+ // ... [${foldedCount} lines of inline #[cfg(test)] self-tests omitted for critic focus] ...`);
      foldedCount = 0;
    }
    inFoldedTestBlock = false;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      flushFolded();
      out.push(line);
      continue;
    }
    if (!inFoldedTestBlock && /^\+\s*#\[cfg\(test\)\]/.test(line)) {
      inFoldedTestBlock = true;
      foldedCount = 1;
      continue;
    }
    if (inFoldedTestBlock) {
      if (line.startsWith("+") || line.startsWith(" ") || line === "") {
        foldedCount += 1;
        continue;
      }
      flushFolded();
    }
    out.push(line);
  }
  flushFolded();

  const joined = out.join("\n");
  return joined.length <= maxChars ? joined : `${joined.slice(0, maxChars)}\n... [diff truncated at ${maxChars} chars]`;
}
