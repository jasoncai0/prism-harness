#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { runBestOfN } from "./core/best-of-n.js";
import { PrismEngine } from "./core/engine.js";
import type { ProviderId } from "./core/ir.js";

async function runSmokeTest(): Promise<void> {
  const config = loadConfig(process.cwd());
  const engine = new PrismEngine(config);

  console.log("=== Prism Harness Multi-Provider Smoke Test ===\n");
  const ids: ProviderId[] = ["deepseek", "glm", "kimi"];

  for (const id of ids) {
    const adapter = engine.adapters[id];
    if (!adapter.isConfigured()) {
      console.log(`[SKIP] ${id.padEnd(8)} — API key not set in .env`);
      continue;
    }
    try {
      const res = await adapter.complete({
        lane: "main",
        messages: [
          { role: "system", content: "Reply with exactly one word: PONG", createdAt: 0 },
          { role: "user", content: "PING", createdAt: Date.now() },
        ],
        tools: [],
        thinkingBudget: "off",
        maxTokens: 256,
      });
      const hitPct =
        res.usage.inputTokens > 0
          ? ((res.usage.cachedInputTokens / res.usage.inputTokens) * 100).toFixed(1)
          : "0.0";
      const reasonTag = res.reasoningContent ? ` reasoning_chars=${res.reasoningContent.length}` : "";
      console.log(
        `[PASS] ${id.padEnd(8)} model=${res.usage.model} reply="${res.content.trim().slice(0, 40)}"${reasonTag} ttft=${res.usage.ttftMs}ms total=${res.usage.totalMs}ms in=${res.usage.inputTokens} cached=${res.usage.cachedInputTokens}(${hitPct}%) out=${res.usage.outputTokens} usd=$${res.usage.estimatedUsd.toFixed(6)}`
      );
    } catch (err) {
      console.error(`[FAIL] ${id.padEnd(8)} — ${(err as Error).message}`);
    }
  }
  engine.close();
}

function parseFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

async function runCliTask(args: string[]): Promise<void> {
  const enableCritic = args.includes("--critic");
  const enableExplore = args.includes("--explore");
  const forceSubAgents = args.includes("--force-subagents");
  const topology = args.includes("--scheme-a") ? "scheme_a" : "scheme_b";
  const resumeSessionId = parseFlagValue(args, "--resume");
  const bestOfNRaw = parseFlagValue(args, "--best-of-n");
  const verifyCmd = parseFlagValue(args, "--verify");

  const skipValues = new Set([resumeSessionId, bestOfNRaw, verifyCmd].filter(Boolean));
  const task = args.filter((a) => !a.startsWith("--") && !skipValues.has(a)).join(" ").trim();

  if (!task) {
    console.error(
      'Usage: prism run "<task>" [--explore] [--critic] [--force-subagents] [--scheme-a] [--resume <sessId>] [--best-of-n 2 --verify "npm test"]'
    );
    process.exit(1);
  }

  const config = loadConfig(process.cwd());
  const ac = new AbortController();
  process.on("SIGINT", () => {
    console.error("\n[SIGINT] Gracefully aborting current operation...");
    ac.abort();
  });

  if (bestOfNRaw && verifyCmd) {
    const n = Math.max(2, Math.min(4, Number(bestOfNRaw) || 2));
    const bon = await runBestOfN(
      config,
      {
        task,
        topology,
        enableExploreSubAgent: enableExplore,
        enableCriticReview: enableCritic,
        forceSubAgents,
        signal: ac.signal,
        onLog: (line) => console.error(line),
      },
      verifyCmd,
      n
    );
    console.log("\n=== BEST-OF-N SUMMARY ===");
    console.log(`winner=${bon.winnerIndex ?? "none"} total_usd=$${bon.totalUsd.toFixed(4)}`);
    for (const c of bon.candidates) {
      console.log(`  cand#${c.candidateId}: pass=${c.passedVerifier} diff=${c.diffLines}L usd=$${c.usd.toFixed(4)} time=${c.elapsedSec.toFixed(1)}s`);
    }
    return;
  }

  const engine = new PrismEngine(config);
  try {
    const result = await engine.runTask({
      task,
      topology,
      enableExploreSubAgent: enableExplore,
      enableCriticReview: enableCritic,
      forceSubAgents,
      resumeSessionId,
      signal: ac.signal,
      onLog: (line) => console.error(line),
    });

    console.log("\n=== FINAL OUTPUT ===\n");
    console.log(result.finalOutput);
    console.log("\n=== TELEMETRY ===");
    console.log(`session=${result.sessionId} topology=${result.topology} usd=$${result.totalUsd.toFixed(4)} elapsed=${result.elapsedSec.toFixed(1)}s`);
    console.log(
      `  gating: repo_files=${result.gating.workspaceFileCount} explore=${result.gating.exploreTriggered}(${result.gating.exploreReason}) critic=${result.gating.criticTriggered}(${result.gating.criticReason})`
    );
    for (const [provider, s] of Object.entries(result.kvCacheSummary)) {
      if (s.calls > 0) {
        console.log(
          `  ${provider}: calls=${s.calls} in=${s.inputTokens} cached=${s.cachedTokens} kv_hit=${(s.hitRate * 100).toFixed(1)}% usd=$${s.usd.toFixed(4)}`
        );
      }
    }
    if (result.strayUntrackedFiles.length > 0) {
      console.log(`  stray_untracked=${result.strayUntrackedFiles.join(",")}`);
    }
    if (result.trippedBreaker) {
      console.log(`  breaker_tripped=${result.trippedBreaker}`);
    }
  } finally {
    engine.close();
  }
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "smoke") {
    await runSmokeTest();
  } else if (cmd === "run") {
    await runCliTask(rest);
  } else {
    console.log("Prism Cross-Model Coding Harness v0.4 (DeepSeek + GLM + Kimi)");
    console.log("Commands:");
    console.log("  npm run smoke");
    console.log('  npm run dev -- run "<task>" [--explore] [--critic] [--scheme-a] [--resume <sessId>] [--best-of-n 2 --verify "<cmd>"]');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
