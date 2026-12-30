import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import dotenv from "dotenv";
import { loadConfig } from "../src/config.js";
import { PrismEngine } from "../src/core/engine.js";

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

interface CapturedTrace {
  group: GroupId;
  taskId: string;
  lang: Lang;
  passed: boolean;
  elapsedSec: number;
  totalUsd: number;
  deepseekKvHitRate: number;
  testOutput: string;
  gitDiff: string;
  trippedBreaker?: string;
  criticTriggered?: boolean;
  criticRolledBack?: boolean;
  criticReports?: unknown[];
  gating?: unknown;
  logs?: string[];
  dshEvents?: unknown[];
  prismEvents?: unknown[];
  prismUsage?: unknown[];
  prismMessages?: unknown[];
}

const TARGET_TASKS: Array<{ lang: Lang; slug: string }> = [
  { lang: "python", slug: "bowling" },
  { lang: "go", slug: "dominoes" },
  { lang: "go", slug: "alphametics" },
  { lang: "python", slug: "forth" },
];

function loadExercise(rootDir: string, lang: Lang, slug: string): PolyglotExercise {
  const srcDir = path.join(rootDir, lang, "exercises", "practice", slug);
  const metaCfg = JSON.parse(fs.readFileSync(path.join(srcDir, ".meta", "config.json"), "utf8")) as {
    files: { solution?: string[]; test?: string[] };
  };
  const docsDir = path.join(srcDir, ".docs");
  const instrParts: string[] = [];
  for (const docName of ["introduction.md", "instructions.md", "instructions.append.md"]) {
    const p = path.join(docsDir, docName);
    if (fs.existsSync(p)) instrParts.push(fs.readFileSync(p, "utf8").trim());
  }
  return {
    id: `${lang}/${slug}`,
    lang,
    slug,
    srcDir,
    solutionFiles: metaCfg.files.solution ?? [],
    testFiles: metaCfg.files.test ?? [],
    instructions: instrParts.join("\n\n"),
    verifyCmd: lang === "python" ? `python3 -m unittest discover -s . -p "*_test.py"` : `go test -v ./...`,
  };
}

