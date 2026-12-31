import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { captureWorkspaceCheckpoint, restoreWorkspaceCheckpoint } from "../src/core/checkpoint.js";
import { classifyAdversarialRunError, extractCodeBlock, hasZeroTestsExecuted } from "../src/core/adversarial-test.js";
import { buildDshTraceDocument, TraceCollector } from "../src/core/trace.js";
import { LaneContext } from "../src/core/context.js";
import {
  buildFallbackDiffFromSnapshots,
  compactDiffForCritic,
  countWorkspaceSourceFiles,
  inspectGitDiffStats,
  isHighDensityTask,
  shouldTriggerSecondCandidate,
  shouldUseReasonerEntry,
} from "../src/core/gating.js";
import { TaskLedger } from "../src/core/ledger.js";
import { toWireMessages, toWireTools } from "../src/providers/openai-compat.js";
import { PriorityRateLimiter } from "../src/providers/types.js";
import { editFileTool, readFileTool, rollbackWorkspaceSnapshots, writeFileTool } from "../src/tools/fs-edit.js";
import { runShellTool, smartTruncateOutput } from "../src/tools/shell.js";
import { codeOutlineTool, verifyFileSyntax } from "../src/tools/syntax-outline.js";
import { repairAndParseToolArgs, type ToolExecutionContext } from "../src/tools/types.js";

describe("Canonical IR & Provider Isolation", () => {
  it("strips reasoning_content when forwarding to a different provider lane", () => {
    const wireForGlm = toWireMessages(
      [
        {
          role: "assistant",
          content: "done",
          reasoningContent: "secret deepseek chain of thought",
          providerOrigin: "deepseek",
          createdAt: 1,
        },
      ],
      "glm",
      { forwardSameProviderReasoning: true }
    );
    expect(wireForGlm[0].reasoning_content).toBeUndefined();

    const wireForDeepSeek = toWireMessages(
      [
        {
          role: "assistant",
          content: "done",
          reasoningContent: "same-lane thought",
          providerOrigin: "deepseek",
          createdAt: 1,
        },
      ],
      "deepseek",
      { forwardSameProviderReasoning: true }
    );
    expect(wireForDeepSeek[0].reasoning_content).toBe("same-lane thought");
  });

  it("serializes tool schemas deterministically regardless of input order", () => {
    const t1 = { name: "z_tool", description: "z", sideEffectLevel: "L0" as const, parameters: { b: 1, a: 2 } };
    const t2 = { name: "a_tool", description: "a", sideEffectLevel: "L1" as const, parameters: { d: 3, c: 4 } };
    expect(JSON.stringify(toWireTools([t1, t2]))).toBe(JSON.stringify(toWireTools([t2, t1])));
  });

  it("enforces sliding-window RPM rate limit with main-lane priority", async () => {
    const limiter = new PriorityRateLimiter(2, 2, 150);
    const t0 = Date.now();
    const r1 = await limiter.acquire("main");
    r1();
    const r2 = await limiter.acquire("sub");
    r2();
    // 3rd acquire must wait for 150ms sliding window
    const r3 = await limiter.acquire("main");
    r3();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(120);
  });
});

