import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { loadConfig } from "../src/config.js";
import { PrismEngine } from "../src/core/engine.js";
import { buildDshTraceDocument } from "../src/core/trace.js";

type Lang = "python" | "go";
type GroupId = "DSH_OFFICIAL" | "G2_SINGLE_DEEPSEEK" | "G3_CROSS_GLM4PLUS";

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
  criticRolledBack: boolean;
  reasonerEscalated: boolean;
  criticRounds: number;
  trippedBreaker?: string;
  tracePath?: string;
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

function gradeExercise(workDir: string, ex: PolyglotExercise): boolean {
  for (const rel of ex.testFiles) {
    const src = path.join(ex.srcDir, rel);
    const dst = path.join(workDir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
  const casesSrc = path.join(ex.srcDir, "cases_test.go");
  if (fs.existsSync(casesSrc)) fs.copyFileSync(casesSrc, path.join(workDir, "cases_test.go"));

  try {
    execSync(ex.verifyCmd, { cwd: workDir, stdio: "pipe", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

async function runDshTrial(ex: PolyglotExercise, traceDir: string): Promise<PolyglotTrial> {
  const workDir = materializeExercise(ex);
  const startedAt = Date.now();
  const prompt = [
    `Solve the ${ex.lang} programming exercise "${ex.slug}" according to the official specification below.`,
    `Edit ONLY the solution file(s): ${ex.solutionFiles.join(", ")}. Do NOT modify test files.`,
    `Verify your solution by running: ${ex.verifyCmd}`,
    "",
    "--- SPECIFICATION ---",
    ex.instructions,
  ].join("\n");

  const dshBin = process.env.DSH_BIN ?? path.join(os.homedir(), ".local/bin/dsh");
  let stderrTail = "";
  let stdoutBuf = "";
  const dshEvents: Array<Record<string, unknown>> = [];
  const dshEnv: NodeJS.ProcessEnv = { ...process.env, CI: "true", GIT_PAGER: "cat" };
  delete dshEnv.DEEPSEEK_BASE_URL;
  delete dshEnv.DEEPSEEK_MODEL;

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(
        dshBin,
        ["headless", "--json", "--permission-mode", "workspace-write", "--approval-policy", "never", "-"],
        {
          cwd: workDir,
          detached: true,
          stdio: ["pipe", "pipe", "pipe"],
          env: dshEnv,
        }
      );
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBuf += chunk.toString("utf8");
        let nl: number;
        while ((nl = stdoutBuf.indexOf("\n")) >= 0) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (!line) continue;
          try {
            dshEvents.push(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // ignore non-JSON lines
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-400);
      });
      child.stdin.write(prompt);
      child.stdin.end();

      const timer = setTimeout(() => {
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
        resolve();
      }, 180_000);

      child.on("close", () => {
        clearTimeout(timer);
        resolve();
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const elapsedSec = (Date.now() - startedAt) / 1000;
    const passed = gradeExercise(workDir, ex);
    const credErr = stderrTail.includes("MISSING_CREDENTIAL") ? "DSH_MISSING_CREDENTIAL" : undefined;
    const traceFile = path.join(traceDir, "DSH_OFFICIAL", `${ex.lang}-${ex.slug}.json`);
    fs.mkdirSync(path.dirname(traceFile), { recursive: true });
    fs.writeFileSync(traceFile, JSON.stringify(buildDshTraceDocument(ex.id, dshEvents, elapsedSec, passed), null, 2), "utf8");

    return {
      group: "DSH_OFFICIAL",
      id: ex.id,
      lang: ex.lang,
      passed,
      usd: 0, // DSH headless does not emit USD in plain stdout
      elapsedSec,
      deepseekKvHitRate: 0,
      criticTriggered: false,
      criticRolledBack: false,
      reasonerEscalated: false,
      criticRounds: 0,
      trippedBreaker: credErr,
      tracePath: path.relative(process.cwd(), traceFile),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runPrismTrial(
  group: "G2_SINGLE_DEEPSEEK" | "G3_CROSS_GLM4PLUS",
  ex: PolyglotExercise,
  envPath: string,
  traceDir: string
): Promise<PolyglotTrial> {
  const workDir = materializeExercise(ex);
  const config = loadConfig(workDir, envPath);
  config.maxUsdPerTask = 0.5;
  config.maxWallClockSec = 180;

  const engine = new PrismEngine(config);
  const traceFile = path.join(traceDir, group, `${ex.lang}-${ex.slug}.json`);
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
      taskId: ex.id,
      traceOutPath: traceFile,
      hardConstraints: [
        `Do NOT modify test files (${ex.testFiles.join(", ")})`,
        `All official tests in \`${ex.verifyCmd}\` must pass`,
      ],
      verifyCommand: ex.verifyCmd,
      enableAdaptiveReasoner: group === "G3_CROSS_GLM4PLUS",
      enableExploreSubAgent: group === "G3_CROSS_GLM4PLUS",
      enableCriticReview: group === "G3_CROSS_GLM4PLUS",
      maxMainTurns: 20,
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
      criticRolledBack: res.criticRolledBack,
      reasonerEscalated: res.reasonerEscalated,
      criticRounds: res.criticReports.length,
      trippedBreaker: res.trippedBreaker,
      tracePath: path.relative(process.cwd(), traceFile),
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
      criticRolledBack: false,
      reasonerEscalated: false,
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

function writeReport(results: PolyglotTrial[], outDir: string, totalTasks: number): void {
  fs.mkdirSync(outDir, { recursive: true });
  const baseName = `polyglot-${totalTasks}`;
  fs.writeFileSync(path.join(outDir, `${baseName}.json`), JSON.stringify(results, null, 2), "utf8");

  const groups: GroupId[] = ["DSH_OFFICIAL", "G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"];
  const summaryRows = groups
    .filter((g) => results.some((r) => r.group === g))
    .map((g) => {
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
      const rollbacks = rows.filter((r) => r.criticRolledBack).length;
      const escalations = rows.filter((r) => r.reasonerEscalated).length;
      const costCol = g === "DSH_OFFICIAL" ? "N/A" : `$${avgUsd.toFixed(4)}`;
      const kvCol = g === "DSH_OFFICIAL" ? "N/A" : `${avgKv.toFixed(1)}%`;
      return `| ${g} | ${passed}/${rows.length} (${((passed / n) * 100).toFixed(1)}%) | ${pyPass}/${pyTotal} | ${goPass}/${goTotal} | ${costCol} | ${avgSec.toFixed(1)}s | ${kvCol} | ${criticHits} (rb=${rollbacks}, esc=${escalations}) |`;
    });

  const md = [
    `# Aider Polyglot Official Public Benchmark (${totalTasks} Tasks: DSH vs Prism G2 vs Prism G3)`,
    "",
    `Generated: ${new Date().toISOString()}`,
    `Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)`,
    "",
    "## Summary",
    "",
    "| Group | Total Resolve | Python | Go | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |",
    "| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |",
    ...summaryRows,
    "",
    "## Per-Task Breakdown",
    "",
    "| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + Rollback) |",
    "| :--- | :---: | :---: | :---: |",
  ];

  const taskIds = [...new Set(results.map((r) => r.id))].sort();
  for (const id of taskIds) {
    const dsh = results.find((r) => r.id === id && r.group === "DSH_OFFICIAL");
    const g2 = results.find((r) => r.id === id && r.group === "G2_SINGLE_DEEPSEEK");
    const g3 = results.find((r) => r.id === id && r.group === "G3_CROSS_GLM4PLUS");
    const fmtDsh = (r?: PolyglotTrial) => (r ? `${r.passed ? "PASS" : "FAIL"} / ${r.elapsedSec.toFixed(1)}s` : "-");
    const fmtG2 = (r?: PolyglotTrial) =>
      r ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}%` : "-";
    const fmtG3 = (r?: PolyglotTrial) =>
      r
        ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}% / C=${r.criticTriggered ? "ON" : "OFF"}${r.criticRolledBack ? "(RB)" : ""}${r.reasonerEscalated ? "(R1)" : ""}`
        : "-";
    md.push(`| \`${id}\` | ${fmtDsh(dsh)} | ${fmtG2(g2)} | ${fmtG3(g3)} |`);
  }

  fs.writeFileSync(path.join(outDir, `${baseName}.md`), md.join("\n") + "\n", "utf8");
}

async function main(): Promise<void> {
  const polyRoot = path.resolve(process.cwd(), "eval/polyglot-benchmark");
  const envPath = path.resolve(process.cwd(), ".env");
  dotenv.config({ path: envPath });
  const outDir = path.resolve(process.cwd(), "eval/results");
  const traceDir = path.join(outDir, "traces");
  const perLang = Number(process.argv[2] ?? "16");
  const concurrency = Number(process.argv[3] ?? "4");
  const resume = process.argv.includes("--resume");

  if (!process.env.DEEPSEEK_API_KEY) {
    throw new Error(`DEEPSEEK_API_KEY not found in ${envPath} or environment; DSH_OFFICIAL cannot authenticate.`);
  }

  const exercises = loadPolyglotSplit(polyRoot, perLang);
  const totalTasks = exercises.length;
  const jsonPath = path.join(outDir, `polyglot-${totalTasks}.json`);
  const allResults: PolyglotTrial[] = [];

  if (resume && fs.existsSync(jsonPath)) {
    const prev = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as PolyglotTrial[];
    allResults.push(...prev);
    console.log(`[resume] Loaded ${prev.length} existing trials from ${jsonPath}`);
  }

  const hasDone = (group: GroupId, id: string) => allResults.some((r) => r.group === group && r.id === id);
  const recordTrial = (rec: PolyglotTrial) => {
    const idx = allResults.findIndex((r) => r.group === rec.group && r.id === rec.id);
    if (idx >= 0) allResults[idx] = rec;
    else allResults.push(rec);
    writeReport(allResults, outDir, totalTasks);
  };

  console.log(`=== Aider Polyglot 3-Way Public Benchmark: DSH vs G2 vs G3 (${totalTasks} tasks, conc=${concurrency}, resume=${resume}) ===\n`);

  // 1. DSH_OFFICIAL (run with conc=2 to keep local dsh profile stable; persists prism.trace.v1 JSON)
  const dshPending = exercises.filter((ex) => !hasDone("DSH_OFFICIAL", ex.id));
  console.log(`\n--- Running DSH_OFFICIAL (${dshPending.length}/${totalTasks} pending, conc=2) ---`);
  await runPool(dshPending, Math.min(2, concurrency), async (ex) => {
    const rec = await runDshTrial(ex, traceDir);
    console.log(`[DSH_OFFICIAL]       ${rec.id.padEnd(28)} ${rec.passed ? "PASS" : "FAIL"} | ${rec.elapsedSec.toFixed(1)}s`);
    recordTrial(rec);
    return rec;
  });

  // 2. G2 & G3
  for (const group of ["G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"] as const) {
    const pending = exercises.filter((ex) => !hasDone(group, ex.id));
    console.log(`\n--- Running ${group} (${pending.length}/${totalTasks} pending, conc=${concurrency}) ---`);
    await runPool(pending, concurrency, async (ex) => {
      const rec = await runPrismTrial(group, ex, envPath, traceDir);
      console.log(
        `[${group}] ${rec.id.padEnd(28)} ${rec.passed ? "PASS" : "FAIL"} | $${rec.usd.toFixed(4)} | ${rec.elapsedSec.toFixed(1)}s | kv=${(rec.deepseekKvHitRate * 100).toFixed(1)}% | critic=${rec.criticTriggered}${rec.criticRolledBack ? "(RB)" : ""}${rec.reasonerEscalated ? "(R1)" : ""}`
      );
      recordTrial(rec);
      return rec;
    });
  }

  writeReport(allResults, outDir, totalTasks);
  console.log(`\nFinal 3-way report saved to ${path.join(outDir, `polyglot-${totalTasks}.md`)} (traces in ${traceDir})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
