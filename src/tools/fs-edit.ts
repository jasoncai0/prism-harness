import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { verifyFileSyntax } from "./syntax-outline.js";
import type { ToolExecutionContext, ToolExecutionResult, ToolHandler } from "./types.js";

function recordRollbackSnapshot(ctx: ToolExecutionContext, abs: string): void {
  if (!ctx.rollbackSnapshots || ctx.rollbackSnapshots.has(abs)) return;
  ctx.rollbackSnapshots.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null);
}

export function rollbackWorkspaceSnapshots(ctx: ToolExecutionContext): number {
  if (!ctx.rollbackSnapshots) return 0;
  let restored = 0;
  for (const [abs, prev] of ctx.rollbackSnapshots.entries()) {
    if (prev === null) {
      if (fs.existsSync(abs)) fs.rmSync(abs, { force: true });
    } else {
      fs.writeFileSync(abs, prev, "utf8");
    }
    restored += 1;
  }
  ctx.rollbackSnapshots.clear();
  return restored;
}

function resolveInsideWorkspace(workspaceDir: string, targetPath: string): string {
  const abs = path.isAbsolute(targetPath) ? path.resolve(targetPath) : path.resolve(workspaceDir, targetPath);
  const rel = path.relative(workspaceDir, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path "${targetPath}" escapes workspace root "${workspaceDir}"`);
  }
  return abs;
}

function sha256(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

export const readFileTool: ToolHandler = {
  definition: {
    name: "read_file",
    description: "Read a file inside the workspace with line numbers (supports start_line/end_line window).",
    sideEffectLevel: "L0",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative or workspace-absolute file path" },
        start_line: { type: "integer", description: "1-indexed start line (optional)" },
        end_line: { type: "integer", description: "1-indexed end line inclusive (optional, max 300 lines per read)" },
      },
      required: ["path"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const abs = resolveInsideWorkspace(ctx.workspaceDir, String(args.path ?? ""));
      if (!fs.existsSync(abs)) {
        return { isError: true, content: `File not found: ${args.path}` };
      }
      const raw = fs.readFileSync(abs, "utf8");
      ctx.fileHashes.set(abs, sha256(raw));

      const lines = raw.split("\n");
      const start = Math.max(1, Number(args.start_line ?? 1));
      const end = Math.min(lines.length, Number(args.end_line ?? Math.min(lines.length, start + 299)));
      const numbered = lines
        .slice(start - 1, end)
        .map((line, idx) => `${start + idx}: ${line}`)
        .join("\n");

      const footer = end < lines.length ? `\n... (${lines.length - end} more lines; pass start_line=${end + 1})` : "";
      return {
        isError: false,
        content: `File: ${path.relative(ctx.workspaceDir, abs)} (lines ${start}-${end} of ${lines.length})\n${numbered}${footer}`,
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};

/**
 * Per-model resilient Edit Engine (D5 + Side-Effect Pitfall 8 defense):
 * - Exact search-and-replace first; falls back to whitespace-trimmed unique fuzzy match.
 * - Rejects ambiguous matches (>1 occurrence) so it never silently edits the wrong block.
 * - Detects external user edits via hash check before mutating.
 * - Echoes real line numbers and effective diff back to the model.
 */
export const editFileTool: ToolHandler = {
  definition: {
    name: "edit_file",
    description:
      "Replace a unique target snippet in a file. Fails if target is missing, ambiguous (>1 match), or externally modified since last read.",
    sideEffectLevel: "L1",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path inside workspace" },
        target: { type: "string", description: "Exact existing text to replace (include 2-3 lines of context)" },
        replacement: { type: "string", description: "Replacement text" },
      },
      required: ["path", "target", "replacement"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const abs = resolveInsideWorkspace(ctx.workspaceDir, String(args.path ?? ""));
      const target = String(args.target ?? "");
      const replacement = String(args.replacement ?? "");
      if (!target) return { isError: true, content: "target must be non-empty" };
      if (!fs.existsSync(abs)) return { isError: true, content: `File not found: ${args.path}` };

      const current = fs.readFileSync(abs, "utf8");
      const currentHash = sha256(current);
      const lastSeenHash = ctx.fileHashes.get(abs);
      if (lastSeenHash && lastSeenHash !== currentHash) {
        return {
          isError: true,
          content: `EXTERNAL_FILE_CHANGED: "${args.path}" was modified outside the agent since your last read_file. Re-read the file before editing.`,
        };
      }

      // 1. Exact unique match
      const exactMatches = findAllIndices(current, target);
      if (exactMatches.length === 1) {
        recordRollbackSnapshot(ctx, abs);
        const idx = exactMatches[0];
        const updated = current.slice(0, idx) + replacement + current.slice(idx + target.length);
        fs.writeFileSync(abs, updated, "utf8");
        ctx.fileHashes.set(abs, sha256(updated));
        const startLine = current.slice(0, idx).split("\n").length;
        const syntax = verifyFileSyntax(abs, updated);
        const syntaxNote = syntax.ok ? "" : `\n[SYNTAX_WARNING] ${syntax.error}`;
        return {
          isError: false,
          content: `Edited ${path.relative(ctx.workspaceDir, abs)} at line ${startLine} (exact unique match, ${target.split("\n").length} -> ${replacement.split("\n").length} lines).${syntaxNote}`,
        };
      }
      if (exactMatches.length > 1) {
        return {
          isError: true,
          content: `AMBIGUOUS_MATCH: Found ${exactMatches.length} exact occurrences of target in ${args.path}. Include more surrounding lines.`,
        };
      }

      // 2. Whitespace-trimmed line-level unique fuzzy match
      const fileLines = current.split("\n");
      const targetLines = target.split("\n").map((l) => l.trim());
      const fuzzyStarts: number[] = [];
      for (let i = 0; i <= fileLines.length - targetLines.length; i++) {
        let matched = true;
        for (let j = 0; j < targetLines.length; j++) {
          if (fileLines[i + j].trim() !== targetLines[j]) {
            matched = false;
            break;
          }
        }
        if (matched) fuzzyStarts.push(i);
      }

      if (fuzzyStarts.length === 1) {
        recordRollbackSnapshot(ctx, abs);
        const startIdx = fuzzyStarts[0];
        const nextLines = [
          ...fileLines.slice(0, startIdx),
          ...replacement.split("\n"),
          ...fileLines.slice(startIdx + targetLines.length),
        ];
        const updated = nextLines.join("\n");
        fs.writeFileSync(abs, updated, "utf8");
        ctx.fileHashes.set(abs, sha256(updated));
        const syntax = verifyFileSyntax(abs, updated);
        const syntaxNote = syntax.ok ? "" : `\n[SYNTAX_WARNING] ${syntax.error}`;
        return {
          isError: false,
          content: `Edited ${path.relative(ctx.workspaceDir, abs)} at line ${startIdx + 1} (unique fuzzy whitespace match, ${targetLines.length} -> ${replacement.split("\n").length} lines).${syntaxNote}`,
        };
      }
      if (fuzzyStarts.length > 1) {
        return {
          isError: true,
          content: `AMBIGUOUS_FUZZY_MATCH: Found ${fuzzyStarts.length} similar blocks in ${args.path} at lines ${fuzzyStarts.map((s) => s + 1).join(", ")}. Provide more unique context.`,
        };
      }

      return {
        isError: true,
        content: `TARGET_NOT_FOUND in ${args.path}. Re-read the target line range before retrying.`,
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};

export const writeFileTool: ToolHandler = {
  definition: {
    name: "write_file",
    description: "Create or overwrite a file inside the workspace.",
    sideEffectLevel: "L1",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "File path inside workspace" },
        content: { type: "string", description: "Full file content" },
      },
      required: ["path", "content"],
    },
  },
  async execute(args: Record<string, unknown>, ctx: ToolExecutionContext): Promise<ToolExecutionResult> {
    try {
      const abs = resolveInsideWorkspace(ctx.workspaceDir, String(args.path ?? ""));
      const content = String(args.content ?? "");
      recordRollbackSnapshot(ctx, abs);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
      ctx.fileHashes.set(abs, sha256(content));
      const syntax = verifyFileSyntax(abs, content);
      const syntaxNote = syntax.ok ? "" : `\n[SYNTAX_WARNING] ${syntax.error}`;
      return {
        isError: false,
        content: `Wrote ${path.relative(ctx.workspaceDir, abs)} (${content.split("\n").length} lines, ${content.length} chars).${syntaxNote}`,
      };
    } catch (err) {
      return { isError: true, content: (err as Error).message };
    }
  },
};

function findAllIndices(haystack: string, needle: string): number[] {
  const out: number[] = [];
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    out.push(idx);
    pos = idx + needle.length;
  }
  return out;
}
