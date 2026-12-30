import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { PrismEngine } from "../src/core/engine.js";

type Lang = "python" | "go";
type GroupId = "G2_SINGLE_DEEPSEEK" | "G3_CROSS_GLM4PLUS";

interface PolyglotExercise {
  id: string;
  lang: Lang;
  slug: string;
  srcDir: string;
  solutionFiles: string[];
  testFiles: string[];
  instructions: string;
  verifyCmd: string;
}

interface PolyglotTrial {
  group: GroupId;
  id: string;
  lang: Lang;
  passed: boolean;
  usd: number;
  elapsedSec: number;
  deepseekKvHitRate: number;
  criticTriggered: boolean;
  criticRounds: number;
  trippedBreaker?: string;
}

function loadPolyglotSplit(rootDir: string, perLang = 16): PolyglotExercise[] {
  const out: PolyglotExercise[] = [];
  for (const lang of ["python", "go"] as Lang[]) {
    const practiceDir = path.join(rootDir, lang, "exercises", "practice");
    const slugs = fs
      .readdirSync(practiceDir)
      .filter((d) => fs.statSync(path.join(practiceDir, d)).isDirectory())
      .sort()
      .slice(0, perLang);

    for (const slug of slugs) {
      const srcDir = path.join(practiceDir, slug);
      const metaCfg = JSON.parse(fs.readFileSync(path.join(srcDir, ".meta", "config.json"), "utf8")) as {
        files: { solution?: string[]; test?: string[] };
      };
      const docsDir = path.join(srcDir, ".docs");
      const instrParts: string[] = [];
      for (const docName of ["introduction.md", "instructions.md", "instructions.append.md"]) {
        const p = path.join(docsDir, docName);
        if (fs.existsSync(p)) instrParts.push(fs.readFileSync(p, "utf8").trim());
      }

      const solutionFiles = metaCfg.files.solution ?? [];
      const testFiles = metaCfg.files.test ?? [];
      const verifyCmd =
        lang === "python"
          ? `python3 -m unittest discover -s . -p "*_test.py"`
          : `go test ./...`;

      out.push({
        id: `${lang}/${slug}`,
        lang,
        slug,
        srcDir,
        solutionFiles,
        testFiles,
        instructions: instrParts.join("\n\n"),
        verifyCmd,
      });
    }
  }
  return out;
}

/**
 * Copies exercise into an isolated temp Git repo WITHOUT `.meta/` (prevents peeking at example solutions).
 */
function materializeExercise(ex: PolyglotExercise): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-poly-${ex.lang}-${ex.slug}-`));
  const copyFiltered = (from: string, to: string) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name === ".meta" || entry.name === ".git") continue;
      const src = path.join(from, entry.name);
      const dst = path.join(to, entry.name);
      if (entry.isDirectory()) copyFiltered(src, dst);
      else fs.copyFileSync(src, dst);
    }
  };
  copyFiltered(ex.srcDir, tmpDir);

  execSync("git init -b main && git add -A && git commit -m 'init polyglot exercise'", {
    cwd: tmpDir,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Prism Eval",
      GIT_AUTHOR_EMAIL: "eval@prism.local",
      GIT_COMMITTER_NAME: "Prism Eval",
      GIT_COMMITTER_EMAIL: "eval@prism.local",
    },
  });
  return tmpDir;
}

/**
 * Restores pristine official test files before grading so test-cheating is impossible.
 */
function gradeExercise(workDir: string, ex: PolyglotExercise): boolean {
  for (const rel of ex.testFiles) {
    const src = path.join(ex.srcDir, rel);
    const dst = path.join(workDir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
  // Also restore Go cases_test.go if present
  const casesSrc = path.join(ex.srcDir, "cases_test.go");
  if (fs.existsSync(casesSrc)) fs.copyFileSync(casesSrc, path.join(workDir, "cases_test.go"));

  try {
    execSync(ex.verifyCmd, { cwd: workDir, stdio: "pipe", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

async function runSingleTrial(group: GroupId, ex: PolyglotExercise, envPath: string): Promise<PolyglotTrial> {
  const workDir = materializeExercise(ex);
  const config = loadConfig(workDir, envPath);
  config.maxUsdPerTask = 0.5;
  config.maxWallClockSec = 180;

  const engine = new PrismEngine(config);
  const prompt = [
    `Solve the ${ex.lang} programming exercise "${ex.slug}" according to the official specification below.`,
    `Edit ONLY the solution file(s): ${ex.solutionFiles.join(", ")}.`,
    `Verify your solution by running: \`${ex.verifyCmd}\``,
    "",
    "--- SPECIFICATION ---",
    ex.instructions,
  ].join("\n");

  try {
    const res = await engine.runTask({
      task: prompt,
      hardConstraints: [
        `Do NOT modify test files (${ex.testFiles.join(", ")})`,
        `All official tests in \`${ex.verifyCmd}\` must pass`,
      ],
      enableExploreSubAgent: group === "G3_CROSS_GLM4PLUS",
      enableCriticReview: group === "G3_CROSS_GLM4PLUS",
      maxMainTurns: 14,
      thinkingBudget: "medium",
    });

    const passed = gradeExercise(workDir, ex);
    return {
      group,
      id: ex.id,
      lang: ex.lang,
      passed,
      usd: res.totalUsd,
      elapsedSec: res.elapsedSec,
      deepseekKvHitRate: res.kvCacheSummary.deepseek.hitRate,
      criticTriggered: res.gating.criticTriggered,
      criticRounds: res.criticReports.length,
      trippedBreaker: res.trippedBreaker,
    };
  } catch (err) {
    return {
      group,
      id: ex.id,
      lang: ex.lang,
      passed: false,
      usd: 0,
      elapsedSec: 0,
      deepseekKvHitRate: 0,
      criticTriggered: false,
      criticRounds: 0,
      trippedBreaker: `ERROR: ${(err as Error).message.slice(0, 120)}`,
    };
  } finally {
    engine.close();
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return results;
}

