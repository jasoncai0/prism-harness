import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ToolExecutionContext, ToolExecutionResult, ToolHandler } from "./types.js";

const require = createRequire(import.meta.url);

export interface SyntaxCheckResult {
  ok: boolean;
  error?: string;
}

/**
 * Fast post-edit syntax verification (V0.4.1 — real TS transpile diagnostics + JSON/JS/Py):
 * - .json: JSON.parse
 * - .js/.mjs/.cjs: node --check
 * - .ts/.tsx: TypeScript `transpileModule` syntax diagnostics (<20ms, graceful no-op if `typescript` absent)
 * - .py: python3 -m py_compile
 */
export function verifyFileSyntax(absPath: string, content: string): SyntaxCheckResult {
  const ext = path.extname(absPath).toLowerCase();
  if (ext === ".json") {
    try {
      JSON.parse(content);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `JSON syntax error: ${(err as Error).message}` };
    }
  }
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    try {
      execFileSync(process.execPath, ["--check", absPath], { stdio: "pipe", timeout: 5000 });
      return { ok: true };
    } catch (err) {
      const e = err as { stderr?: Buffer };
      return { ok: false, error: `JS syntax error: ${(e.stderr?.toString("utf8") ?? "").trim().slice(0, 300)}` };
    }
  }
  if (ext === ".ts" || ext === ".tsx") {
    try {
      const ts = require("typescript") as typeof import("typescript");
      const result = ts.transpileModule(content, {
        fileName: absPath,
        reportDiagnostics: true,
        compilerOptions: {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          jsx: ext === ".tsx" ? ts.JsxEmit.Preserve : ts.JsxEmit.None,
        },
      });
      const errs = (result.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
      if (errs.length > 0) {
        const first = errs[0];
        const msg = ts.flattenDiagnosticMessageText(first.messageText, " ");
        const line =
          first.file && first.start !== undefined
            ? first.file.getLineAndCharacterOfPosition(first.start).line + 1
            : "?";
        return { ok: false, error: `TS syntax error at line ${line}: ${msg}` };
      }
      return { ok: true };
    } catch {
      // Graceful fallback when typescript is not installed in a slim runtime container
      return { ok: true };
    }
  }
  if (ext === ".py") {
    try {
      execFileSync("python3", ["-m", "py_compile", absPath], { stdio: "pipe", timeout: 5000 });
      return { ok: true };
    } catch (err) {
      const e = err as { stderr?: Buffer };
      return { ok: false, error: `Python syntax error: ${(e.stderr?.toString("utf8") ?? "").trim().slice(0, 300)}` };
    }
  }
  return { ok: true };
}

const SYMBOL_PATTERNS: Array<{ lang: string[]; regex: RegExp }> = [
  {
    lang: [".ts", ".tsx", ".js", ".mjs", ".cjs"],
    regex: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(class|interface|type|function|enum|const\s+\w+\s*=\s*(?:async\s*)?\()\s*([A-Za-z0-9_$]*)/,
  },
  {
    lang: [".py"],
    regex: /^\s*(?:async\s+)?(def|class)\s+([A-Za-z0-9_]+)/,
  },
  {
    lang: [".go"],
    regex: /^\s*(func(?:\s*\([^)]*\))?|type)\s+([A-Za-z0-9_]+)/,
  },
];

export const codeOutlineTool: ToolHandler = {
  definition: {
    name: "code_outline",
    description:
      "Extract symbol outline (classes, interfaces, functions, types with exact line numbers) from a source file to save context tokens.",
    sideEffectLevel: "L0",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or workspace-absolute file path" },
      },
      required: ["path"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const target = String(args.path ?? "");
      const abs = path.isAbsolute(target) ? path.resolve(target) : path.resolve(ctx.workspaceDir, target);
      const rel = path.relative(ctx.workspaceDir, abs);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        return { isError: true, content: `Path "${target}" escapes workspace root` };
      }
      if (!fs.existsSync(abs)) {
        return { isError: true, content: `File not found: ${target}` };
      }
      const ext = path.extname(abs).toLowerCase();
      const lines = fs.readFileSync(abs, "utf8").split("\n");
      const matcher = SYMBOL_PATTERNS.find((p) => p.lang.includes(ext))?.regex;

      const outline: string[] = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (matcher && matcher.test(line)) {
          outline.push(`L${i + 1}: ${line.trim().slice(0, 140)}`);
        }
      }
      return {
        isError: false,
        content:
          outline.length > 0
            ? `Outline for ${rel} (${lines.length} lines):\n${outline.join("\n")}`
            : `No top-level symbols detected in ${rel} (${lines.length} lines). Use read_file.`,
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};
