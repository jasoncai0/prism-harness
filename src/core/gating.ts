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

export function listUntrackedFiles(workspaceDir: string): string[] {
  try {
    const out = execSync("git status --porcelain", { cwd: workspaceDir, encoding: "utf8", timeout: 5000 });
    const files: string[] = [];
    for (const raw of out.split("\n")) {
      if (!raw.startsWith("?? ")) continue;
      const rel = raw.slice(3).trim().replace(/^"|"$/g, "");
      if (!rel || rel.startsWith(".prism/")) continue;
      files.push(rel);
    }
    return files;
  } catch {
    return [];
  }
}

/**
 * Counts BOTH tracked git diff changes AND newly created untracked files
 * (fixes V0.1 P0 #1 where brand-new files were invisible to `git diff --numstat`).
 */
export function inspectGitDiffStats(workspaceDir: string): {
  changedFiles: number;
  changedLines: number;
  untrackedFiles: string[];
} {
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
    // non-git workspace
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
