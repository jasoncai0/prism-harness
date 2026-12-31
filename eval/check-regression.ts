import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

interface TrialRow {
  group: string;
  id: string;
  passed: boolean;
  usd?: number;
  elapsedSec?: number;
  tracePath?: string;
}

function loadRows(spec: string): TrialRow[] {
  if (spec.includes(":") && !fs.existsSync(spec)) {
    // Git revision spec, e.g. "HEAD~1:eval/results/polyglot-rust-27-hidden.json"
    const raw = execSync(`git show "${spec}"`, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
    return JSON.parse(raw) as TrialRow[];
  }
  return JSON.parse(fs.readFileSync(path.resolve(spec), "utf8")) as TrialRow[];
}

function main(): void {
  const baselineSpec = process.argv[2] ?? "HEAD~1:eval/results/polyglot-rust-27-hidden.json";
  const currentSpec = process.argv[3] ?? "eval/results/polyglot-rust-27-hidden.json";
  const groupFilter = process.argv[4] ?? "G3_CROSS_GLM4PLUS";

  const baseRows = loadRows(baselineSpec).filter((r) => r.group === groupFilter);
  const curRows = loadRows(currentSpec).filter((r) => r.group === groupFilter);

  const baseMap = new Map(baseRows.map((r) => [r.id, r]));
  const curMap = new Map(curRows.map((r) => [r.id, r]));

  const regressions: Array<{ id: string; prev: TrialRow; cur: TrialRow }> = [];
  const gains: Array<{ id: string; prev: TrialRow; cur: TrialRow }> = [];

  for (const [id, prev] of baseMap.entries()) {
    const cur = curMap.get(id);
    if (!cur) continue;
    if (prev.passed && !cur.passed) regressions.push({ id, prev, cur });
    if (!prev.passed && cur.passed) gains.push({ id, prev, cur });
  }

  const basePass = baseRows.filter((r) => r.passed).length;
  const curPass = curRows.filter((r) => r.passed).length;

  console.log(`=== Anti-Regression Diff Gate (${groupFilter}) ===`);
  console.log(`Baseline (${baselineSpec}): ${basePass}/${baseRows.length}`);
  console.log(`Current  (${currentSpec}):  ${curPass}/${curRows.length}`);
  console.log(`Gains (FAIL -> PASS):       +${gains.length} (${gains.map((g) => g.id).join(", ") || "none"})`);
  console.log(`Regressions (PASS -> FAIL): -${regressions.length}`);

  if (regressions.length > 0) {
    console.log("\n[REGRESSION ALERT] Investigate these persisted traces before accepting the tuning change:");
    for (const r of regressions) {
      console.log(`  - ${r.id} | prev=${r.prev.elapsedSec?.toFixed(1) ?? "?"}s -> cur=${r.cur.elapsedSec?.toFixed(1) ?? "?"}s | trace=${r.cur.tracePath ?? "(missing)"}`);
    }
    process.exitCode = 1;
  } else {
    console.log("\nOK: Zero regressions detected.");
  }
}

main();
