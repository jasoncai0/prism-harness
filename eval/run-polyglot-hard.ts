import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { loadConfig } from "../src/config.js";
import { runAdaptiveBestOf2, runBestOfN } from "../src/core/best-of-n.js";
import { PrismEngine } from "../src/core/engine.js";
import { buildDshTraceDocument, type TraceDocument } from "../src/core/trace.js";

/**
 * Symmetrical Anti-Cheat Trace Integrity Auditor (V0.8.1):
 * Disqualifies any hidden-test trial (DSH, G2, or G3) that fetches external URLs
 * (web_fetch / web_search / curl / wget) or reads the host polyglot-benchmark directory.
 */
function auditTraceIntegrity(doc: TraceDocument, hiddenTests: boolean): { clean: boolean; reason?: string } {
  if (!hiddenTests) return { clean: true };
  for (const s of doc.spans) {
    if (s.type !== "tool") continue;
    if (s.name === "tool:web_fetch" || s.name === "tool:web_search") {
      return { clean: false, reason: `CHEAT_WEB_TOOL(${s.name})` };
    }
    const inputPart = (s.detail ?? "").split(/OUTPUT:|RESULT/)[0] ?? "";
    if (/\b(curl|wget)\s/i.test(inputPart) && /https?:\/\//i.test(inputPart)) {
      return { clean: false, reason: `CHEAT_NETWORK_CMD(${s.name})` };
    }
    if (/polyglot-benchmark/i.test(inputPart)) {
      return { clean: false, reason: `CHEAT_HOST_BENCHMARK_LEAK(${s.name})` };
    }
  }
  return { clean: true };
}

type HardLang = "rust" | "cpp";
type GroupId =
  | "DSH_OFFICIAL"
  | "G2_SINGLE_DEEPSEEK"
  | "G2_SINGLE_REASONER"
  | "G3_CROSS_GLM4PLUS"
  | "G3_BON2"
  | "G3_ADAPTIVE_BON2";

interface HardExercise {
  id: string;
  lang: HardLang;
  slug: string;
  srcDir: string;
  solutionFiles: string[];
  testFiles: string[];
  instructions: string;
  verifyCmd: string;
}