describe("KV-Friendly Context, Hysteresis Masking & Cancel-Safe Recovery", () => {
  it("heals dangling tool calls after Ctrl+C / abort", () => {
    const ctx = new LaneContext("main", "deepseek", "Static system prompt", ["Never touch auth.go"]);
    ctx.append({
      role: "assistant",
      content: "",
      toolCalls: [{ id: "tc_1", name: "run_shell", argumentsJson: '{"command":"npm test"}' }],
    });
    const healed = ctx.healDanglingToolCalls();
    expect(healed).toBe(1);
    const msgs = ctx.getMessages();
    expect(msgs[msgs.length - 1].role).toBe("tool");
    expect(msgs[msgs.length - 1].content).toContain("cancelled_by_user");
    expect(msgs[0].content).toContain("Never touch auth.go");
  });

  it("preserves immutable prefix on poisoning reset and session restore", () => {
    const ctx = new LaneContext("main", "deepseek", "Static system", ["No new deps"]);
    const prefixBefore = ctx.getMessages()[0].content;
    ctx.append({ role: "user", content: "bad attempt 1" });
    ctx.resetFromCheckpoint(
      {
        goalAndAcceptance: ["Fix parser"],
        hardConstraints: ["No new deps"],
        verifiedPointers: [{ path: "src/parser.ts", lines: "10-20", note: "bug here" }],
        ruledOut: [{ hypothesis: "Regex issue", evidence: "Unit test passed" }],
      },
      "DOOM_LOOP_ERROR"
    );
    expect(ctx.getMessages()[0].content).toBe(prefixBefore);
    expect(ctx.getMessages()).toHaveLength(2);
  });

  it("enforces hysteresis watermarks and turn cooldown on observation masking (V0.2 P0 #2)", () => {
    const ctx = new LaneContext("main", "deepseek", "Static", [], {
      recentVerbatimCount: 2,
      maskThresholdChars: 100,
      highWatermarkChars: 500,
      lowWatermarkChars: 200,
      maskCooldownTurns: 5,
    });
    ctx.append({ role: "tool", toolCallId: "t1", toolName: "read_file", content: "A".repeat(300) });
    ctx.append({ role: "tool", toolCallId: "t2", toolName: "read_file", content: "B".repeat(300) });
    ctx.append({ role: "user", content: "recent 1" });
    ctx.append({ role: "assistant", content: "recent 2" });

    // Turn 1 exceeds highWatermark -> masks batch
    expect(ctx.applyHysteresisMasking(1)).toBeGreaterThanOrEqual(1);
    // Turn 2 is within cooldown -> MUST NOT mutate prefix again
    ctx.append({ role: "tool", toolCallId: "t3", toolName: "read_file", content: "C".repeat(400) });
    expect(ctx.applyHysteresisMasking(2)).toBe(0);
  });
});

describe("Ledger & Triple Hard Circuit Breakers", () => {
  it("trips on identical error streak and USD budget cap", () => {
    const ledger = new TaskLedger({
      maxUsdPerTask: 0.5,
      maxWallClockSec: 600,
      maxIdenticalErrorStreak: 3,
      maxReadOnlyStreak: 8,
    });
    ledger.recordToolOutcome({ isError: true, errorText: "TS2304: Cannot find name foo", isWriteTool: false });
    ledger.recordToolOutcome({ isError: true, errorText: "TS2304: Cannot find name foo", isWriteTool: false });
    expect(ledger.checkCircuitBreakers().tripped).toBe(false);
    ledger.recordToolOutcome({ isError: true, errorText: "TS2304: Cannot find name foo", isWriteTool: false });
    const trip = ledger.checkCircuitBreakers();
    expect(trip.tripped).toBe(true);
    if (trip.tripped) expect(trip.code).toBe("DOOM_LOOP_ERROR");

    ledger.resetDoomLoopCounters();
    ledger.recordUsage({
      provider: "deepseek",
      model: "deepseek-chat",
      inputTokens: 10000,
      cachedInputTokens: 9000,
      outputTokens: 500,
      ttftMs: 200,
      totalMs: 800,
      estimatedUsd: 0.6,
      serverReportedUsage: true,
    });
    const budgetTrip = ledger.checkCircuitBreakers();
    expect(budgetTrip.tripped).toBe(true);
    if (budgetTrip.tripped) expect(budgetTrip.code).toBe("BUDGET_EXCEEDED");
    expect(ledger.kvCacheSummary.deepseek.hitRate).toBeCloseTo(0.9);
  });

  it("formats a telemetry summary with per-provider calls and KV hit percentage", () => {
    const ledger = new TaskLedger({
      maxUsdPerTask: 5.0,
      maxWallClockSec: 600,
      maxIdenticalErrorStreak: 3,
      maxReadOnlyStreak: 8,
    });
    ledger.recordUsage({
      provider: "deepseek",
      model: "deepseek-chat",
      inputTokens: 10000,
      cachedInputTokens: 8000,
      outputTokens: 200,
      ttftMs: 100,
      totalMs: 500,
      estimatedUsd: 0.25,
      serverReportedUsage: true,
    });
    const lines = ledger.formatTelemetrySummary().split("\n");
    expect(lines[0]).toBe("total_usd=$0.2500");
    expect(lines[2]).toContain("deepseek: calls=1 kv_hit=80.0%");
  });
});