function materializeExercise(ex: PolyglotExercise): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-trace-${ex.lang}-${ex.slug}-`));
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

  execSync("git init -b main && git add -A && git commit -m 'init'", {
    cwd: tmpDir,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Prism Trace",
      GIT_AUTHOR_EMAIL: "trace@prism.local",
      GIT_COMMITTER_NAME: "Prism Trace",
      GIT_COMMITTER_EMAIL: "trace@prism.local",
    },
  });
  return tmpDir;
}

function gradeAndDiff(workDir: string, ex: PolyglotExercise): { passed: boolean; testOutput: string; gitDiff: string } {
  for (const rel of ex.testFiles) {
    const src = path.join(ex.srcDir, rel);
    const dst = path.join(workDir, rel);
    if (fs.existsSync(src)) fs.copyFileSync(src, dst);
  }
  const casesSrc = path.join(ex.srcDir, "cases_test.go");
  if (fs.existsSync(casesSrc)) fs.copyFileSync(casesSrc, path.join(workDir, "cases_test.go"));

  let gitDiff = "";
  try {
    gitDiff = execSync("git diff", { cwd: workDir, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  } catch {
    gitDiff = "";
  }

  try {
    const out = execSync(ex.verifyCmd, { cwd: workDir, encoding: "utf8", timeout: 30_000, stdio: ["pipe", "pipe", "pipe"] });
    return { passed: true, testOutput: out.slice(-2000), gitDiff };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const combined = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim();
    return { passed: false, testOutput: (combined || e.message || "test failed").slice(-3000), gitDiff };
  }
}

async function captureDsh(ex: PolyglotExercise): Promise<CapturedTrace> {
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
  const dshEnv: NodeJS.ProcessEnv = { ...process.env, CI: "true", GIT_PAGER: "cat" };
  delete dshEnv.DEEPSEEK_BASE_URL;
  delete dshEnv.DEEPSEEK_MODEL;

  const events: unknown[] = [];
  let stdoutBuf = "";
  let stderrTail = "";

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
        let idx: number;
        while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          try {
            events.push(JSON.parse(line));
          } catch {
            events.push({ type: "raw_stdout", text: line });
          }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1000);
      });
      child.stdin.write(prompt);
      child.stdin.end();

      const timer = setTimeout(() => {
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            // ignore
          }
        }
        resolve();
      }, 180_000);

      child.on("close", () => {
        clearTimeout(timer);
        if (stdoutBuf.trim()) {
          try {
            events.push(JSON.parse(stdoutBuf.trim()));
          } catch {
            events.push({ type: "raw_stdout", text: stdoutBuf.trim() });
          }
        }
        resolve();
      });
      child.on("error", () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const elapsedSec = (Date.now() - startedAt) / 1000;
    const { passed, testOutput, gitDiff } = gradeAndDiff(workDir, ex);
    return {
      group: "DSH_OFFICIAL",
      taskId: ex.id,
      lang: ex.lang,
      passed,
      elapsedSec,
      totalUsd: 0,
      deepseekKvHitRate: 0,
      testOutput,
      gitDiff,
      dshEvents: events,
      logs: stderrTail ? [stderrTail] : [],
    };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function capturePrism(
  group: "G2_SINGLE_DEEPSEEK" | "G3_CROSS_GLM4PLUS",
  ex: PolyglotExercise,
  envPath: string
): Promise<CapturedTrace> {
  const workDir = materializeExercise(ex);
  const config = loadConfig(workDir, envPath);
  config.maxUsdPerTask = 0.5;
  config.maxWallClockSec = 180;

  const engine = new PrismEngine(config);
  const logs: string[] = [];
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
      verifyCommand: ex.verifyCmd,
      enableExploreSubAgent: group === "G3_CROSS_GLM4PLUS",
      enableCriticReview: group === "G3_CROSS_GLM4PLUS",
      maxMainTurns: 14,
      thinkingBudget: "medium",
      onLog: (line) => logs.push(`[${new Date().toISOString()}] ${line}`),
    });

    const { passed, testOutput, gitDiff } = gradeAndDiff(workDir, ex);
    engine.close();

    // Read full SQLite trace
    const dbPath = path.join(workDir, ".prism", "events.sqlite");
    let prismEvents: unknown[] = [];
    let prismUsage: unknown[] = [];
    let prismMessages: unknown[] = [];
    if (fs.existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath);
      prismEvents = db.prepare("SELECT id, ts, kind, lane, provider, payload_json FROM events ORDER BY id").all().map((r: any) => ({
        ...r,
        payload: JSON.parse(r.payload_json),
      }));
      prismUsage = db.prepare("SELECT * FROM usage_log ORDER BY id").all();
      const sess = db.prepare("SELECT messages_json FROM sessions WHERE session_id = ?").get(res.sessionId) as
        | { messages_json: string }
        | undefined;
      if (sess) prismMessages = JSON.parse(sess.messages_json);
      db.close();
    }

    return {
      group,
      taskId: ex.id,
      lang: ex.lang,
      passed,
      elapsedSec: res.elapsedSec,
      totalUsd: res.totalUsd,
      deepseekKvHitRate: res.kvCacheSummary.deepseek.hitRate,
      testOutput,
      gitDiff,
      trippedBreaker: res.trippedBreaker,
      criticTriggered: res.gating.criticTriggered,
      criticRolledBack: res.criticRolledBack,
      criticReports: res.criticReports,
      gating: res.gating,
      logs,
      prismEvents,
      prismUsage,
      prismMessages,
    };
  } finally {
    try {
      engine.close();
    } catch {
      // already closed
    }
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const polyRoot = path.resolve(process.cwd(), "eval/polyglot-benchmark");
  const envPath = path.resolve(process.cwd(), ".env");
  dotenv.config({ path: envPath });
  const outPath = path.resolve(process.cwd(), "eval/results/gap-traces.json");

  const exercises = TARGET_TASKS.map((t) => loadExercise(polyRoot, t.lang, t.slug));
  const traces: CapturedTrace[] = [];

  for (const ex of exercises) {
    console.log(`\n=== Capturing traces for ${ex.id} ===`);
    const [dsh, g2, g3] = await Promise.all([
      captureDsh(ex),
      capturePrism("G2_SINGLE_DEEPSEEK", ex, envPath),
      capturePrism("G3_CROSS_GLM4PLUS", ex, envPath),
    ]);
    for (const t of [dsh, g2, g3]) {
      console.log(
        `  [${t.group.padEnd(18)}] ${t.passed ? "PASS" : "FAIL"} | ${t.elapsedSec.toFixed(1)}s | $${t.totalUsd.toFixed(4)} | breaker=${t.trippedBreaker ?? "none"} | critic=${t.criticTriggered ?? false}(rb=${t.criticRolledBack ?? false})`
      );
      traces.push(t);
    }
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(traces, null, 2), "utf8");
  console.log(`\nSaved ${traces.length} full traces to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
