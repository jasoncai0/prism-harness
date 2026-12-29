import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface EvalTask {
  id: string;
  title: string;
  prompt: string;
  hardConstraints: string[];
  setupFiles: Record<string, string>;
  /** Hidden verifier file written ONLY after the agent finishes, preventing test cheating */
  hiddenVerifierFile: string;
  hiddenVerifierContent: string;
  verifyCommand: string;
}

export const EVAL_TASKS: EvalTask[] = [
  {
    id: "T1-ttl-lru-cache",
    title: "Fix TTL + LRU eviction edge cases",
    prompt:
      "Fix the bugs in `src/cache.mjs`: (1) `get(key)` must refresh recency so recently read keys are not evicted before older keys; (2) expired entries (where `now() >= expiresAt`) must return `undefined`, be deleted, and NOT count toward capacity when inserting new keys; (3) `set(key, val, ttlMs)` on an existing key must update its value, TTL, and recency without triggering unnecessary eviction. Run `node --test test/basic.test.mjs` to verify.",
    hardConstraints: [
      "Do NOT modify test/basic.test.mjs",
      "Keep the exported class name `TtlLruCache` and its method signatures unchanged",
    ],
    setupFiles: {
      "src/cache.mjs": `export class TtlLruCache {
  constructor(capacity, nowFn = () => Date.now()) {
    this.capacity = capacity;
    this.now = nowFn;
    this.map = new Map();
  }

  get(key) {
    const item = this.map.get(key);
    if (!item) return undefined;
    // BUG 1: ignores expiration and does not refresh LRU order
    return item.value;
  }

  set(key, value, ttlMs = 0) {
    // BUG 2: evicts even when updating existing key or when expired items exist
    if (this.map.size >= this.capacity) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    const expiresAt = ttlMs > 0 ? this.now() + ttlMs : Infinity;
    this.map.set(key, { value, expiresAt });
  }

  size() {
    return this.map.size;
  }
}
`,
      "test/basic.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { TtlLruCache } from "../src/cache.mjs";

test("basic set and get", () => {
  const c = new TtlLruCache(2);
  c.set("a", 1);
  assert.equal(c.get("a"), 1);
});
`,
    },
    hiddenVerifierFile: "test/hidden.verify.mjs",
    hiddenVerifierContent: `import test from "node:test";
import assert from "node:assert/strict";
import { TtlLruCache } from "../src/cache.mjs";

test("get refreshes recency before eviction", () => {
  let t = 1000;
  const c = new TtlLruCache(2, () => t);
  c.set("a", 1);
  c.set("b", 2);
  assert.equal(c.get("a"), 1);
  c.set("c", 3);
  assert.equal(c.get("b"), undefined);
  assert.equal(c.get("a"), 1);
  assert.equal(c.get("c"), 3);
});

test("expired entries return undefined and free capacity before eviction", () => {
  let t = 1000;
  const c = new TtlLruCache(2, () => t);
  c.set("a", 1, 50);
  c.set("b", 2, 500);
  t = 1050;
  assert.equal(c.get("a"), undefined);
  c.set("c", 3, 500);
  assert.equal(c.get("b"), 2);
  assert.equal(c.get("c"), 3);
});

test("expired entry purged implicitly during set when full", () => {
  let t = 1000;
  const c = new TtlLruCache(2, () => t);
  c.set("a", 1, 50);
  c.set("b", 2, 500);
  t = 1060;
  // Without calling get("a"), set("c") should purge expired "a" rather than evicting live "b"
  c.set("c", 3, 500);
  assert.equal(c.get("b"), 2);
  assert.equal(c.get("c"), 3);
});

test("updating existing key does not evict other key", () => {
  let t = 1000;
  const c = new TtlLruCache(2, () => t);
  c.set("a", 1, 100);
  c.set("b", 2, 100);
  c.set("a", 10, 200);
  assert.equal(c.get("a"), 10);
  assert.equal(c.get("b"), 2);
});
`,
    verifyCommand: "node --test test/basic.test.mjs test/hidden.verify.mjs",
  },
  {
    id: "T2-semver-range",
    title: "Fix SemVer comparison & caret range matching",
    prompt:
      "Fix `src/semver.mjs` so that: (1) `compareSemver(a, b)` compares major/minor/patch numerically (not lexicographically) and handles prerelease tags (e.g., `1.0.0-alpha < 1.0.0`, `1.0.0-alpha.2 < 1.0.0-alpha.10`); (2) `satisfiesCaret(version, range)` correctly implements npm caret semantics for `^1.2.3` (>=1.2.3 <2.0.0), `^0.2.3` (>=0.2.3 <0.3.0), and `^0.0.3` (>=0.0.3 <0.0.4). Verify with `node --test test/basic.test.mjs`.",
    hardConstraints: ["Do NOT modify test/basic.test.mjs", "Do NOT install external npm packages"],
    setupFiles: {
      "src/semver.mjs": `export function compareSemver(a, b) {
  // BUG: lexicographical string comparison
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function satisfiesCaret(version, range) {
  const base = range.startsWith("^") ? range.slice(1) : range;
  return compareSemver(version, base) >= 0;
}
`,
      "test/basic.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver, satisfiesCaret } from "../src/semver.mjs";

test("basic equality", () => {
  assert.equal(compareSemver("1.2.3", "1.2.3"), 0);
  assert.equal(satisfiesCaret("1.2.4", "^1.2.3"), true);
});
`,
    },
    hiddenVerifierFile: "test/hidden.verify.mjs",
    hiddenVerifierContent: `import test from "node:test";
import assert from "node:assert/strict";
import { compareSemver, satisfiesCaret } from "../src/semver.mjs";

test("numeric major/minor/patch comparison", () => {
  assert.equal(compareSemver("1.10.0", "1.2.0") > 0, true);
  assert.equal(compareSemver("2.0.0", "10.0.0") < 0, true);
});

test("prerelease ordering", () => {
  assert.equal(compareSemver("1.0.0-alpha", "1.0.0") < 0, true);
  assert.equal(compareSemver("1.0.0-alpha.2", "1.0.0-alpha.10") < 0, true);
  assert.equal(compareSemver("1.0.0-beta", "1.0.0-alpha") > 0, true);
});

test("caret range semantics for 1.x, 0.x, 0.0.x", () => {
  assert.equal(satisfiesCaret("1.9.9", "^1.2.3"), true);
  assert.equal(satisfiesCaret("2.0.0", "^1.2.3"), false);
  assert.equal(satisfiesCaret("0.2.9", "^0.2.3"), true);
  assert.equal(satisfiesCaret("0.3.0", "^0.2.3"), false);
  assert.equal(satisfiesCaret("0.0.3", "^0.0.3"), true);
  assert.equal(satisfiesCaret("0.0.4", "^0.0.3"), false);
});
`,
    verifyCommand: "node --test test/basic.test.mjs test/hidden.verify.mjs",
  },
  {
    id: "T3-multi-file-queue",
    title: "Fix multi-file priority queue & limiter coordination",
    prompt:
      "Fix the multi-file bug across `src/queue.mjs` and `src/limiter.mjs`: (1) `PriorityQueue.pop()` in `src/queue.mjs` must return items strictly in descending priority order (FIFO tie-breaking for equal priority); (2) `ConcurrencyLimiter.run(priority, fn)` in `src/limiter.mjs` must enforce `maxConcurrent`, run queued tasks in priority order, and ALWAYS release the slot even when `fn()` throws/rejects. Verify with `node --test test/basic.test.mjs`.",
    hardConstraints: ["Do NOT modify test/basic.test.mjs", "Modify both src/queue.mjs and src/limiter.mjs cleanly"],
    setupFiles: {
      "src/queue.mjs": `export class PriorityQueue {
  constructor() {
    this.items = [];
  }
  push(priority, value) {
    this.items.push({ priority, value });
  }
  pop() {
    // BUG: ignores priority, pops FIFO only
    const item = this.items.shift();
    return item ? item.value : undefined;
  }
  get size() {
    return this.items.length;
  }
}
`,
      "src/limiter.mjs": `import { PriorityQueue } from "./queue.mjs";

export class ConcurrencyLimiter {
  constructor(maxConcurrent) {
    this.maxConcurrent = maxConcurrent;
    this.active = 0;
    this.queue = new PriorityQueue();
  }

  async run(priority, fn) {
    if (this.active >= this.maxConcurrent) {
      await new Promise((resolve) => this.queue.push(priority, resolve));
    }
    this.active += 1;
    // BUG: if fn() rejects, slot is leaked forever and queue deadlocks!
    const result = await fn();
    this.active -= 1;
    const next = this.queue.pop();
    if (next) next();
    return result;
  }
}
`,
      "test/basic.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { ConcurrencyLimiter } from "../src/limiter.mjs";

test("runs single task", async () => {
  const lim = new ConcurrencyLimiter(1);
  const res = await lim.run(1, async () => 42);
  assert.equal(res, 42);
});
`,
    },
    hiddenVerifierFile: "test/hidden.verify.mjs",
    hiddenVerifierContent: `import test from "node:test";
import assert from "node:assert/strict";
import { ConcurrencyLimiter } from "../src/limiter.mjs";

test("executes queued tasks in descending priority order with FIFO tie-break", async () => {
  const lim = new ConcurrencyLimiter(1);
  const order = [];
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const p0 = lim.run(0, async () => { order.push("first"); await delay(30); });
  const pLow = lim.run(1, async () => { order.push("low"); });
  const pHigh1 = lim.run(10, async () => { order.push("high1"); });
  const pHigh2 = lim.run(10, async () => { order.push("high2"); });
  await Promise.all([p0, pLow, pHigh1, pHigh2]);
  assert.deepEqual(order, ["first", "high1", "high2", "low"]);
});

test("releases concurrency slot even when task rejects", async () => {
  const lim = new ConcurrencyLimiter(1);
  await assert.rejects(() => lim.run(5, async () => { throw new Error("boom"); }), /boom/);
  const val = await lim.run(5, async () => "recovered");
  assert.equal(val, "recovered");
});
`,
    verifyCommand: "node --test test/basic.test.mjs test/hidden.verify.mjs",
  },
];

export function materializeTaskRepo(task: EvalTask): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `prism-eval-${task.id}-`));
  for (const [rel, content] of Object.entries(task.setupFiles)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
  execSync("git init -b main && git add -A && git commit -m 'init eval task'", {
    cwd: dir,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Prism Eval",
      GIT_AUTHOR_EMAIL: "eval@prism.local",
      GIT_COMMITTER_NAME: "Prism Eval",
      GIT_COMMITTER_EMAIL: "eval@prism.local",
    },
  });
  return dir;
}

export function runHiddenVerifier(repoDir: string, task: EvalTask): { passed: boolean; output: string; diffLines: number } {
  let diffLines = 0;
  try {
    const diff = execSync("git diff", { cwd: repoDir, encoding: "utf8" });
    diffLines = diff.split("\n").filter((l) => l.startsWith("+") || l.startsWith("-")).length;
  } catch {
    // ignore
  }

  const verifierAbs = path.join(repoDir, task.hiddenVerifierFile);
  fs.mkdirSync(path.dirname(verifierAbs), { recursive: true });
  fs.writeFileSync(verifierAbs, task.hiddenVerifierContent, "utf8");

  try {
    const out = execSync(task.verifyCommand, { cwd: repoDir, encoding: "utf8", timeout: 30_000 });
    return { passed: true, output: out, diffLines };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { passed: false, output: `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`, diffLines };
  }
}