describe("Deterministic Tools, Code Intelligence & Side-Effect Guards", () => {
  it("repairs trailing-comma JSON tool arguments", () => {
    const repaired = repairAndParseToolArgs('```json\n{"path": "a.ts",}\n```');
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.repaired).toBe(true);
      expect(repaired.args.path).toBe("a.ts");
    }
  });

  it("detects external edits, validates syntax, and rolls back L1 snapshots (V0.3)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-test-"));
    const targetFile = path.join(tmpDir, "demo.mjs");
    fs.writeFileSync(targetFile, "export const a = 1;\nexport const b = 2;\n", "utf8");

    const ctx: ToolExecutionContext = {
      workspaceDir: tmpDir,
      fileHashes: new Map(),
      rollbackSnapshots: new Map(),
    };
    await readFileTool.execute({ path: "demo.mjs" }, ctx);

    // Simulate external edit
    fs.writeFileSync(targetFile, "export const a = 999;\nexport const b = 2;\n", "utf8");
    const conflict = await editFileTool.execute(
      { path: "demo.mjs", target: "export const b = 2;", replacement: "export const b = 3;" },
      ctx
    );
    expect(conflict.isError).toBe(true);
    expect(conflict.content).toContain("EXTERNAL_FILE_CHANGED");

    // Re-read and write broken JS syntax -> triggers SYNTAX_WARNING
    await readFileTool.execute({ path: "demo.mjs" }, ctx);
    const broken = await editFileTool.execute(
      { path: "demo.mjs", target: "export const b = 2;", replacement: "export const b = (((" },
      ctx
    );
    expect(broken.content).toContain("SYNTAX_WARNING");

    // Rollback restores pre-edit state cleanly
    expect(rollbackWorkspaceSnapshots(ctx)).toBe(1);
    expect(fs.readFileSync(targetFile, "utf8")).toContain("export const b = 2;");

    // Write new file and verify rollback deletes newly created file
    await writeFileTool.execute({ path: "new.json", content: '{"ok": true}' }, ctx);
    expect(verifyFileSyntax(path.join(tmpDir, "new.json"), '{"ok": true}').ok).toBe(true);
    expect(rollbackWorkspaceSnapshots(ctx)).toBe(1);
    expect(fs.existsSync(path.join(tmpDir, "new.json"))).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("extracts symbol outlines via code_outline (V0.3)", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-outline-"));
    const file = path.join(tmpDir, "sample.ts");
    fs.writeFileSync(file, "export interface User { id: string }\nexport class AuthService {\n  login() {}\n}\n", "utf8");
    const res = await codeOutlineTool.execute({ path: "sample.ts" }, { workspaceDir: tmpDir, fileHashes: new Map() });
    expect(res.isError).toBe(false);
    expect(res.content).toContain("L1: export interface User");
    expect(res.content).toContain("L2: export class AuthService");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks L2 shell commands and preserves tail errors on truncation", async () => {
    const ctx: ToolExecutionContext = { workspaceDir: process.cwd(), fileHashes: new Map() };
    const blocked = await runShellTool.execute({ command: "git push origin main" }, ctx);
    expect(blocked.isError).toBe(true);
    expect(blocked.content).toContain("BLOCKED_L2_ACTION");

    const longLog = `${"PASS line\n".repeat(1000)}FINAL_FAIL: AssertionError at line 42`;
    const truncated = smartTruncateOutput(longLog, 500);
    expect(truncated).toContain("FINAL_FAIL: AssertionError at line 42");

    // V0.5 P0 #1: pipefail must propagate upstream non-zero exit code through pipes (e.g. unittest ... | tail)
    const pipedFail = await runShellTool.execute({ command: "false | cat" }, ctx);
    expect(pipedFail.isError).toBe(true);
    expect(pipedFail.exitCode).not.toBe(0);

    // V0.8.2: workspace boundary guard blocks forbidden host benchmark paths
    const boundaryCtx: ToolExecutionContext = {
      ...ctx,
      blockedCommandPatterns: [/polyglot-benchmark/i],
    };
    const boundaryBlocked = await runShellTool.execute({ command: "ls /tmp/polyglot-benchmark" }, boundaryCtx);
    expect(boundaryBlocked.isError).toBe(true);
    expect(boundaryBlocked.content).toContain("BLOCKED_WORKSPACE_BOUNDARY");
  });

  it("counts BOTH tracked diffs and newly created untracked files for Critic gating (V0.2 P0 #1)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-gate-"));
    fs.writeFileSync(path.join(tmpDir, "a.ts"), "const a = 1;\n", "utf8");
    expect(countWorkspaceSourceFiles(tmpDir)).toBe(1);

    execSync("git init -b main && git add -A && git commit -m 'init'", {
      cwd: tmpDir,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@local",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@local",
      },
    });
    // Create brand-new untracked file (no tracked modification)
    fs.writeFileSync(path.join(tmpDir, "brand_new.ts"), "export const x = 1;\nexport const y = 2;\n", "utf8");
    const stats = inspectGitDiffStats(tmpDir);
    expect(stats.changedFiles).toBe(1);
    expect(stats.changedLines).toBeGreaterThanOrEqual(2);
    expect(stats.untrackedFiles).toContain("brand_new.ts");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("falls back to L1 rollbackSnapshots in non-git workspaces and catches real TS syntax errors (V0.4.1)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-nongit-"));
    const tsFile = path.join(tmpDir, "bad.ts");
    const brokenTs = "export function foo(x: number { return x + 1; }\n";
    fs.writeFileSync(tsFile, brokenTs, "utf8");

    const syn = verifyFileSyntax(tsFile, brokenTs);
    expect(syn.ok).toBe(false);
    expect(syn.error).toContain("TS syntax error");

    const snapshots = new Map<string, string | null>([[tsFile, null]]);
    const stats = inspectGitDiffStats(tmpDir, snapshots);
    expect(stats.changedFiles).toBe(1);
    expect(stats.untrackedFiles).toContain("bad.ts");
    const fallbackDiff = buildFallbackDiffFromSnapshots(tmpDir, snapshots);
    expect(fallbackDiff).toContain("+++ b/bad.ts");
    expect(isHighDensityTask("Fix parseCsv per RFC 4180")).toBe(true);
    expect(isHighDensityTask("Update README typo")).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("captures and restores Pre-Critic transactional checkpoint on broken rework (V0.4.3)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-ckpt-"));
    const f = path.join(tmpDir, "ok.mjs");
    fs.writeFileSync(f, "export const x = 42;\n", "utf8");
    const tracked = new Map<string, string | null>([[f, "export const x = 0;\n"]]);

    const ckpt = captureWorkspaceCheckpoint(tmpDir, "node -e 'process.exit(0)'", tracked);
    expect(ckpt.verifiedPassed).toBe(true);

    // Simulate broken rework
    fs.writeFileSync(f, "export const x = BROKEN(((\n", "utf8");
    expect(restoreWorkspaceCheckpoint(ckpt)).toBe(1);
    expect(fs.readFileSync(f, "utf8")).toBe("export const x = 42;\n");

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("records Langfuse-compatible prism.trace.v1 spans and normalizes DSH events (V0.4.4)", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-trace-unit-"));
    const tracer = new TraceCollector("PRISM_CROSS", "prism.runTask · python/bowling", "python/bowling");
    const genId = tracer.startSpan({ name: "Turn 1", type: "generation", layer: "Worker", provider: "deepseek", model: "deepseek-chat" });
    const toolId = tracer.startSpan({ parentId: genId, name: "tool:run_shell", type: "tool", layer: "Tool" });
    tracer.endSpan(toolId, { status: "warn", metadata: { maskedShellFailure: true } });
    tracer.endSpan(genId, { status: "ok", tokens: { input: 1000, cached: 800, output: 120 }, costUsd: 0.0012 });

    const doc = tracer.finalize("ok", 0.0012, "done");
    const outPath = tracer.writeJson(path.join(tmpDir, "trace.json"), doc);
    expect(fs.existsSync(outPath)).toBe(true);
    expect(doc.schemaVersion).toBe("prism.trace.v1");
    expect(doc.spans.length).toBe(3);
    expect(doc.spans[2].parentId).toBe(genId);

    const dshDoc = buildDshTraceDocument(
      "python/bowling",
      [
        { type: "status", phase: "step_start", turn: 1, step: 1 },
        { type: "thinking", text: "analyze frames" },
        { type: "tool_call", callId: "c1", tool: "bash", input: { command: "ls" } },
        { type: "tool_result", callId: "c1", status: "completed", result: "bowling.py" },
        { type: "status", phase: "step_end", turn: 1, step: 1, usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 50 } },
      ],
      3.5,
      true
    );
    expect(dshDoc.schemaVersion).toBe("prism.trace.v1");
    expect(dshDoc.spans.some((s) => s.type === "thinking")).toBe(true);
    expect(dshDoc.spans.some((s) => s.type === "tool" && s.name === "tool:bash")).toBe(true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces 0-test guard, adversarial error classification, and Dual-Entry routing (V0.6 P0+P1)", () => {
    // 0-Test False-Green Guard
    expect(hasZeroTestsExecuted("running 0 tests\ntest result: ok. 0 passed; 0 failed")).toBe(true);
    expect(
      hasZeroTestsExecuted(
        "running 5 tests\ntest result: ok. 5 passed; 0 failed\nDoc-tests foo\nrunning 0 tests\ntest result: ok. 0 passed; 0 failed"
      )
    ).toBe(false);

    // Adversarial compile vs runtime classification
    expect(classifyAdversarialRunError("rust", "error[E0425]: cannot find value\nerror: could not compile `foo`")).toBe(
      "compile_error"
    );
    expect(
      classifyAdversarialRunError("rust", "thread 't1' panicked at assertion failed\ntest result: FAILED. 0 passed; 1 failed")
    ).toBe("runtime_failure");
    expect(extractCodeBlock("```rust\n#[test]\nfn a() {}\n```")).toBe("#[test]\nfn a() {}");

    // Dual-Entry Routing classifier (generic structural signal only, no task-specific heuristics)
    expect(shouldUseReasonerEntry("Update README typo").useReasoner).toBe(false);
    expect(shouldUseReasonerEntry("Solve rust doubly-linked-list").useReasoner).toBe(false);

    // Adaptive Best-of-2 Gating (V0.7.1)
    expect(
      shouldTriggerSecondCandidate({
        passedVerifier: true,
        reasonerEscalated: false,
        criticReworked: false,
        highUncertaintyMode: true,
        diffLines: 140,
      }).trigger
    ).toBe(false);
    expect(
      shouldTriggerSecondCandidate({
        passedVerifier: false,
        reasonerEscalated: false,
        criticReworked: false,
        highUncertaintyMode: false,
        diffLines: 20,
      }).trigger
    ).toBe(true);
    expect(
      shouldTriggerSecondCandidate({
        passedVerifier: true,
        reasonerEscalated: false,
        criticReworked: false,
        highUncertaintyMode: true,
        diffLines: 260,
      }).trigger
    ).toBe(true);
  });

  it("prunes superseded failing shell outputs (#3) and preserves first error anchor on truncation (#5) (V0.8)", () => {
    const ctx = new LaneContext("main", "deepseek", "static", [], { maskCooldownTurns: 2 });
    const bigFail = (n: number) => `exit_code=1\nerror[E000${n}]: sample failure\n${"detail line\n".repeat(40)}`;
    ctx.append({ role: "tool", toolCallId: "t1", toolName: "run_shell", content: bigFail(1) });
    ctx.append({ role: "tool", toolCallId: "r1", toolName: "read_file", content: "source code ".repeat(60) });
    ctx.append({ role: "tool", toolCallId: "t2", toolName: "run_shell", content: bigFail(2) });
    ctx.append({ role: "tool", toolCallId: "t3", toolName: "run_shell", content: bigFail(3) });

    const pruned = ctx.pruneSupersededShellErrors(5, 2);
    expect(pruned).toBe(1);
    const msgs = ctx.getMessages();
    expect(msgs[1].content).toContain("[SUPERSEDED_SHELL_ERROR");
    expect(msgs[2].content).toContain("source code"); // read_file untouched
    expect(msgs[3].content).toContain("error[E0002]"); // recent 2 kept verbatim
    expect(msgs[4].content).toContain("error[E0003]");

    // #5 Error-First Shell Truncation preserves middle primary error anchor
    const noisyBuild = `${"Compiling crate...\n".repeat(200)}error[E0382]: borrow of moved value: \`x\`\n  --> src/lib.rs:42:5\n${"warning: unused\n".repeat(300)}error: could not compile`;
    const cut = smartTruncateOutput(noisyBuild, 1200, true);
    expect(cut).toContain("error[E0382]: borrow of moved value");
    expect(cut).toContain("error: could not compile");

    // V0.8.4 Critic diff compaction folds inline #[cfg(test)] blocks while keeping production code intact
    const rustDiff = [
      "diff --git a/src/lib.rs b/src/lib.rs",
      "+++ b/src/lib.rs",
      "+pub fn solve(s: &str) -> bool { s.contains(\"==\") }",
      "+#[cfg(test)]",
      "+mod tests {",
      "+    #[test]",
      "+    fn t1() { assert!(super::solve(\"a == b\")); }",
      "+}",
    ].join("\n");
    const compacted = compactDiffForCritic(rustDiff, 12_000);
    expect(compacted).toContain('pub fn solve(s: &str) -> bool { s.contains("==") }');
    expect(compacted).toContain("5 lines of inline #[cfg(test)] self-tests omitted");
    expect(compacted).not.toContain("fn t1()");
  });
});