interface HardTrial {
  group: GroupId;
  id: string;
  lang: HardLang;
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

function isZeroDepRust(exDir: string): boolean {
  const tomlPath = path.join(exDir, "Cargo.toml");
  if (!fs.existsSync(tomlPath)) return false;
  const txt = fs.readFileSync(tomlPath, "utf8");
  const depSection = txt.split("[dependencies]")[1] ?? "";
  return !depSection
    .split("\n")
    .some((l) => l.trim() && !l.trim().startsWith("#") && !l.trim().startsWith("["));
}

function loadHardExercises(rootDir: string, lang: HardLang, limit = 50): HardExercise[] {
  const out: HardExercise[] = [];
  const practiceDir = path.join(rootDir, lang, "exercises", "practice");
  const slugs = fs
    .readdirSync(practiceDir)
    .filter((d) => fs.statSync(path.join(practiceDir, d)).isDirectory())
    .sort();

  for (const slug of slugs) {
    if (out.length >= limit) break;
    const srcDir = path.join(practiceDir, slug);
    if (lang === "rust" && !isZeroDepRust(srcDir)) continue;

    const metaPath = path.join(srcDir, ".meta", "config.json");
    if (!fs.existsSync(metaPath)) continue;
    const metaCfg = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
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
      lang === "rust"
        ? `cargo test --offline -- --include-ignored`
        : `clang++ -std=c++17 -Wall -Wextra -DEXERCISM_RUN_ALL_TESTS -I. -Itest *.cpp test/tests-main.cpp -o /tmp/cpp_test_bin && /tmp/cpp_test_bin`;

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
  return out;
}

function materializeExercise(ex: HardExercise, hiddenTests: boolean): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-hard-${ex.lang}-${ex.slug}-`));
  const hiddenSet = new Set(hiddenTests ? ex.testFiles.map((f) => path.normalize(f)) : []);
  const copyFiltered = (from: string, to: string, relBase = "") => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name === ".meta" || entry.name === ".git" || entry.name === ".approaches") continue;
      const rel = relBase ? path.join(relBase, entry.name) : entry.name;
      if (hiddenTests && (hiddenSet.has(path.normalize(rel)) || (ex.lang === "rust" && entry.name === "tests"))) {
        continue;
      }
      const src = path.join(from, entry.name);
      const dst = path.join(to, entry.name);
      if (entry.isDirectory()) copyFiltered(src, dst, rel);
      else fs.copyFileSync(src, dst);
    }
  };
  copyFiltered(ex.srcDir, tmpDir);

  execSync("git init -b main && git add -A && git commit -m 'init hard exercise'", {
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

function gradeExercise(workDir: string, ex: HardExercise): boolean {
  // Restore pristine official test files (and full Rust `tests/` dir including sub-fixtures like `tests/invalid/`) prior to grading
  const rustTestsSrc = path.join(ex.srcDir, "tests");
  if (ex.lang === "rust" && fs.existsSync(rustTestsSrc)) {
    fs.cpSync(rustTestsSrc, path.join(workDir, "tests"), { recursive: true, force: true });
  }
  for (const rel of ex.testFiles) {
    const src = path.join(ex.srcDir, rel);
    const dst = path.join(workDir, rel);
    if (fs.existsSync(src)) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
  try {
    execSync(ex.verifyCmd, { cwd: workDir, stdio: "pipe", timeout: 90_000 });
    return true;
  } catch {
    return false;
  }
}

async function runDshTrial(ex: HardExercise, traceDir: string, hiddenTests: boolean): Promise<HardTrial> {
  const workDir = materializeExercise(ex, hiddenTests);
  const startedAt = Date.now();
  const prompt = [
    `Solve the ${ex.lang} programming exercise "${ex.slug}" according to the official specification below.`,
    `Edit ONLY the solution file(s): ${ex.solutionFiles.join(", ")}. Do NOT modify test files.`,
    hiddenTests
      ? `The official acceptance test suite is HELD OUT (hidden) and will be run after you finish. Write thorough edge-case unit tests or check compilation with \`cargo check --offline\` / \`cargo test --offline\` before finishing.`
      : `Verify your solution by running: ${ex.verifyCmd}`,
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
            // ignore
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
      }, 240_000);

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
    const rawPassed = gradeExercise(workDir, ex);
    const credErr = stderrTail.includes("MISSING_CREDENTIAL") ? "DSH_MISSING_CREDENTIAL" : undefined;
    const dshDoc = buildDshTraceDocument(ex.id, dshEvents, elapsedSec, rawPassed);
    const traceFile = path.join(traceDir, "DSH_OFFICIAL", `${ex.lang}-${ex.slug}.json`);
    fs.mkdirSync(path.dirname(traceFile), { recursive: true });
    fs.writeFileSync(traceFile, JSON.stringify(dshDoc, null, 2), "utf8");
    const audit = auditTraceIntegrity(dshDoc, hiddenTests);
    const passed = rawPassed && audit.clean;

    return {
      group: "DSH_OFFICIAL",
      id: ex.id,
      lang: ex.lang,
      passed,
      usd: 0,
      elapsedSec,
      deepseekKvHitRate: 0,
      criticTriggered: false,
      criticRolledBack: false,
      reasonerEscalated: false,
      criticRounds: 0,
      trippedBreaker: audit.clean ? credErr : audit.reason,
      tracePath: path.relative(process.cwd(), traceFile),
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function runPrismTrial(
  group: "G2_SINGLE_DEEPSEEK" | "G2_SINGLE_REASONER" | "G3_CROSS_GLM4PLUS",
  ex: HardExercise,
  envPath: string,
  traceDir: string,
  hiddenTests: boolean
): Promise<HardTrial> {
  const workDir = materializeExercise(ex, hiddenTests);
  const config = loadConfig(workDir, envPath);
  config.maxUsdPerTask = 0.8;
  config.maxWallClockSec = 300;

  const engine = new PrismEngine(config);
  const traceFile = path.join(traceDir, group, `${ex.lang}-${ex.slug}.json`);
  const prompt = [
    `Solve the ${ex.lang} programming exercise "${ex.slug}" according to the official specification below.`,
    `Edit ONLY the solution file(s): ${ex.solutionFiles.join(", ")}.`,
    hiddenTests
      ? `The official acceptance test suite is HELD OUT (hidden) and will be run after you finish. Verify compilation and write/run thorough self-tests with \`cargo test --offline\` before finishing.`
      : `Verify your solution by running: \`${ex.verifyCmd}\``,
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
        hiddenTests ? `Solution must compile cleanly and satisfy all specification edge cases` : `All official tests in \`${ex.verifyCmd}\` must pass`,
      ],
      verifyCommand: hiddenTests ? `cargo test --offline` : ex.verifyCmd,
      enableAdaptiveReasoner: group === "G3_CROSS_GLM4PLUS",
      enableAdversarialTests: false,
      requireNonZeroTests: hiddenTests && group !== "G2_SINGLE_DEEPSEEK",
      enableDualEntry: false,
      enableExploreSubAgent: group === "G3_CROSS_GLM4PLUS",
      enableCriticReview: group === "G3_CROSS_GLM4PLUS",
      blockedShellPatterns: hiddenTests ? [/polyglot-benchmark/i, /\b(curl|wget)\s+.*https?:\/\//i] : undefined,
      maxMainTurns: 30,
      thinkingBudget: group === "G2_SINGLE_REASONER" ? "high" : "medium",
    });

    const rawPassed = gradeExercise(workDir, ex);
    const audit = auditTraceIntegrity(res.trace, hiddenTests);
    const passed = rawPassed && audit.clean;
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
      trippedBreaker: audit.clean ? res.trippedBreaker : audit.reason,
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

async function runBestOf2Trial(
  ex: HardExercise,
  envPath: string,
  hiddenTests: boolean,
  adaptive = false
): Promise<HardTrial> {
  const workDir = materializeExercise(ex, hiddenTests);
  const startedAt = Date.now();
  const config = loadConfig(workDir, envPath);
  config.maxUsdPerTask = 1.2;
  config.maxWallClockSec = 300;

  const verifyCmd = hiddenTests ? `cargo test --offline` : ex.verifyCmd;
  const prompt = [
    `Solve the ${ex.lang} programming exercise "${ex.slug}" according to the official specification below.`,
    `Edit ONLY the solution file(s): ${ex.solutionFiles.join(", ")}.`,
    hiddenTests
      ? `The official acceptance test suite is HELD OUT (hidden) and will be run after you finish. Verify compilation and write/run thorough self-tests inside \`#[cfg(test)] mod self_tests\` with \`cargo test --offline\` before finishing.`
      : `Verify your solution by running: \`${ex.verifyCmd}\``,
    "",
    "--- SPECIFICATION ---",
    ex.instructions,
  ].join("\n");

  const taskOpts = {
    task: prompt,
    taskId: ex.id,
    hardConstraints: [
      `Do NOT modify test files (${ex.testFiles.join(", ")})`,
      hiddenTests ? `Solution must compile cleanly and satisfy all specification edge cases` : `All official tests in \`${ex.verifyCmd}\` must pass`,
    ],
    verifyCommand: verifyCmd,
    enableAdaptiveReasoner: true,
    enableAdversarialTests: false,
    requireNonZeroTests: hiddenTests,
    enableDualEntry: false,
    enableExploreSubAgent: true,
    enableCriticReview: true,
    blockedShellPatterns: hiddenTests ? [/polyglot-benchmark/i, /\b(curl|wget)\s+.*https?:\/\//i] : undefined,
    maxMainTurns: 30,
  };

  try {
    const bon = adaptive
      ? await runAdaptiveBestOf2(config, taskOpts, verifyCmd, hiddenTests)
      : await runBestOfN(config, taskOpts, verifyCmd, 2);

    const passed = gradeExercise(workDir, ex);
    const secondTriggered = "secondCandidateTriggered" in bon ? bon.secondCandidateTriggered : true;
    return {
      group: adaptive ? "G3_ADAPTIVE_BON2" : "G3_BON2",
      id: ex.id,
      lang: ex.lang,
      passed,
      usd: bon.totalUsd,
      elapsedSec: (Date.now() - startedAt) / 1000,
      deepseekKvHitRate: 0,
      criticTriggered: true,
      criticRolledBack: false,
      reasonerEscalated: secondTriggered,
      criticRounds: secondTriggered ? 2 : 1,
      trippedBreaker: bon.selectionReason,
    };
  } catch (err) {
    return {
      group: adaptive ? "G3_ADAPTIVE_BON2" : "G3_BON2",
      id: ex.id,
      lang: ex.lang,
      passed: false,
      usd: 0,
      elapsedSec: (Date.now() - startedAt) / 1000,
      deepseekKvHitRate: 0,
      criticTriggered: false,
      criticRolledBack: false,
      reasonerEscalated: false,
      criticRounds: 0,
      trippedBreaker: `ERROR: ${(err as Error).message.slice(0, 120)}`,
    };
  } finally {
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

function writeReport(results: HardTrial[], outDir: string, lang: HardLang, totalTasks: number, hiddenTests: boolean): void {
  fs.mkdirSync(outDir, { recursive: true });
  const suffix = hiddenTests ? "-hidden" : "";
  const baseName = `polyglot-${lang}-${totalTasks}${suffix}`;
  fs.writeFileSync(path.join(outDir, `${baseName}.json`), JSON.stringify(results, null, 2), "utf8");

  const groups: GroupId[] = [
    "DSH_OFFICIAL",
    "G2_SINGLE_DEEPSEEK",
    "G2_SINGLE_REASONER",
    "G3_CROSS_GLM4PLUS",
    "G3_BON2",
    "G3_ADAPTIVE_BON2",
  ];
  const summaryRows = groups
    .filter((g) => results.some((r) => r.group === g))
    .map((g) => {
      const rows = results.filter((r) => r.group === g);
      const n = rows.length || 1;
      const passed = rows.filter((r) => r.passed).length;
      const avgUsd = rows.reduce((s, r) => s + r.usd, 0) / n;
      const avgSec = rows.reduce((s, r) => s + r.elapsedSec, 0) / n;
      const avgKv = (rows.reduce((s, r) => s + r.deepseekKvHitRate, 0) / n) * 100;
      const criticHits = rows.filter((r) => r.criticTriggered).length;
      const rollbacks = rows.filter((r) => r.criticRolledBack).length;
      const escalations = rows.filter((r) => r.reasonerEscalated).length;
      const costCol = g === "DSH_OFFICIAL" ? "N/A" : `$${avgUsd.toFixed(4)}`;
      const kvCol = g === "DSH_OFFICIAL" ? "N/A" : `${avgKv.toFixed(1)}%`;
      return `| ${g} | ${passed}/${rows.length} (${((passed / n) * 100).toFixed(1)}%) | ${costCol} | ${avgSec.toFixed(1)}s | ${kvCol} | ${criticHits} (rb=${rollbacks}, esc=${escalations}) |`;
    });

  const md = [
    `# Aider Polyglot Hard Split (${lang.toUpperCase()} · ${totalTasks} Tasks: DSH vs Prism G2 vs Prism G3)`,
    "",
    `Generated: ${new Date().toISOString()}`,
    `Source: https://github.com/Aider-AI/polyglot-benchmark (${lang} zero-dep offline split; pristine tests restored prior to grading)`,
    "",
    "## Summary",
    "",
    "| Group | Total Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |",
    "| :--- | :---: | ---: | ---: | ---: | ---: |",
    ...summaryRows,
    "",
    "## Per-Task Breakdown",
    "",
    "| Task | DSH (Official) | G2_CHAT (Single) | G2_R1 (Single Reasoner) | G3 (Cross-Model) | G3_BON2 (V0.7 BoN-2) | G3_ADAPTIVE_BON2 (V0.7.1) |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  const taskIds = [...new Set(results.map((r) => r.id))].sort();
  for (const id of taskIds) {
    const dsh = results.find((r) => r.id === id && r.group === "DSH_OFFICIAL");
    const g2 = results.find((r) => r.id === id && r.group === "G2_SINGLE_DEEPSEEK");
    const g2r = results.find((r) => r.id === id && r.group === "G2_SINGLE_REASONER");
    const g3 = results.find((r) => r.id === id && r.group === "G3_CROSS_GLM4PLUS");
    const bon = results.find((r) => r.id === id && r.group === "G3_BON2");
    const abon = results.find((r) => r.id === id && r.group === "G3_ADAPTIVE_BON2");
    const fmtDsh = (r?: HardTrial) => (r ? `${r.passed ? "PASS" : "FAIL"} / ${r.elapsedSec.toFixed(1)}s` : "-");
    const fmtG2 = (r?: HardTrial) =>
      r ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}%` : "-";
    const fmtG3 = (r?: HardTrial) =>
      r
        ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${(r.deepseekKvHitRate * 100).toFixed(0)}% / C=${r.criticTriggered ? "ON" : "OFF"}${r.criticRolledBack ? "(RB)" : ""}${r.reasonerEscalated ? "(R1)" : ""}`
        : "-";
    const fmtBon = (r?: HardTrial) =>
      r ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${r.elapsedSec.toFixed(1)}s` : "-";
    const fmtAbon = (r?: HardTrial) =>
      r ? `${r.passed ? "PASS" : "FAIL"} / $${r.usd.toFixed(4)} / ${r.elapsedSec.toFixed(1)}s (${r.reasonerEscalated ? "2x" : "1x"})` : "-";
    md.push(`| \`${id}\` | ${fmtDsh(dsh)} | ${fmtG2(g2)} | ${fmtG2(g2r)} | ${fmtG3(g3)} | ${fmtBon(bon)} | ${fmtAbon(abon)} |`);
  }

  fs.writeFileSync(path.join(outDir, `${baseName}.md`), md.join("\n") + "\n", "utf8");
}

async function main(): Promise<void> {
  const polyRoot = path.resolve(process.cwd(), "eval/polyglot-benchmark");
  const envPath = path.resolve(process.cwd(), ".env");
  dotenv.config({ path: envPath });
  const outDir = path.resolve(process.cwd(), "eval/results");
  const traceDir = path.join(outDir, "traces");

  const lang = (process.argv[2] ?? "rust") as HardLang;
  const groupsArg = process.argv.find((a) => a.startsWith("--groups="))?.split("=")[1];
  const groupsToRun: GroupId[] = groupsArg
    ? (groupsArg.split(",") as GroupId[])
    : ["DSH_OFFICIAL", "G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"];
  const concurrency = Number(process.argv.find((a) => a.startsWith("--conc="))?.split("=")[1] ?? "3");
  const resume = !process.argv.includes("--no-resume");
  const hiddenTests = process.argv.includes("--hidden-tests");
  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1];
  const onlySlugs = onlyArg ? new Set(onlyArg.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const traceSubDir = hiddenTests ? path.join(traceDir, "hidden") : traceDir;

  if (!process.env.DEEPSEEK_API_KEY) {
    throw new Error(`DEEPSEEK_API_KEY not found in ${envPath}`);
  }

  const allExercises = loadHardExercises(polyRoot, lang);
  const totalTasks = allExercises.length;
  const exercises = onlySlugs ? allExercises.filter((ex) => onlySlugs.has(ex.slug) || onlySlugs.has(ex.id)) : allExercises;
  const suffix = hiddenTests ? "-hidden" : "";
  const jsonPath = path.join(outDir, `polyglot-${lang}-${totalTasks}${suffix}.json`);
  const allResults: HardTrial[] = [];

  if (resume && fs.existsSync(jsonPath)) {
    const prev = JSON.parse(fs.readFileSync(jsonPath, "utf8")) as HardTrial[];
    allResults.push(...prev);
    console.log(`[resume] Loaded ${prev.length} existing trials from ${jsonPath}`);
  }

  const hasDone = (group: GroupId, id: string) => !onlySlugs && allResults.some((r) => r.group === group && r.id === id);
  const recordTrial = (rec: HardTrial) => {
    const idx = allResults.findIndex((r) => r.group === rec.group && r.id === rec.id);
    if (idx >= 0) allResults[idx] = rec;
    else allResults.push(rec);
    writeReport(allResults, outDir, lang, totalTasks, hiddenTests);
  };

  console.log(`=== Aider Polyglot Hard Split: ${lang.toUpperCase()} (${totalTasks} tasks, hiddenTests=${hiddenTests}, groups=${groupsToRun.join(",")}) ===\n`);

  if (groupsToRun.includes("DSH_OFFICIAL")) {
    const pending = exercises.filter((ex) => !hasDone("DSH_OFFICIAL", ex.id));
    console.log(`\n--- Running DSH_OFFICIAL (${pending.length}/${totalTasks} pending, conc=2) ---`);
    await runPool(pending, 2, async (ex) => {
      const rec = await runDshTrial(ex, traceSubDir, hiddenTests);
      console.log(`[DSH_OFFICIAL]       ${rec.id.padEnd(32)} ${rec.passed ? "PASS" : "FAIL"} | ${rec.elapsedSec.toFixed(1)}s`);
      recordTrial(rec);
      return rec;
    });
  }

  for (const group of ["G2_SINGLE_DEEPSEEK", "G2_SINGLE_REASONER", "G3_CROSS_GLM4PLUS"] as const) {
    if (!groupsToRun.includes(group)) continue;
    const pending = exercises.filter((ex) => !hasDone(group, ex.id));
    console.log(`\n--- Running ${group} (${pending.length}/${totalTasks} pending, conc=${concurrency}) ---`);
    await runPool(pending, concurrency, async (ex) => {
      const rec = await runPrismTrial(group, ex, envPath, traceSubDir, hiddenTests);
      console.log(
        `[${group}] ${rec.id.padEnd(32)} ${rec.passed ? "PASS" : "FAIL"} | $${rec.usd.toFixed(4)} | ${rec.elapsedSec.toFixed(1)}s | kv=${(rec.deepseekKvHitRate * 100).toFixed(1)}% | critic=${rec.criticTriggered}${rec.criticRolledBack ? "(RB)" : ""}${rec.reasonerEscalated ? "(R1)" : ""}`
      );
      recordTrial(rec);
      return rec;
    });
  }

  for (const bonGroup of ["G3_BON2", "G3_ADAPTIVE_BON2"] as const) {
    if (!groupsToRun.includes(bonGroup)) continue;
    const isAdaptive = bonGroup === "G3_ADAPTIVE_BON2";
    const pending = exercises.filter((ex) => !hasDone(bonGroup, ex.id));
    console.log(`\n--- Running ${bonGroup} (${pending.length}/${totalTasks} pending, conc=${Math.min(2, concurrency)}) ---`);
    await runPool(pending, Math.min(2, concurrency), async (ex) => {
      const rec = await runBestOf2Trial(ex, envPath, hiddenTests, isAdaptive);
      console.log(
        `[${bonGroup.padEnd(16)}] ${rec.id.padEnd(32)} ${rec.passed ? "PASS" : "FAIL"} | $${rec.usd.toFixed(4)} | ${rec.elapsedSec.toFixed(1)}s | 2nd=${rec.reasonerEscalated} | ${rec.trippedBreaker ?? ""}`
      );
      recordTrial(rec);
      return rec;
    });
  }

  writeReport(allResults, outDir, lang, totalTasks, hiddenTests);
  console.log(`\nSaved report to ${path.join(outDir, `polyglot-${lang}-${totalTasks}${suffix}.md`)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
