import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface GatingPolicy {
  /** Only dispatch Kimi Explore if workspace has at least this many source files */
  minFilesForExplore: number;
  /** Only dispatch GLM Critic if diff touches at least this many files */
  minChangedFilesForCritic: number;
  /** Or if diff adds/deletes at least this many lines */
  minChangedLinesForCritic: number;
}

export const DEFAULT_GATING_POLICY: GatingPolicy = {
  minFilesForExplore: 25,
  minChangedFilesForCritic: 2,
  minChangedLinesForCritic: 80,
};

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

export function inspectGitDiffStats(workspaceDir: string): { changedFiles: number; changedLines: number } {
  try {
    const out = execSync("git diff --numstat", { cwd: workspaceDir, encoding: "utf8", timeout: 5000 }).trim();
    if (!out) return { changedFiles: 0, changedLines: 0 };
    let changedFiles = 0;
    let changedLines = 0;
    for (const line of out.split("\n")) {
      const parts = line.split("\t");
      if (parts.length < 3) continue;
      changedFiles += 1;
      const added = Number(parts[0]) || 0;
      const deleted = Number(parts[1]) || 0;
      changedLines += added + deleted;
    }
    return { changedFiles, changedLines };
  } catch {
    return { changedFiles: 0, changedLines: 0 };
  }
}
