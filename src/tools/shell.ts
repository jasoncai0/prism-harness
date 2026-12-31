import { spawn } from "node:child_process";
import fs from "node:fs";
import type { ToolExecutionContext, ToolExecutionResult, ToolHandler } from "./types.js";

const DANGEROUS_L2_PATTERNS = [
  /\bgit\s+push\b/i,
  /\brm\s+-rf\s+[\/~]/i,
  /\bcurl\b.*\|\s*(sh|bash)/i,
  /\bsudo\b/i,
  /\bdrop\s+table\b/i,
];

/**
 * Truncates long shell output while ALWAYS preserving exit_code + primary error root-cause anchor + tail summary
 * (V0.8 #5 Error-First Truncation: prevents compiler/test first-error blocks in the middle from being dropped).
 */
export function smartTruncateOutput(output: string, maxChars = 6000, isError = false): string {
  if (output.length <= maxChars) return output;

  if (isError) {
    const firstErrMatch = output.match(
      /(?:error\[E\d+\]|error TS\d+|--- FAIL:|FAIL:|Traceback \(most recent call last\)|AssertionError|panic:)/
    );
    if (firstErrMatch && firstErrMatch.index !== undefined) {
      const headBudget = Math.floor(maxChars * 0.15);
      const errBudget = Math.floor(maxChars * 0.45);
      const tailBudget = maxChars - headBudget - errBudget;
      const errStart = Math.max(headBudget, firstErrMatch.index - 120);
      const errEnd = Math.min(output.length - tailBudget, errStart + errBudget);
      if (errEnd > errStart + 100) {
        return [
          output.slice(0, headBudget),
          `\n... [TRUNCATED; primary error anchor preserved] ...\n`,
          output.slice(errStart, errEnd),
          `\n... [TRUNCATED; tail summary preserved] ...\n`,
          output.slice(-tailBudget),
        ].join("");
      }
    }
  }

  const headChars = Math.floor(maxChars * 0.35);
  const tailChars = maxChars - headChars;
  const omitted = output.length - maxChars;
  return `${output.slice(0, headChars)}\n\n... [TRUNCATED ${omitted} chars; tail error anchor preserved below] ...\n\n${output.slice(-tailChars)}`;
}

/**
 * Anti-TTY Deadlock Shell Tool (Pitfall 4 & D6):
 * - Injects CI=true, GIT_PAGER=cat, PAGER=cat, DEBIAN_FRONTEND=noninteractive.
 * - Closes stdin immediately so interactive prompts fail fast instead of hanging.
 * - Runs in a detached process group (PGID) and SIGKILLs the entire group on timeout/abort.
 * - Guards L2 irreversible commands behind explicit approval.
 */
export const runShellTool: ToolHandler = {
  definition: {
    name: "run_shell",
    description:
      "Execute a non-interactive shell command inside workspaceDir (for tests, typecheck, git diff, build). Kills entire process group on timeout.",
    sideEffectLevel: "L1",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "Shell command to execute" },
        timeout_sec: { type: "integer", description: "Timeout in seconds (default 60, max 300)" },
      },
      required: ["command"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    const command = String(args.command ?? "").trim();
    if (!command) return { isError: true, content: "command is required" };

    // Workspace / Eval Boundary Guard (V0.8.2): unconditionally block forbidden paths/URLs
    if (ctx.blockedCommandPatterns?.some((re) => re.test(command))) {
      return {
        isError: true,
        exitCode: 126,
        content: `BLOCKED_WORKSPACE_BOUNDARY: Command accesses a forbidden external path or URL outside the active workspace.`,
      };
    }

    // L2 Irreversible/External Action Policy Gate
    if (DANGEROUS_L2_PATTERNS.some((re) => re.test(command))) {
      const approved = ctx.approveL2 ? await ctx.approveL2("run_shell", { command }) : false;
      if (!approved) {
        return {
          isError: true,
          exitCode: 126,
          content: `BLOCKED_L2_ACTION: Command "${command}" requires explicit human approval.`,
        };
      }
    }

    const timeoutMs = Math.min(300, Math.max(5, Number(args.timeout_sec ?? 60))) * 1000;
    const silentTimeoutMs = Math.min(timeoutMs, 45_000);

    return new Promise<ToolExecutionResult>((resolve) => {
      const hasBash = fs.existsSync("/bin/bash");
      const shellBin = hasBash ? "/bin/bash" : "/bin/sh";
      const shellArgs = hasBash ? ["-o", "pipefail", "-c", command] : ["-c", command];
      const child = spawn(shellBin, shellArgs, {
        cwd: ctx.workspaceDir,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"], // stdin closed -> prevents TTY deadlock
        env: {
          ...process.env,
          CI: "true",
          GIT_PAGER: "cat",
          PAGER: "cat",
          DEBIAN_FRONTEND: "noninteractive",
          TERM: "dumb",
        },
      });

      let output = "";
      let finished = false;
      let killedReason: string | null = null;

      const killProcessGroup = (reason: string) => {
        if (finished) return;
        killedReason = reason;
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }
      };

      const timer = setTimeout(() => killProcessGroup(`Timeout after ${timeoutMs / 1000}s`), timeoutMs);
      let silentTimer = setTimeout(
        () => killProcessGroup(`Silent hang detected (no output for ${silentTimeoutMs / 1000}s)`),
        silentTimeoutMs
      );
      const resetSilentTimer = () => {
        clearTimeout(silentTimer);
        silentTimer = setTimeout(
          () => killProcessGroup(`Silent hang detected (no output for ${silentTimeoutMs / 1000}s)`),
          silentTimeoutMs
        );
      };
      const onAbort = () => killProcessGroup("Cancelled by abort signal");
      ctx.signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout?.on("data", (chunk: Buffer) => {
        resetSilentTimer();
        output += chunk.toString("utf8");
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        resetSilentTimer();
        output += chunk.toString("utf8");
      });

      child.on("close", (code) => {
        finished = true;
        clearTimeout(timer);
        clearTimeout(silentTimer);
        ctx.signal?.removeEventListener("abort", onAbort);
        const exitCode = code ?? (killedReason ? 124 : 1);
        const prefix = killedReason ? `[KILLED: ${killedReason}] ` : "";
        const body = smartTruncateOutput(output.trim() || "(no output)", 6000, exitCode !== 0);
        resolve({
          isError: exitCode !== 0,
          exitCode,
          content: `${prefix}exit_code=${exitCode}\n${body}`,
        });
      });

      child.on("error", (err) => {
        finished = true;
        clearTimeout(timer);
        clearTimeout(silentTimer);
        ctx.signal?.removeEventListener("abort", onAbort);
        resolve({
          isError: true,
          exitCode: 1,
          content: `exit_code=1\nFailed to spawn command: ${err.message}`,
        });
      });
    });
  },
};