function writeReport(results: PolyglotTrial[], outDir: string): void {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "polyglot-32.json"), JSON.stringify(results, null, 2), "utf8");

  const groups: GroupId[] = ["G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"];
  const summaryRows = groups.map((g) => {
    const rows = results.filter((r) => r.group === g);
    const n = rows.length || 1;
    const passed = rows.filter((r) => r.passed).length;
    const pyPass = rows.filter((r) => r.lang === "python" && r.passed).length;
    const pyTotal = rows.filter((r) => r.lang === "python").length;
    const goPass = rows.filter((r) => r.lang === "go" && r.passed).length;
    const goTotal = rows.filter((r) => r.lang === "go").length;
    const avgUsd = rows.reduce((s, r) => s + r.usd, 0) / n;
    const avgSec = rows.reduce((s, r) => s + r.elapsedSec, 0) / n;
    const avgKv = (rows.reduce((s, r) => s + r.deepseekKvHitRate, 0) / n) * 100;
    const criticHits = rows.filter((r) => r.criticTriggered).length;
    return `| ${g} | ${passed}/${rows.length} (${((passed / n) * 100).toFixed(1)}%) | ${pyPass}/${pyTotal} | ${goPass}/${goTotal} | $${avgUsd.toFixed(4)} | ${avgSec.toFixed(1)}s | ${avgKv.toFixed(1)}% | ${criticHits} |`;
  });

  const md = [
    "# Aider Polyglot Official Public Benchmark (32 Tasks: 16 Python + 16 Go)",
    "",
    `Generated: ${new Date().toISOString()}`,
    `Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)`,
    "",
    "## Summary",
    "",
    "| Group | Total Resolve | Python (16) | Go (16) | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic Triggered |",
    "| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |",
    ...summaryRows,
    "",
    "## Per-Task Breakdown",
    "",
    "| Task | G2 Pass / Cost / KV | G3 Pass / Cost / KV / Critic |",
    "| :--- | :---: | :---: |",
  ];

  const taskIds = [...new Set(results.map((r) => r.id))].sort();
  for (const id of taskIds) {
    const g2 = results.find((r) => r.id === id && r.group === "G2_SINGLE_DEEPSEEK");
    const g3 = results.find((r) => r.id === id && r.group === "G3_CROSS_GLM4PLUS");
    const fmt = (r?: PolyglotTrial) =>
      r ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}%` : "-";
    const fmt3 = (r?: PolyglotTrial) =>
      r
        ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}% / C=${r.criticTriggered ? "ON" : "OFF"}`
        : "-";
    md.push(`| \`${id}\` | ${fmt(g2)} | ${fmt3(g3)} |`);
  }

  fs.writeFileSync(path.join(outDir, "polyglot-32.md"), md.join("\n") + "\n", "utf8");
}

async function main(): Promise<void> {
  const polyRoot = path.resolve(process.cwd(), "eval/polyglot-benchmark");
  const envPath = path.resolve(process.cwd(), ".env");
  const outDir = path.resolve(process.cwd(), "eval/results");
  const perLang = Number(process.argv[2] ?? "16");
  const concurrency = Number(process.argv[3] ?? "4");

  const exercises = loadPolyglotSplit(polyRoot, perLang);
  console.log(`=== Aider Polyglot Public Benchmark (${exercises.length} tasks: ${perLang} Python + ${perLang} Go, conc=${concurrency}) ===\n`);

  const allResults: PolyglotTrial[] = [];

  for (const group of ["G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"] as GroupId[]) {
    console.log(`\n--- Running ${group} (${exercises.length} tasks) ---`);
    const groupResults = await runPool(exercises, concurrency, async (ex) => {
      const rec = await runSingleTrial(group, ex, envPath);
      console.log(
        `[${group}] ${rec.id.padEnd(28)} ${rec.passed ? "PASS" : "FAIL"} | $${rec.usd.toFixed(4)} | ${rec.elapsedSec.toFixed(1)}s | kv=${(rec.deepseekKvHitRate * 100).toFixed(1)}% | critic=${rec.criticTriggered}`
      );
      return rec;
    });
    allResults.push(...groupResults);
    writeReport(allResults, outDir);
  }

  console.log(`\nFinal report saved to ${path.join(outDir, "polyglot-32.md")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
