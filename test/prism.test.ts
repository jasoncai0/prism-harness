import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LaneContext } from "../src/core/context.js";
import { TaskLedger } from "../src/core/ledger.js";
import { toWireMessages, toWireTools } from "../src/providers/openai-compat.js";
import { editFileTool, readFileTool } from "../src/tools/fs-edit.js";
import { runShellTool, smartTruncateOutput } from "../src/tools/shell.js";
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
});

describe("KV-Friendly Context & Cancel-Safe Recovery", () => {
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
    // Pinned hard constraint stays intact in immutable prefix
    expect(msgs[0].content).toContain("Never touch auth.go");
  });

  it("preserves immutable prefix on poisoning reset", () => {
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
});

describe("Deterministic Tools & Side-Effect Guards", () => {
  it("repairs trailing-comma JSON tool arguments", () => {
    const repaired = repairAndParseToolArgs('```json\n{"path": "a.ts",}\n```');
    expect(repaired.ok).toBe(true);
    if (repaired.ok) {
      expect(repaired.repaired).toBe(true);
      expect(repaired.args.path).toBe("a.ts");
    }
  });

  it("detects external file modifications and rejects ambiguous edits", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-test-"));
    const targetFile = path.join(tmpDir, "demo.ts");
    fs.writeFileSync(targetFile, "const a = 1;\nconst b = 2;\n", "utf8");

    const ctx: ToolExecutionContext = { workspaceDir: tmpDir, fileHashes: new Map() };
    await readFileTool.execute({ path: "demo.ts" }, ctx);

    // Simulate external edit by user in IDE
    fs.writeFileSync(targetFile, "const a = 999;\nconst b = 2;\n", "utf8");
    const conflict = await editFileTool.execute(
      { path: "demo.ts", target: "const b = 2;", replacement: "const b = 3;" },
      ctx
    );
    expect(conflict.isError).toBe(true);
    expect(conflict.content).toContain("EXTERNAL_FILE_CHANGED");

    // Re-read and apply unique edit
    await readFileTool.execute({ path: "demo.ts" }, ctx);
    const ok = await editFileTool.execute(
      { path: "demo.ts", target: "const b = 2;", replacement: "const b = 3;" },
      ctx
    );
    expect(ok.isError).toBe(false);
    expect(fs.readFileSync(targetFile, "utf8")).toContain("const b = 3;");
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks L2 irreversible shell commands and preserves tail errors on truncation", async () => {
    const ctx: ToolExecutionContext = { workspaceDir: process.cwd(), fileHashes: new Map() };
    const blocked = await runShellTool.execute({ command: "git push origin main" }, ctx);
    expect(blocked.isError).toBe(true);
    expect(blocked.content).toContain("BLOCKED_L2_ACTION");

    const longLog = `${"PASS line\n".repeat(1000)}FINAL_FAIL: AssertionError at line 42`;
    const truncated = smartTruncateOutput(longLog, 500);
    expect(truncated).toContain("FINAL_FAIL: AssertionError at line 42");
  });
});
