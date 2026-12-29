import fs from "node:fs";
import path from "node:path";
import type { ToolExecutionContext, ToolExecutionResult, ToolHandler } from "./types.js";

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".prism",
  ".next",
  "target",
  "__pycache__",
  ".venv",
  "vendor",
]);

const IGNORED_FILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "Cargo.lock"]);

function walkWorkspace(dir: string, root: string, limit: number, out: string[] = []): string[] {
  if (out.length >= limit) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (out.length >= limit) break;
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkWorkspace(path.join(dir, entry.name), root, limit, out);
    } else if (entry.isFile()) {
      if (IGNORED_FILES.has(entry.name)) continue;
      out.push(path.relative(root, path.join(dir, entry.name)));
    }
  }
  return out;
}

export const listFilesTool: ToolHandler = {
  definition: {
    name: "list_files",
    description: "List workspace files while ignoring node_modules, .git, dist, lockfiles, and build outputs.",
    sideEffectLevel: "L0",
    parameters: {
      type: "object",
      properties: {
        subdir: { type: "string", description: "Optional relative subdirectory" },
        limit: { type: "integer", description: "Max files to return (default 120, max 300)" },
      },
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const target = args.subdir ? path.resolve(ctx.workspaceDir, String(args.subdir)) : ctx.workspaceDir;
      const rel = path.relative(ctx.workspaceDir, target);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        return { isError: true, content: `subdir escapes workspace root` };
      }
      const limit = Math.min(300, Math.max(1, Number(args.limit ?? 120)));
      const files = walkWorkspace(target, ctx.workspaceDir, limit);
      return {
        isError: false,
        content: files.length > 0 ? files.join("\n") : "(no files found)",
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};

export const grepCodeTool: ToolHandler = {
  definition: {
    name: "grep_code",
    description: "Search for a literal or regex pattern across workspace source files (skips binaries, lockfiles, node_modules).",
    sideEffectLevel: "L0",
    parameters: {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Search string or regex pattern" },
        max_matches: { type: "integer", description: "Max matches to return (default 50, max 100)" },
      },
      required: ["pattern"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const pattern = String(args.pattern ?? "");
      if (!pattern) return { isError: true, content: "pattern is required" };
      const regex = new RegExp(pattern, "i");
      const maxMatches = Math.min(100, Math.max(1, Number(args.max_matches ?? 50)));
      const files = walkWorkspace(ctx.workspaceDir, ctx.workspaceDir, 1000);
      const hits: string[] = [];

      for (const relPath of files) {
        if (hits.length >= maxMatches) break;
        const abs = path.join(ctx.workspaceDir, relPath);
        const stat = fs.statSync(abs);
        if (stat.size > 512 * 1024) continue; // skip huge files (>512KB)
        const buf = fs.readFileSync(abs);
        if (buf.includes(0)) continue; // skip binary files
        const lines = buf.toString("utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (regex.test(lines[i])) {
            hits.push(`${relPath}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
            if (hits.length >= maxMatches) break;
          }
        }
      }

      return {
        isError: false,
        content: hits.length > 0 ? hits.join("\n") : `No matches for "${pattern}".`,
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};
