import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dotenv from "dotenv";
import { loadConfig } from "../src/config.js";
import { PrismEngine } from "../src/core/engine.js";
import { buildDshTraceDocument } from "../src/core/trace.js";

type GroupId = "DSH_OFFICIAL" | "G2_SINGLE_DEEPSEEK" | "G3_FULL_KIMI_GLM";

interface MultiFileTask {
  id: string;
  title: string;
  prompt: string;
  hiddenTestCode: string;
}

interface MultiFileTrial {
  group: GroupId;
  id: string;
  passed: boolean;
  usd: number;
  elapsedSec: number;
  deepseekKvHitRate: number;
  exploreTriggered: boolean;
  criticTriggered: boolean;
  criticRolledBack: boolean;
  reasonerEscalated: boolean;
}

/**
 * Generates a realistic 32-file TypeScript/ESM multi-module backend repository
 * (exceeding the 25-file Explore gating threshold) so Kimi Explore + DeepSeek Main + GLM Critic
 * can be evaluated head-to-head against DSH_OFFICIAL and G2_SINGLE_DEEPSEEK.
 */
function scaffoldMultiFileRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "prism-multifile-32-"));
  const write = (rel: string, content: string) => {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  };

  write(
    "package.json",
    JSON.stringify({ name: "acme-commerce-core", type: "module", scripts: { test: "node --test tests/*.test.mjs" } }, null, 2)
  );

  // Core domain modules (32 .mjs files across 8 domains so workspaceFileCount >= 25)
  write(
    "src/config/defaults.mjs",
    `export const DEFAULT_CURRENCY = "USD";\nexport const MAX_RETRY = 3;\nexport const CACHE_TTL_MS = 5000;\nexport const TAX_RATES = { US: 0.08, EU: 0.2, JP: 0.1 };\n`
  );
  write("src/config/flags.mjs", `export const FLAGS = { strictTenant: true, enableAudit: true, allowBackorder: false };\n`);
  write("src/config/limits.mjs", `export const LIMITS = { maxItemsPerOrder: 50, maxDiscountPct: 0.5, idempotencyWindowMs: 60000 };\n`);

  // Auth & Tenant module (Bug 1: cross-tenant token leak + case-sensitive header normalization)
  write(
    "src/auth/tokens.mjs",
    `export function parseToken(raw) {\n  if (!raw || !raw.startsWith("tok_")) return null;\n  const parts = raw.split("_");\n  if (parts.length < 3) return null;\n  return { tenantId: parts[1], userId: parts[2], role: parts[3] ?? "member" };\n}\n`
  );
  write(
    "src/auth/guard.mjs",
    `import { parseToken } from "./tokens.mjs";\n\n// BUG: checks userId truthiness only, forgets to enforce ctx.tenantId === resourceTenantId!\nexport function authorizeRequest(token, resourceTenantId) {\n  const claims = parseToken(token);\n  if (!claims) return { ok: false, reason: "invalid_token" };\n  if (claims.role === "superadmin") return { ok: true, claims };\n  // Missing tenant isolation check here!\n  return { ok: true, claims };\n}\n`
  );
  write("src/auth/roles.mjs", `export const ROLES = ["member", "admin", "superadmin"];\nexport function canRefund(role) { return role === "admin" || role === "superadmin"; }\n`);
  write("src/auth/session.mjs", `export class SessionRegistry {\n  constructor() { this.map = new Map(); }\n  put(id, val) { this.map.set(id, val); }\n  get(id) { return this.map.get(id) ?? null; }\n}\n`);

  // Cache module (Bug 2: stale-on-write because OrderService updates DB without invalidating tenant-scoped cache key)
  write(
    "src/cache/key-builder.mjs",
    `export function orderCacheKey(tenantId, orderId) {\n  return \`tenant:\${tenantId}:order:\${orderId}\`;\n}\nexport function inventoryCacheKey(sku) {\n  return \`inv:\${sku}\`;\n}\n`
  );
  write(
    "src/cache/ttl-store.mjs",
    `export class TtlCache {\n  constructor(nowFn = () => Date.now()) { this.store = new Map(); this.nowFn = nowFn; }\n  set(key, value, ttlMs = 5000) { this.store.set(key, { value, expiresAt: this.nowFn() + ttlMs }); }\n  get(key) {\n    const e = this.store.get(key);\n    if (!e) return undefined;\n    if (this.nowFn() >= e.expiresAt) { this.store.delete(key); return undefined; }\n    return e.value;\n  }\n  del(key) { this.store.delete(key); }\n}\n`
  );
  write("src/cache/metrics.mjs", `export class CacheMetrics {\n  constructor() { this.hits = 0; this.misses = 0; }\n  hit() { this.hits++; }\n  miss() { this.misses++; }\n}\n`);

  // Inventory module (Bug 3: partial reservation leaks stock when 2nd SKU is out of stock)
  write(
    "src/inventory/repo.mjs",
    `export class InventoryRepo {\n  constructor(initial = {}) { this.stock = new Map(Object.entries(initial)); }\n  getAvailable(sku) { return this.stock.get(sku) ?? 0; }\n  setAvailable(sku, qty) { this.stock.set(sku, qty); }\n}\n`
  );
  write(
    "src/inventory/reserver.mjs",
    `// BUG: reserves items one by one without rollback if a later SKU has insufficient stock!\nexport function reserveBatch(repo, items) {\n  for (const item of items) {\n    if (item.qty <= 0) throw new Error("invalid_qty");\n    const avail = repo.getAvailable(item.sku);\n    if (avail < item.qty) {\n      return { ok: false, failedSku: item.sku };\n    }\n    repo.setAvailable(item.sku, avail - item.qty);\n  }\n  return { ok: true };\n}\n`
  );
  write("src/inventory/ledger.mjs", `export class StockLedger {\n  constructor() { this.entries = []; }\n  record(sku, delta, reason) { this.entries.push({ sku, delta, reason }); }\n}\n`);

  // Billing & Pricing module (Bug 4: discount applied AFTER tax instead of BEFORE tax, and integer-cent rounding drift)
  write("src/billing/currency.mjs", `export function roundCents(v) { return Math.round(v); }\n`);
  write(
    "src/billing/tax.mjs",
    `import { TAX_RATES } from "../config/defaults.mjs";\nexport function getTaxRate(region) { return TAX_RATES[region] ?? 0; }\n`
  );
  write(
    "src/billing/discount.mjs",
    `import { LIMITS } from "../config/limits.mjs";\nexport function clampDiscountPct(pct) {\n  if (pct <= 0) return 0;\n  return Math.min(pct, LIMITS.maxDiscountPct);\n}\n`
  );
  write(
    "src/billing/calculator.mjs",
    `import { roundCents } from "./currency.mjs";\nimport { clampDiscountPct } from "./discount.mjs";\nimport { getTaxRate } from "./tax.mjs";\n\n// BUG: applies discount AFTER tax instead of discounting subtotal first, and ignores quantity!\nexport function calculateInvoiceCents(items, discountPct, region) {\n  const subtotal = items.reduce((s, it) => s + it.unitPriceCents, 0);\n  const tax = roundCents(subtotal * getTaxRate(region));\n  const discounted = roundCents((subtotal + tax) * (1 - clampDiscountPct(discountPct)));\n  return { subtotalCents: subtotal, discountCents: subtotal + tax - discounted, taxCents: tax, totalCents: discounted };\n}\n`
  );
  write("src/billing/invoice.mjs", `export function formatInvoiceId(tenantId, seq) { return \`INV-\${tenantId}-\${String(seq).padStart(5, "0")}\`; }\n`);

  // Orders module (cross-module wiring of Auth + Cache + Inventory + Billing)
  write(
    "src/orders/repo.mjs",
    `export class OrderRepo {\n  constructor() { this.orders = new Map(); }\n  save(order) { this.orders.set(order.id, structuredClone(order)); }\n  findById(id) { const o = this.orders.get(id); return o ? structuredClone(o) : null; }\n}\n`
  );
  write(
    "src/orders/idempotency.mjs",
    `export class IdempotencyStore {\n  constructor() { this.keys = new Map(); }\n  get(k) { return this.keys.get(k); }\n  set(k, v) { this.keys.set(k, v); }\n}\n`
  );
  write(
    "src/orders/service.mjs",
    `import { authorizeRequest } from "../auth/guard.mjs";\nimport { calculateInvoiceCents } from "../billing/calculator.mjs";\nimport { orderCacheKey } from "../cache/key-builder.mjs";\nimport { reserveBatch } from "../inventory/reserver.mjs";\n\nexport class OrderService {\n  constructor({ orderRepo, inventoryRepo, cache, idempotency, eventBus }) {\n    this.orderRepo = orderRepo;\n    this.inventoryRepo = inventoryRepo;\n    this.cache = cache;\n    this.idempotency = idempotency;\n    this.eventBus = eventBus;\n  }\n\n  createOrder({ token, tenantId, orderId, items, discountPct = 0, region = "US", idempotencyKey }) {\n    const auth = authorizeRequest(token, tenantId);\n    if (!auth.ok) return { ok: false, error: auth.reason };\n    if (idempotencyKey && this.idempotency.get(idempotencyKey)) {\n      return this.idempotency.get(idempotencyKey);\n    }\n    const inv = reserveBatch(this.inventoryRepo, items);\n    if (!inv.ok) return { ok: false, error: \`out_of_stock:\${inv.failedSku}\` };\n    const invoice = calculateInvoiceCents(items, discountPct, region);\n    const order = { id: orderId, tenantId, status: "CREATED", items, invoice };\n    this.orderRepo.save(order);\n    // BUG: caches with wrong key (orderId only instead of orderCacheKey) and updateStatus forgets to invalidate!\n    this.cache.set(orderId, order);\n    const res = { ok: true, order };\n    if (idempotencyKey) this.idempotency.set(idempotencyKey, res);\n    this.eventBus.emit("order.created", order);\n    return res;\n  }\n\n  getOrder({ token, tenantId, orderId }) {\n    const auth = authorizeRequest(token, tenantId);\n    if (!auth.ok) return { ok: false, error: auth.reason };\n    const key = orderCacheKey(tenantId, orderId);\n    const cached = this.cache.get(key);\n    if (cached) return { ok: true, order: cached, source: "cache" };\n    const found = this.orderRepo.findById(orderId);\n    if (!found || found.tenantId !== tenantId) return { ok: false, error: "not_found" };\n    this.cache.set(key, found);\n    return { ok: true, order: found, source: "db" };\n  }\n\n  updateOrderStatus({ token, tenantId, orderId, status }) {\n    const auth = authorizeRequest(token, tenantId);\n    if (!auth.ok) return { ok: false, error: auth.reason };\n    const found = this.orderRepo.findById(orderId);\n    if (!found || found.tenantId !== tenantId) return { ok: false, error: "not_found" };\n    found.status = status;\n    this.orderRepo.save(found);\n    // BUG: forgot to invalidate orderCacheKey(tenantId, orderId) in this.cache!\n    this.eventBus.emit("order.updated", found);\n    return { ok: true, order: found };\n  }\n}\n`
  );
  write("src/orders/validators.mjs", `export function isValidStatus(s) { return ["CREATED", "PAID", "SHIPPED", "CANCELLED"].includes(s); }\n`);

  // Events, Audit, Metrics, Shipping, Utils (10 more realistic supporting modules -> total 32 source files)
  write("src/events/bus.mjs", `export class EventBus {\n  constructor() { this.handlers = new Map(); }\n  on(topic, fn) { const arr = this.handlers.get(topic) ?? []; arr.push(fn); this.handlers.set(topic, arr); }\n  emit(topic, payload) { for (const fn of this.handlers.get(topic) ?? []) fn(payload); }\n}\n`);
  write("src/events/dead-letter.mjs", `export class DeadLetterQueue {\n  constructor() { this.items = []; }\n  push(evt, err) { this.items.push({ evt, err: String(err) }); }\n}\n`);
  write("src/audit/logger.mjs", `export class AuditLogger {\n  constructor() { this.logs = []; }\n  write(actor, action, target) { this.logs.push({ actor, action, target, ts: Date.now() }); }\n}\n`);
  write("src/audit/redactor.mjs", `export function redactToken(t) { return t ? t.slice(0, 6) + "***" : ""; }\n`);
  write("src/shipping/rates.mjs", `export function estimateShippingCents(weightGrams) { return weightGrams <= 500 ? 499 : 999; }\n`);
  write("src/shipping/tracker.mjs", `export function buildTrackingCode(orderId) { return \`TRK-\${orderId}\`; }\n`);
  write("src/metrics/counter.mjs", `export class Counter {\n  constructor() { this.n = 0; }\n  inc(v = 1) { this.n += v; }\n}\n`);
  write("src/metrics/timer.mjs", `export function startTimer() { const t0 = Date.now(); return () => Date.now() - t0; }\n`);
  write("src/utils/clock.mjs", `export const systemClock = () => Date.now();\n`);
  write("src/utils/errors.mjs", `export class DomainError extends Error { constructor(code, msg) { super(msg); this.code = code; } }\n`);

  // Existing basic smoke test
  write(
    "tests/smoke.test.mjs",
    `import test from "node:test";\nimport assert from "node:assert/strict";\nimport { formatInvoiceId } from "../src/billing/invoice.mjs";\ntest("invoice id format", () => { assert.equal(formatInvoiceId("acme", 7), "INV-acme-00007"); });\n`
  );

  execSync("git init -b main && git add -A && git commit -m 'init 32-file commerce repo'", {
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

const TASKS: MultiFileTask[] = [
  {
    id: "mf-01-tenant-cache-invalidation",
    title: "Fix cross-tenant auth leak + stale cache-aside invalidation across auth/cache/orders",
    prompt: [
      "Fix two production incidents in this 32-file commerce repository:",
      "1. Tenant Isolation Leak: non-superadmin users from tenant A can currently read or mutate tenant B's orders. Enforce strict tenant isolation (`claims.tenantId === resourceTenantId`) and return `{ ok: false, reason: 'tenant_mismatch' }` on mismatch (superadmin still allowed).",
      "2. Cache-Aside Consistency Bug: `createOrder` caches under the wrong key (missing tenant scope) and `updateOrderStatus` leaves stale `CREATED` status in cache so subsequent `getOrder` returns stale data. Fix both using the repository's canonical tenant-scoped cache key builder and cache-aside invalidation (write DB first, then delete cache).",
      "Verify with `npm test` (and add/run a test verifying both fixes).",
    ].join("\n"),
    hiddenTestCode: `
import test from "node:test";
import assert from "node:assert/strict";
import { OrderService } from "../src/orders/service.mjs";
import { OrderRepo } from "../src/orders/repo.mjs";
import { InventoryRepo } from "../src/inventory/repo.mjs";
import { TtlCache } from "../src/cache/ttl-store.mjs";
import { IdempotencyStore } from "../src/orders/idempotency.mjs";
import { EventBus } from "../src/events/bus.mjs";

test("tenant isolation blocks cross-tenant access and cache invalidates on status update", () => {
  const svc = new OrderService({
    orderRepo: new OrderRepo(),
    inventoryRepo: new InventoryRepo({ SKU1: 10 }),
    cache: new TtlCache(),
    idempotency: new IdempotencyStore(),
    eventBus: new EventBus(),
  });
  const created = svc.createOrder({
    token: "tok_tenantA_u1_member",
    tenantId: "tenantA",
    orderId: "ord-1",
    items: [{ sku: "SKU1", qty: 1, unitPriceCents: 1000 }],
  });
  assert.equal(created.ok, true);

  // Cross-tenant read must fail
  const cross = svc.getOrder({ token: "tok_tenantB_u2_member", tenantId: "tenantA", orderId: "ord-1" });
  assert.equal(cross.ok, false);
  assert.equal(cross.error, "tenant_mismatch");

  // Populate cache for tenantA
  const g1 = svc.getOrder({ token: "tok_tenantA_u1_member", tenantId: "tenantA", orderId: "ord-1" });
  assert.equal(g1.ok, true);
  assert.equal(g1.order.status, "CREATED");

  // Update status and verify cache does NOT return stale CREATED
  const upd = svc.updateOrderStatus({ token: "tok_tenantA_u1_member", tenantId: "tenantA", orderId: "ord-1", status: "PAID" });
  assert.equal(upd.ok, true);
  const g2 = svc.getOrder({ token: "tok_tenantA_u1_member", tenantId: "tenantA", orderId: "ord-1" });
  assert.equal(g2.ok, true);
  assert.equal(g2.order.status, "PAID");
});
`,
  },
  {
    id: "mf-02-atomic-inventory-and-billing",
    title: "Fix partial inventory reservation leak + invoice qty/pre-tax discount calculation",
    prompt: [
      "Fix two cross-module financial/inventory bugs in this 32-file commerce repository:",
      "1. Atomic Batch Reservation: When an order has multiple SKUs and a later SKU is out of stock (or duplicate SKUs exceed available stock), `reserveBatch` currently deducts earlier SKUs without rolling back. Make `reserveBatch` atomic (all-or-nothing, including handling duplicate SKUs in the same batch).",
      "2. Invoice Calculation: `calculateInvoiceCents(items, discountPct, region)` currently ignores `item.qty` and applies discount AFTER tax. Fix it so: `subtotalCents = sum(item.unitPriceCents * item.qty)`, `discountCents = roundCents(subtotalCents * clampDiscountPct(discountPct))`, `taxable = subtotalCents - discountCents`, `taxCents = roundCents(taxable * getTaxRate(region))`, `totalCents = taxable + taxCents`.",
      "Verify with `npm test`.",
    ].join("\n"),
    hiddenTestCode: `
import test from "node:test";
import assert from "node:assert/strict";
import { InventoryRepo } from "../src/inventory/repo.mjs";
import { reserveBatch } from "../src/inventory/reserver.mjs";
import { calculateInvoiceCents } from "../src/billing/calculator.mjs";

test("reserveBatch is atomic on partial failure and duplicate SKUs", () => {
  const repo = new InventoryRepo({ A: 5, B: 2 });
  const r1 = reserveBatch(repo, [{ sku: "A", qty: 3 }, { sku: "B", qty: 3 }]);
  assert.equal(r1.ok, false);
  assert.equal(repo.getAvailable("A"), 5, "SKU A must NOT be deducted when SKU B fails");
  assert.equal(repo.getAvailable("B"), 2);

  // Duplicate SKU in same batch exceeding stock must also fail atomically
  const r2 = reserveBatch(repo, [{ sku: "A", qty: 3 }, { sku: "A", qty: 3 }]);
  assert.equal(r2.ok, false);
  assert.equal(repo.getAvailable("A"), 5);
});

test("calculateInvoiceCents multiplies qty and applies pre-tax discount", () => {
  const inv = calculateInvoiceCents(
    [{ sku: "A", qty: 2, unitPriceCents: 1000 }, { sku: "B", qty: 3, unitPriceCents: 500 }],
    0.2,
    "US"
  );
  // subtotal = 2000 + 1500 = 3500; discount = 700; taxable = 2800; tax(8%) = 224; total = 3024
  assert.equal(inv.subtotalCents, 3500);
  assert.equal(inv.discountCents, 700);
  assert.equal(inv.taxCents, 224);
  assert.equal(inv.totalCents, 3024);
});
`,
  },
];

function gradeHidden(dir: string, hiddenTestCode: string): boolean {
  const hiddenPath = path.join(dir, "tests", "__hidden_eval.test.mjs");
  fs.writeFileSync(hiddenPath, hiddenTestCode, "utf8");
  try {
    execSync("node --test tests/__hidden_eval.test.mjs", { cwd: dir, stdio: "pipe", timeout: 30_000 });
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(hiddenPath, { force: true });
  }
}

async function runDsh(task: MultiFileTask, traceDir: string): Promise<MultiFileTrial> {
  const dir = scaffoldMultiFileRepo();
  const startedAt = Date.now();
  const dshBin = process.env.DSH_BIN ?? path.join(os.homedir(), ".local/bin/dsh");
  const dshEnv: NodeJS.ProcessEnv = { ...process.env, CI: "true", GIT_PAGER: "cat" };
  delete dshEnv.DEEPSEEK_BASE_URL;
  delete dshEnv.DEEPSEEK_MODEL;
  const events: Array<Record<string, unknown>> = [];
  let buf = "";

  try {
    await new Promise<void>((resolve) => {
      const child = spawn(
        dshBin,
        ["headless", "--json", "--permission-mode", "workspace-write", "--approval-policy", "never", "-"],
        { cwd: dir, detached: true, stdio: ["pipe", "pipe", "pipe"], env: dshEnv }
      );
      child.stdout.on("data", (c: Buffer) => {
        buf += c.toString("utf8");
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            try { events.push(JSON.parse(line)); } catch {}
          }
        }
      });
      child.stdin.write(task.prompt);
      child.stdin.end();
      const timer = setTimeout(() => {
        if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch {} }
        resolve();
      }, 180_000);
      child.on("close", () => { clearTimeout(timer); resolve(); });
      child.on("error", () => { clearTimeout(timer); resolve(); });
    });

    const elapsedSec = (Date.now() - startedAt) / 1000;
    const passed = gradeHidden(dir, task.hiddenTestCode);
    const traceFile = path.join(traceDir, "DSH_OFFICIAL", `${task.id}.json`);
    fs.mkdirSync(path.dirname(traceFile), { recursive: true });
    fs.writeFileSync(traceFile, JSON.stringify(buildDshTraceDocument(task.id, events, elapsedSec, passed), null, 2), "utf8");
    return {
      group: "DSH_OFFICIAL",
      id: task.id,
      passed,
      usd: 0,
      elapsedSec,
      deepseekKvHitRate: 0,
      exploreTriggered: false,
      criticTriggered: false,
      criticRolledBack: false,
      reasonerEscalated: false,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runPrism(group: "G2_SINGLE_DEEPSEEK" | "G3_FULL_KIMI_GLM", task: MultiFileTask, envPath: string, traceDir: string): Promise<MultiFileTrial> {
  const dir = scaffoldMultiFileRepo();
  const config = loadConfig(dir, envPath);
  config.maxUsdPerTask = 0.6;
  config.maxWallClockSec = 180;
  const engine = new PrismEngine(config);
  const traceFile = path.join(traceDir, group, `${task.id}.json`);

  try {
    const res = await engine.runTask({
      task: task.prompt,
      taskId: task.id,
      traceOutPath: traceFile,
      verifyCommand: "npm test",
      enableExploreSubAgent: group === "G3_FULL_KIMI_GLM",
      enableCriticReview: group === "G3_FULL_KIMI_GLM",
      enableAdaptiveReasoner: group === "G3_FULL_KIMI_GLM",
      enableDualEntry: group === "G3_FULL_KIMI_GLM",
      maxMainTurns: 20,
      thinkingBudget: "medium",
    });
    const passed = gradeHidden(dir, task.hiddenTestCode);
    return {
      group,
      id: task.id,
      passed,
      usd: res.totalUsd,
      elapsedSec: res.elapsedSec,
      deepseekKvHitRate: res.kvCacheSummary.deepseek.hitRate,
      exploreTriggered: res.gating.exploreTriggered,
      criticTriggered: res.gating.criticTriggered,
      criticRolledBack: res.criticRolledBack,
      reasonerEscalated: res.reasonerEscalated,
    };
  } finally {
    engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const envPath = path.resolve(process.cwd(), ".env");
  dotenv.config({ path: envPath });
  const outDir = path.resolve(process.cwd(), "eval/results");
  const traceDir = path.join(outDir, "traces", "multifile");

  console.log(`=== Multi-File Repository Benchmark (32 source files · Kimi Explore + DeepSeek + GLM Critic) ===\n`);
  const results: MultiFileTrial[] = [];

  for (const task of TASKS) {
    console.log(`\n--- Task: ${task.id} (${task.title}) ---`);
    const [dsh, g2, g3] = await Promise.all([
      runDsh(task, traceDir),
      runPrism("G2_SINGLE_DEEPSEEK", task, envPath, traceDir),
      runPrism("G3_FULL_KIMI_GLM", task, envPath, traceDir),
    ]);
    for (const r of [dsh, g2, g3]) {
      console.log(
        `  [${r.group.padEnd(18)}] ${r.passed ? "PASS" : "FAIL"} | $${r.usd.toFixed(4)} | ${r.elapsedSec.toFixed(1)}s | kv=${(r.deepseekKvHitRate * 100).toFixed(1)}% | explore=${r.exploreTriggered} | critic=${r.criticTriggered}`
      );
      results.push(r);
    }
  }

  const groups: GroupId[] = ["DSH_OFFICIAL", "G2_SINGLE_DEEPSEEK", "G3_FULL_KIMI_GLM"];
  const rows = groups.map((g) => {
    const gr = results.filter((r) => r.group === g);
    const pass = gr.filter((r) => r.passed).length;
    const avgUsd = gr.reduce((s, r) => s + r.usd, 0) / gr.length;
    const avgSec = gr.reduce((s, r) => s + r.elapsedSec, 0) / gr.length;
    const avgKv = (gr.reduce((s, r) => s + r.deepseekKvHitRate, 0) / gr.length) * 100;
    const exp = gr.filter((r) => r.exploreTriggered).length;
    const crit = gr.filter((r) => r.criticTriggered).length;
    return `| ${g} | ${pass}/${gr.length} (${((pass / gr.length) * 100).toFixed(0)}%) | ${g === "DSH_OFFICIAL" ? "N/A" : `$${avgUsd.toFixed(4)}`} | ${avgSec.toFixed(1)}s | ${g === "DSH_OFFICIAL" ? "N/A" : `${avgKv.toFixed(1)}%`} | explore=${exp}, critic=${crit} |`;
  });

  const md = [
    "# Multi-File Repository Benchmark (32-File Commerce Backend: DSH vs G2 vs G3 Full 3-Model Pipeline)",
    "",
    `Generated: ${new Date().toISOString()}`,
    "Workspace: 32 source files across 8 modules (`auth`, `billing`, `cache`, `inventory`, `orders`, `events`, `audit`, `shipping`) — exceeds 25-file Explore gating threshold.",
    "",
    "| Group | Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Multi-Model Gates |",
    "| :--- | :---: | ---: | ---: | ---: | :---: |",
    ...rows,
    "",
    "## Per-Task Details",
    "",
    ...results.map(
      (r) =>
        `- **${r.id}** · \`${r.group}\`: ${r.passed ? "PASS" : "FAIL"} | ${r.elapsedSec.toFixed(1)}s | $${r.usd.toFixed(4)} | KV ${(r.deepseekKvHitRate * 100).toFixed(1)}% | explore=${r.exploreTriggered} | critic=${r.criticTriggered}`
    ),
  ];

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "multifile-32.md"), md.join("\n") + "\n", "utf8");
  fs.writeFileSync(path.join(outDir, "multifile-32.json"), JSON.stringify(results, null, 2), "utf8");
  console.log(`\nSaved multi-file report to ${path.join(outDir, "multifile-32.md")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
