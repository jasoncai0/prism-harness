import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inspectGitDiffStats } from "./gating.js";

export interface WorkspaceCheckpoint {
  createdAt: number;
  verifiedPassed: boolean;
  /** Map of workspace-absolute path -> original content (or null if newly created after checkpoint) */
  files: Map<string, string | null>;
}

/**
 * Captures a lightweight transactional snapshot of all currently modified/untracked workspace files
 * prior to Critic rework so broken rework can be rolled back atomically (V0.4.3).
 */
export function captureWorkspaceCheckpoint(
  workspaceDir: string,
  verifyCommand?: string,
  trackedSnapshots?: Map<string, string | null>
): WorkspaceCheckpoint {
  const files = new Map<string, string | null>();
  const diffStats = inspectGitDiffStats(workspaceDir, trackedSnapshots);

  // Record all files modified in tracked git diff
  try {
    const modOut = execSync("git diff --name-only", { cwd: workspaceDir, encoding: "utf8", timeout: 5000 }).trim();
    for (const rel of modOut ? modOut.split("\n") : []) {
      const abs = path.join(workspaceDir, rel.trim());
      files.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null);
    }
  } catch {
    // non-git fallback via trackedSnapshots below
  }

  for (const rel of diffStats.untrackedFiles) {
    const abs = path.join(workspaceDir, rel);
    try {
      if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
        files.set(abs, fs.readFileSync(abs, "utf8"));
      }
    } catch {
      // ignore directories or ephemeral files
    }
  }

  if (trackedSnapshots) {
    for (const abs of trackedSnapshots.keys()) {
      if (!files.has(abs)) {
        files.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null);
      }
    }
  }

  let verifiedPassed = false;
  if (verifyCommand) {
    try {
      execSync(verifyCommand, { cwd: workspaceDir, stdio: "pipe", timeout: 30_000 });
      verifiedPassed = true;
    } catch {
      verifiedPassed = false;
    }
  }

  return { createdAt: Date.now(), verifiedPassed, files };
}

/**
 * Restores a previously captured Pre-Critic checkpoint, undoing any regressions introduced during rework.
 */
export function restoreWorkspaceCheckpoint(checkpoint: WorkspaceCheckpoint): number {
  let restored = 0;
  for (const [abs, content] of checkpoint.files.entries()) {
    if (content === null) {
      if (fs.existsSync(abs)) fs.rmSync(abs, { force: true });
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    }
    restored += 1;
  }
  return restored;
}
