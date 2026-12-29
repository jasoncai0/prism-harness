import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BlackboardEntry, CanonicalMessage, HandoffPacket, ProviderId, UsageStats } from "./ir.js";

export interface SavedSession {
  sessionId: string;
  task: string;
  updatedAt: number;
  messages: CanonicalMessage[];
}

/**
 * Persistent SQLite Event Log + Session Resume Store + Workspace File Blackboard (D7, V0.4).
 */
export class PrismStateStore {
  private readonly prismDir: string;
  private readonly db: DatabaseSync;

  constructor(workspaceDir: string) {
    this.prismDir = path.join(workspaceDir, ".prism");
    fs.mkdirSync(this.prismDir, { recursive: true });
    this.db = new DatabaseSync(path.join(this.prismDir, "events.sqlite"));
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        kind TEXT NOT NULL,
        lane TEXT NOT NULL,
        provider TEXT,
        payload_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        cached_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        ttft_ms INTEGER NOT NULL,
        total_ms INTEGER NOT NULL,
        estimated_usd REAL NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        task TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        messages_json TEXT NOT NULL
      );
    `);
  }

  logEvent(sessionId: string, kind: string, lane: string, provider: ProviderId | null, payload: unknown): void {
    const stmt = this.db.prepare(
      `INSERT INTO events (session_id, ts, kind, lane, provider, payload_json) VALUES (?, ?, ?, ?, ?, ?)`
    );
    stmt.run(sessionId, Date.now(), kind, lane, provider, JSON.stringify(payload));
  }

  logUsage(sessionId: string, stats: UsageStats): void {
    const stmt = this.db.prepare(
      `INSERT INTO usage_log (session_id, ts, provider, model, input_tokens, cached_tokens, output_tokens, ttft_ms, total_ms, estimated_usd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    stmt.run(
      sessionId,
      Date.now(),
      stats.provider,
      stats.model,
      stats.inputTokens,
      stats.cachedInputTokens,
      stats.outputTokens,
      stats.ttftMs,
      stats.totalMs,
      stats.estimatedUsd
    );
  }

  saveSessionSnapshot(sessionId: string, task: string, messages: CanonicalMessage[]): void {
    const stmt = this.db.prepare(
      `INSERT INTO sessions (session_id, task, updated_at, messages_json)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET task=excluded.task, updated_at=excluded.updated_at, messages_json=excluded.messages_json`
    );
    stmt.run(sessionId, task, Date.now(), JSON.stringify(messages));
  }

  loadSessionSnapshot(sessionId: string): SavedSession | null {
    const stmt = this.db.prepare(`SELECT session_id, task, updated_at, messages_json FROM sessions WHERE session_id = ?`);
    const row = stmt.get(sessionId) as
      | { session_id: string; task: string; updated_at: number; messages_json: string }
      | undefined;
    if (!row) return null;
    return {
      sessionId: row.session_id,
      task: row.task,
      updatedAt: row.updated_at,
      messages: JSON.parse(row.messages_json) as CanonicalMessage[],
    };
  }

  writeHandoff(packet: HandoffPacket): string {
    const outPath = path.join(this.prismDir, "handoff.json");
    fs.writeFileSync(outPath, JSON.stringify(packet, null, 2), "utf8");
    return outPath;
  }

  readHandoff(): HandoffPacket | null {
    const outPath = path.join(this.prismDir, "handoff.json");
    if (!fs.existsSync(outPath)) return null;
    return JSON.parse(fs.readFileSync(outPath, "utf8")) as HandoffPacket;
  }

  appendBlackboard(entry: Omit<BlackboardEntry, "id" | "createdAt">): BlackboardEntry {
    const bbPath = path.join(this.prismDir, "blackboard.json");
    const existing: BlackboardEntry[] = fs.existsSync(bbPath)
      ? (JSON.parse(fs.readFileSync(bbPath, "utf8")) as BlackboardEntry[])
      : [];
    const full: BlackboardEntry = {
      ...entry,
      id: `bb_${Date.now()}_${existing.length + 1}`,
      createdAt: Date.now(),
    };
    existing.push(full);
    fs.writeFileSync(bbPath, JSON.stringify(existing, null, 2), "utf8");
    return full;
  }

  readBlackboard(): BlackboardEntry[] {
    const bbPath = path.join(this.prismDir, "blackboard.json");
    if (!fs.existsSync(bbPath)) return [];
    return JSON.parse(fs.readFileSync(bbPath, "utf8")) as BlackboardEntry[];
  }

  close(): void {
    this.db.close();
  }
}
