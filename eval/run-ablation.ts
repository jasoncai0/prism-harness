import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { PrismEngine } from "../src/core/engine.js";
import { EVAL_TASKS, materializeTaskRepo, runHiddenVerifier, type EvalTask } from "./tasks.js";

type GroupId = "G2_SINGLE_PRISM" | "G3_CROSS_MODEL";

interface TrialRecord {
  group: GroupId;
  taskId: string;
  passed: boolean;
  usd: number;
  elapsedSec: number;
  deepseekKvHitRate: number;
  diffLines: number;
  criticRounds: number;
  exploreTriggered: boolean;
  criticTriggered: boolean;
  trippedBreaker?: string;
}

async function runGroupTask(group: GroupId, task: EvalTask, envPath: string): Promise<TrialRecord> {
  const repoDir = materializeTaskRepo(task);
  const config = loadConfig(repoDir, envPath);
  config.maxUsdPerTask = 0.5;
  config.maxWallClockSec = 180;

  const engine = new PrismEngine(config);
  try {
    const res = await engine.runTask({
      task: task.prompt,
      hardConstraints: task.hardConstraints,
      enableExploreSubAgent: group === "G3_CROSS_MODEL",
      enableCriticReview: group === "G3_CROSS_MODEL",
      maxMainTurns: 12,
      thinkingBudget: "medium",
    });

    const verification = runHiddenVerifier(repoDir, task);
    return {
      group,
      taskId: task.id,
      passed: verification.passed,
      usd: res.totalUsd,
      elapsedSec: res.elapsedSec,
      deepseekKvHitRate: res.kvCacheSummary.deepseek.hitRate,
      diffLines: verification.diffLines,
      criticRounds: res.criticReports.length,
      exploreTriggered: res.gating.exploreTriggered,
      criticTriggered: res.gating.criticTriggered,
      trippedBreaker: res.trippedBreaker,
    };
  } finally {
    engine.close();
    fs.rmSync(repoDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const envPath = path.resolve(process.cwd(), ".env");
  const groups: GroupId[] = ["G2_SINGLE_PRISM", "G3_CROSS_MODEL"];
  const results: TrialRecord[] = [];

  console.log("=== Prism Phase 0 Controlled Ablation (G2 Single-Model vs G3 Gated Cross-Model) ===\n");

  for (const task of EVAL_TASKS) {
    for (const group of groups) {
      process.stdout.write(`Running ${group} on ${task.id}... `);
      const rec = await runGroupTask(group, task, envPath);
      results.push(rec);
      console.log(
        `${rec.passed ? "PASS" : "FAIL"} | usd=$${rec.usd.toFixed(4)} | ${rec.elapsedSec.toFixed(1)}s | ds_kv=${(rec.deepseekKvHitRate * 100).toFixed(1)}% | diff=${rec.diffLines}L | gate(E=${rec.exploreTriggered},C=${rec.criticTriggered})`
      );
    }
  }

  const resultsDir = path.resolve(process.cwd(), "eval/results");
  fs.mkdirSync(resultsDir, { recursive: true });

  const lines = [
    "# Prism Phase 0 Ablation Report (G2 vs G3 Gated)",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "| Group | Task | Pass | Cost (USD) | Time (s) | DeepSeek KV Hit | Diff Lines | Explore Gate | Critic Gate |",
    "| :--- | :--- | :---: | ---: | ---: | ---: | ---: | :---: | :---: |",
    ...results.map(
      (r) =>
        `| ${r.group} | ${r.taskId} | ${r.passed ? "PASS" : "FAIL"} | $${r.usd.toFixed(4)} | ${r.elapsedSec.toFixed(1)} | ${(r.deepseekKvHitRate * 100).toFixed(1)}% | ${r.diffLines} | ${r.exploreTriggered ? "ON" : "OFF"} | ${r.criticTriggered ? "ON" : "OFF"} |`
    ),
  ];

  const reportPath = path.join(resultsDir, "latest-ablation.md");
  fs.writeFileSync(reportPath, lines.join("\n") + "\n", "utf8");
  fs.writeFileSync(path.join(resultsDir, "latest-ablation.json"), JSON.stringify(results, null, 2), "utf8");
  console.log(`\nReport saved to ${reportPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
