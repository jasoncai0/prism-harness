import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ProviderAdapter } from "../providers/types.js";
import { LaneContext } from "./context.js";
import type { TaskLedger } from "./ledger.js";

export type AdversarialTestStatus = "passed" | "caught_bug" | "discarded_compile_error" | "skipped";

export interface AdversarialTestResult {
  status: AdversarialTestStatus;
  lang: "rust" | "python" | "go" | "unknown";
  testCode?: string;
  failureOutput?: string;
  reason?: string;
}

export function detectWorkspaceLang(workspaceDir: string): "rust" | "python" | "go" | "unknown" {
  if (fs.existsSync(path.join(workspaceDir, "Cargo.toml"))) return "rust";
  if (fs.existsSync(path.join(workspaceDir, "go.mod"))) return "go";
  const entries = fs.readdirSync(workspaceDir);
  if (entries.some((e) => e.endsWith(".py"))) return "python";
  return "unknown";
}

export function extractCodeBlock(raw: string): string {
  const m = raw.match(/```(?:rust|rs|python|py|go)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1] : raw).trim();
}

export function classifyAdversarialRunError(lang: "rust" | "python" | "go", output: string): "compile_error" | "runtime_failure" {
  if (lang === "rust") {
    // Rust compile errors happen before any test runs ("error[E...", "could not compile")
    if (/could not compile|error\[E\d+\]|aborting due to/i.test(output) && !/test result: FAILED/i.test(output)) {
      return "compile_error";
    }
    return "runtime_failure";
  }
  if (lang === "go") {
    if (/\[build failed\]|undefined:|cannot use .* as/i.test(output) && !/--- FAIL:/i.test(output)) {
      return "compile_error";
    }
    return "runtime_failure";
  }
  // python
  if (/SyntaxError:|ImportError:|AttributeError: module .* has no attribute/i.test(output) && !/AssertionError|FAIL:/i.test(output)) {
    return "compile_error";
  }
  return "runtime_failure";
}

/**
 * Checks whether a test runner returned exit_code=0 purely because 0 tests were executed
 * (e.g., Rust `cargo test` with no #[test] functions). Safely ignores Rust's `Doc-tests: running 0 tests`
 * when unit/integration tests actually ran and passed.
 */
export function hasZeroTestsExecuted(output: string): boolean {
  const hasPositive =
    /\b[1-9]\d*\s+passed\b/i.test(output) ||
    /\bRan\s+[1-9]\d*\s+test/i.test(output) ||
    /---\s+PASS:/i.test(output);
  if (hasPositive) return false;
  return /running\s+0\s+tests|Ran\s+0\s+tests|\[no test files\]/i.test(output);
}

function readPublicApiSurface(workspaceDir: string, lang: "rust" | "python" | "go"): string {
  if (lang === "rust") {
    const libPath = path.join(workspaceDir, "src", "lib.rs");
    if (!fs.existsSync(libPath)) return "";
    const content = fs.readFileSync(libPath, "utf8");
    // Strip any inline #[cfg(test)] block so the adversarial QA model writes independent tests,
    // while keeping full pub structs/enums/modules/signatures intact so tests compile cleanly.
    const withoutTests = content.split(/#\[cfg\(test\)\]/)[0] ?? content;
    return withoutTests.slice(0, 6000);
  }
  return "";
}

/**
 * Heterogeneous Adversarial Self-Test Audit (V0.6 P0 #1):
 * A second, independent provider (e.g. GLM-4-Plus) reads ONLY the specification + public API surface
 * and writes executable edge-case tests. Tests are compiled and executed in-place, then ALWAYS cleaned up.
 * - Compile errors in the generated test are silently discarded (zero false-positive rework).
 * - Real runtime assertion failures return actionable proof for the main lane to fix.
 */
export async function runAdversarialTestAudit(params: {
  workspaceDir: string;
  task: string;
  adapter: ProviderAdapter;
  ledger: TaskLedger;
  signal?: AbortSignal;
}): Promise<AdversarialTestResult> {
  const lang = detectWorkspaceLang(params.workspaceDir);
  if (lang !== "rust") {
    // Currently focused on Rust hidden-test suites; Python/Go can be enabled identically
    return { status: "skipped", lang, reason: `adversarial_lang_skipped(${lang})` };
  }

  const cargoToml = fs.readFileSync(path.join(params.workspaceDir, "Cargo.toml"), "utf8");
  const pkgMatch = cargoToml.match(/^\s*name\s*=\s*"([^"]+)"/m);
  const crateName = (pkgMatch ? pkgMatch[1] : "solution").replace(/-/g, "_");
  const apiSurface = readPublicApiSurface(params.workspaceDir, lang);

  const ctx = new LaneContext(
    "critic",
    params.adapter.id,
    [
      "You are an independent adversarial QA engineer writing a Rust integration test file.",
      `The crate name is \`${crateName}\`. Import items from \`${crateName}::*\` (or \`use ${crateName}::...;\`).`,
      "Write 5 to 8 concise, high-signal `#[test]` functions targeting subtle specification edge cases (empty inputs, duplicates, case/punctuation, tie-breakers, leading zeros, boundary values).",
      "CRITICAL: Only test behaviors EXPLICITLY guaranteed by the specification and matching the exact public API signatures shown below. Never invent undocumented functions, methods, or error variants.",
      "Output ONLY a single ```rust ... ``` code block containing valid Rust integration test code with no external crate dependencies.",
    ].join("\n\n")
  );
  ctx.append({
    role: "user",
    content: `Specification:\n${params.task}\n\nPublic API signatures in src/lib.rs:\n\`\`\`rust\n${apiSurface}\n\`\`\``,
  });

  const res = await params.adapter.complete({
    lane: "critic",
    messages: ctx.getMessages(),
    tools: [],
    thinkingBudget: "low",
    temperature: 0.1,
    signal: params.signal,
  });
  params.ledger.recordUsage(res.usage);

  const testCode = extractCodeBlock(res.content);
  if (!testCode || !testCode.includes("#[test]")) {
    return { status: "skipped", lang, reason: "no_test_generated" };
  }

  const testsDir = path.join(params.workspaceDir, "tests");
  const createdTestsDir = !fs.existsSync(testsDir);
  fs.mkdirSync(testsDir, { recursive: true });
  const tempTestPath = path.join(testsDir, "__prism_adv_test.rs");

  try {
    fs.writeFileSync(tempTestPath, testCode, "utf8");
    try {
      execSync("cargo test --offline --test __prism_adv_test", {
        cwd: params.workspaceDir,
        encoding: "utf8",
        timeout: 45_000,
        stdio: ["pipe", "pipe", "pipe"],
      });
      return { status: "passed", lang, testCode };
    } catch (err: unknown) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const combined = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.trim();
      const kind = classifyAdversarialRunError(lang, combined);
      if (kind === "compile_error") {
        return {
          status: "discarded_compile_error",
          lang,
          testCode,
          reason: combined.slice(-500),
        };
      }
      return {
        status: "caught_bug",
        lang,
        testCode,
        failureOutput: combined.slice(-1800),
      };
    }
  } finally {
    try {
      if (fs.existsSync(tempTestPath)) fs.unlinkSync(tempTestPath);
      if (createdTestsDir && fs.existsSync(testsDir) && fs.readdirSync(testsDir).length === 0) {
        fs.rmdirSync(testsDir);
      }
    } catch {
      // ignore cleanup error
    }
  }
}
