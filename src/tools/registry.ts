import type { LaneRole, ToolDefinition } from "../core/ir.js";
import { editFileTool, readFileTool, writeFileTool } from "./fs-edit.js";
import { grepCodeTool, listFilesTool } from "./search.js";
import { runShellTool } from "./shell.js";
import { codeOutlineTool } from "./syntax-outline.js";
import type { ToolHandler } from "./types.js";

/**
 * Frozen per-lane tool registry (V0.3 with code_outline L0 retrieval shaping).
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
        return new ToolRegistry([listFilesTool, grepCodeTool, codeOutlineTool, readFileTool]);
      case "fast":
        return new ToolRegistry([codeOutlineTool, readFileTool, editFileTool]);
      case "main":
      default:
        return new ToolRegistry([
          listFilesTool,
          grepCodeTool,
          codeOutlineTool,
          readFileTool,
          editFileTool,
          writeFileTool,
          runShellTool,
        ]);
    }
  }

  getDefinitions(): ToolDefinition[] {
    return [...this.handlers.values()].map((h) => h.definition);
  }

  get(name: string): ToolHandler | undefined {
    return this.handlers.get(name);
  }
}
