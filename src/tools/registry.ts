import type { LaneRole, ToolDefinition } from "../core/ir.js";
import { editFileTool, readFileTool, writeFileTool } from "./fs-edit.js";
import { grepCodeTool, listFilesTool } from "./search.js";
import { runShellTool } from "./shell.js";
import type { ToolHandler } from "./types.js";

/**
 * Frozen per-lane tool registry (Optimization 2: Tool Budget Control).
 * - explore: strictly L0 read-only tools.
 * - critic: strictly L0 read-only tools (inspects diff & files, never mutates).
 * - main: L0 + L1 + L2-gated shell.
 * Tool lists are frozen at lane initialization to protect KV Cache prefixes.
 */
export class ToolRegistry {
  private readonly handlers = new Map<string, ToolHandler>();

  constructor(handlers: ToolHandler[]) {
    for (const h of handlers) {
      this.handlers.set(h.definition.name, h);
    }
  }

  static forLane(lane: LaneRole): ToolRegistry {
    switch (lane) {
      case "explore":
      case "critic":
        return new ToolRegistry([listFilesTool, grepCodeTool, readFileTool]);
      case "fast":
        return new ToolRegistry([readFileTool, editFileTool]);
      case "main":
      default:
        return new ToolRegistry([listFilesTool, grepCodeTool, readFileTool, editFileTool, writeFileTool, runShellTool]);
    }
  }

  getDefinitions(): ToolDefinition[] {
    return [...this.handlers.values()].map((h) => h.definition);
  }

  get(name: string): ToolHandler | undefined {
    return this.handlers.get(name);
  }
}
