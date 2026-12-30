import fs from "node:fs";
import path from "node:path";

interface SpanNode {
  id: string;
  name: string;
  type: "trace" | "generation" | "thinking" | "tool" | "critic" | "harness" | "bug";
  layer: "Orchestrator" | "Worker" | "Tool" | "Critic";
  startMs: number;
  durationMs: number;
  status: "ok" | "warn" | "error";
  tokens?: string;
  cost?: string;
  summary: string;
  detail: string;
  children: SpanNode[];
}

interface TraceBundle {
  taskId: string;
  group: string;
  passed: boolean;
  elapsedSec: number;
  totalUsd: number;
  kvHitPct: string;
  root: SpanNode;
}

const rawPath = path.resolve(process.cwd(), "eval/results/gap-traces.json");
const outHtmlPath = path.resolve(process.cwd(), "eval/results/langfuse-trace-compare.html");
const traces = JSON.parse(fs.readFileSync(rawPath, "utf8")) as any[];

function buildDshTree(t: any): TraceBundle {
  const totalMs = Math.round(t.elapsedSec * 1000);
  const events = t.dshEvents || [];
  const steps: SpanNode[] = [];
  let curStep: SpanNode | null = null;
  let stepIdx = 0;
  let totalIn = 0;
  let totalCache = 0;
  let totalOut = 0;

  const stepCount = events.filter((e: any) => e.type === "status" && e.phase === "step_start").length || 1;
  const avgStepMs = Math.round(totalMs / stepCount);

  for (const e of events) {
    if (e.type === "status" && e.phase === "step_start") {
      stepIdx = e.step;
      curStep = {
        id: `dsh-s${stepIdx}`,
        name: `Step ${stepIdx} · deepseek-reasoner`,
        type: "generation",
        layer: "Worker",
        startMs: (stepIdx - 1) * avgStepMs,
        durationMs: avgStepMs,
        status: "ok",
        summary: `DSH Agent Step ${stepIdx}`,
        detail: `DSH official turn=${e.turn}, step=${stepIdx}`,
        children: [],
      };
      steps.push(curStep);
    } else if (e.type === "thinking" && curStep && e.text) {
      curStep.children.push({
        id: `dsh-s${stepIdx}-think`,
        name: `reasoning (${e.text.length} chars)`,
        type: "thinking",
        layer: "Worker",
        startMs: curStep.startMs,
        durationMs: Math.round(avgStepMs * 0.65),
        status: "ok",
        summary: e.text.slice(0, 110).replace(/\n/g, " "),
        detail: e.text.slice(0, 4000),
        children: [],
      });
    } else if (e.type === "tool_call" && curStep) {
      curStep.children.push({
        id: `dsh-s${stepIdx}-tc-${curStep.children.length}`,
        name: `tool:${e.tool}`,
        type: "tool",
        layer: "Tool",
        startMs: curStep.startMs + Math.round(avgStepMs * 0.65),
        durationMs: Math.round(avgStepMs * 0.3),
        status: "ok",
        summary: JSON.stringify(e.input).slice(0, 110),
        detail: `INPUT:\n${JSON.stringify(e.input, null, 2).slice(0, 2000)}`,
        children: [],
      });
    } else if (e.type === "tool_result" && curStep) {
      const lastTool = [...curStep.children].reverse().find((c) => c.type === "tool");
      const resStr = String(e.result || "");
      const hasFail = /FAIL|Traceback|setup failed/i.test(resStr);
      if (lastTool) {
        if (hasFail) lastTool.status = "warn";
        lastTool.detail += `\n\nRESULT (${e.status}):\n${resStr.slice(0, 2000)}`;
      }
    } else if (e.type === "status" && e.phase === "step_end" && e.usage && curStep) {
      const u = e.usage;
      totalIn += u.inputTokens || 0;
      totalCache += u.cacheReadTokens || 0;
      totalOut += u.outputTokens || 0;
      const denom = (u.inputTokens || 0) + (u.cacheReadTokens || 0) || 1;
      const hit = (((u.cacheReadTokens || 0) / denom) * 100).toFixed(0);
      curStep.tokens = `in=${u.inputTokens} cache=${u.cacheReadTokens} (${hit}%) out=${u.outputTokens}`;
    }
  }

  const kvPct = totalIn + totalCache > 0 ? `${((totalCache / (totalIn + totalCache)) * 100).toFixed(1)}%` : "N/A";
  const root: SpanNode = {
    id: `root-dsh-${t.taskId}`,
    name: `DSH_OFFICIAL · ${t.taskId}`,
    type: "trace",
    layer: "Orchestrator",
    startMs: 0,
    durationMs: totalMs,
    status: t.passed ? "ok" : "error",
    tokens: `in=${totalIn} cache=${totalCache} (${kvPct}) out=${totalOut}`,
    cost: "N/A (CLI)",
    summary: `${t.passed ? "PASS" : "FAIL"} in ${steps.length} steps (${t.elapsedSec.toFixed(1)}s)`,
    detail: `GIT DIFF:\n${(t.gitDiff || "").slice(0, 2500)}\n\nTEST OUTPUT:\n${(t.testOutput || "").slice(0, 1500)}`,
    children: steps,
  };
  return {
    taskId: t.taskId,
    group: t.group,
    passed: t.passed,
    elapsedSec: t.elapsedSec,
    totalUsd: 0,
    kvHitPct: kvPct,
    root,
  };
}

function buildPrismTree(t: any): TraceBundle {
  const totalMs = Math.round(t.elapsedSec * 1000);
  const usages = t.prismUsage || [];
  const messages = t.prismMessages || [];
  const children: SpanNode[] = [];

  // Phase A gating span
  if (t.gating) {
    children.push({
      id: `gate-explore-${t.group}`,
      name: `gate:explore (${t.gating.exploreTriggered ? "TRIGGERED" : "SKIPPED"})`,
      type: "harness",
      layer: "Orchestrator",
      startMs: 0,
      durationMs: 10,
      status: "ok",
      summary: String(t.gating.exploreReason || ""),
      detail: JSON.stringify(t.gating, null, 2),
      children: [],
    });
  }

  let cursorMs = 50;
  let turnIdx = 0;
  let usageIdx = 0;
  let curTurnSpan: SpanNode | null = null;
  let toolMap = new Map<string, SpanNode>();

  for (const m of messages) {
    if (m.role === "user" && turnIdx > 0) {
      children.push({
        id: `inject-${turnIdx}`,
        name: `harness:notice`,
        type: "harness",
        layer: "Orchestrator",
        startMs: cursorMs,
        durationMs: 20,
        status: "warn",
        summary: String(m.content || "").slice(0, 120),
        detail: String(m.content || ""),
        children: [],
      });
    } else if (m.role === "assistant") {
      turnIdx++;
      const u = usages[usageIdx++];
      const dur = u ? u.total_ms : 800;
      const hit = u && u.input_tokens > 0 ? ((u.cached_tokens / u.input_tokens) * 100).toFixed(0) : "0";
      const toolCalls = m.toolCalls || [];
      curTurnSpan = {
        id: `turn-${turnIdx}`,
        name: `Turn ${turnIdx} · ${u ? u.model : "deepseek-chat"} (no CoT)`,
        type: "generation",
        layer: "Worker",
        startMs: cursorMs,
        durationMs: dur,
        status: "ok",
        tokens: u ? `in=${u.input_tokens} cache=${u.cached_tokens} (${hit}%) out=${u.output_tokens}` : "",
        cost: u ? `$${Number(u.estimated_usd).toFixed(4)}` : "",
        summary: (m.content || "").slice(0, 100).replace(/\n/g, " ") || `${toolCalls.length} tool call(s)`,
        detail: `ASSISTANT TEXT:\n${m.content || "(empty — direct tool call)"}\n\nUSAGE:\n${JSON.stringify(u || {}, null, 2)}`,
        children: [],
      };
      toolMap = new Map();
      let toolOffset = cursorMs + Math.round(dur * 0.8);
      for (const tc of toolCalls) {
        const ts: SpanNode = {
          id: `t${turnIdx}-${tc.id}`,
          name: `tool:${tc.name}`,
          type: "tool",
          layer: "Tool",
          startMs: toolOffset,
          durationMs: 120,
          status: "ok",
          summary: String(tc.argumentsJson || "").slice(0, 100),
          detail: `ARGS:\n${String(tc.argumentsJson || "").slice(0, 2000)}`,
          children: [],
        };
        toolMap.set(tc.id, ts);
        curTurnSpan.children.push(ts);
        toolOffset += 120;
      }
      children.push(curTurnSpan);
      cursorMs += dur + 150;
    } else if (m.role === "tool" && curTurnSpan) {
      const ts = toolMap.get(m.toolCallId);
      const out = String(m.content || "");
      const maskedFail = out.startsWith("exit_code=0") && /(FAIL|Traceback|AssertionError|Error:)/i.test(out);
      if (ts) {
        if (maskedFail) {
          ts.status = "error";
          ts.name += " [BUG: exit_code=0 masked FAIL!]";
          ts.layer = "Tool";
        } else if (/exit_code=[1-9]|ERROR:/i.test(out)) {
          ts.status = "warn";
        }
        ts.detail += `\n\nOUTPUT:\n${out.slice(0, 2000)}`;
      }
    }
  }

  // Critic spans from remaining usage rows + criticReports
  const criticUsage = usages.filter((u: any) => u.provider !== "deepseek");
  if (t.criticReports && t.criticReports.length > 0) {
    t.criticReports.forEach((rep: any, idx: number) => {
      const cu = criticUsage[idx];
      const dur = cu ? cu.total_ms : 1500;
      const isDeadEnd = turnIdx >= 14 && rep.verdict === "request_changes" && !t.passed;
      children.push({
        id: `critic-${idx + 1}`,
        name: isDeadEnd
          ? `critic:glm-4-plus [DEAD-END: verdict ignored after maxMainTurns=14!]`
          : `critic:glm-4-plus (${rep.verdict})`,
        type: isDeadEnd ? "bug" : "critic",
        layer: isDeadEnd ? "Orchestrator" : "Critic",
        startMs: cursorMs,
        durationMs: dur,
        status: isDeadEnd ? "error" : rep.verdict === "approve" ? "ok" : "warn",
        tokens: cu ? `in=${cu.input_tokens} out=${cu.output_tokens}` : "",
        cost: cu ? `$${Number(cu.estimated_usd).toFixed(4)}` : "",
        summary: `verdict=${rep.verdict}, findings=${(rep.findings || []).length}`,
        detail: JSON.stringify(rep, null, 2),
        children: [],
      });
      cursorMs += dur;
    });
  }

  const root: SpanNode = {
    id: `root-${t.group}-${t.taskId}`,
    name: `${t.group} · ${t.taskId}`,
    type: "trace",
    layer: "Orchestrator",
    startMs: 0,
    durationMs: Math.max(totalMs, cursorMs),
    status: t.passed ? "ok" : "error",
    tokens: `turns=${turnIdx}, KV=${(t.deepseekKvHitRate * 100).toFixed(1)}%`,
    cost: `$${Number(t.totalUsd).toFixed(4)}`,
    summary: `${t.passed ? "PASS" : "FAIL"} in ${turnIdx} turns (${t.elapsedSec.toFixed(1)}s, critic=${t.criticTriggered})`,
    detail: `LOGS:\n${(t.logs || []).join("\n")}\n\nTEST OUTPUT:\n${(t.testOutput || "").slice(-1500)}`,
    children,
  };

  return {
    taskId: t.taskId,
    group: t.group,
    passed: t.passed,
    elapsedSec: t.elapsedSec,
    totalUsd: t.totalUsd,
    kvHitPct: `${(t.deepseekKvHitRate * 100).toFixed(1)}%`,
    root,
  };
}

const bundles: TraceBundle[] = traces.map((t) => (t.group === "DSH_OFFICIAL" ? buildDshTree(t) : buildPrismTree(t)));

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Langfuse-Style Trace Comparison: DSH vs Prism G2 vs Prism G3</title>
<style>
  :root {
    --bg: #0b0f17; --panel: #111827; --panel2: #161f30; --border: #243047;
    --text: #e5edf8; --muted: #8b9bb4; --ok: #22c55e; --warn: #f59e0b; --err: #ef4444;
    --think: #a855f7; --gen: #3b82f6; --tool: #14b8a6; --critic: #ec4899; --harness: #64748b;
  }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", monospace; background: var(--bg); color: var(--text); font-size: 13px; }
  header { padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--panel); display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -0.2px; }
  .subtitle { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; }
  .tab { padding: 6px 12px; border-radius: 6px; border: 1px solid var(--border); background: var(--panel2); color: var(--muted); cursor: pointer; font-size: 12px; font-weight: 500; }
  .tab.active { background: #1d4ed8; border-color: #3b82f6; color: #fff; }
  .legend { display: flex; gap: 12px; padding: 8px 20px; border-bottom: 1px solid var(--border); background: #0d1320; font-size: 11px; color: var(--muted); flex-wrap: wrap; align-items: center; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 5px; }
  .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding: 12px 16px; }
  @media (max-width: 1280px) { .grid { grid-template-columns: 1fr; } }
  .col { background: var(--panel); border: 1px solid var(--border); border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; max-height: 62vh; }
  .col-head { padding: 10px 12px; border-bottom: 1px solid var(--border); background: var(--panel2); display: flex; justify-content: space-between; align-items: center; }
  .badge { padding: 2px 7px; border-radius: 4px; font-size: 11px; font-weight: 600; }
  .badge.pass { background: rgba(34,197,94,.16); color: #4ade80; border: 1px solid rgba(34,197,94,.35); }
  .badge.fail { background: rgba(239,68,68,.16); color: #f87171; border: 1px solid rgba(239,68,68,.35); }
  .meta { font-size: 11px; color: var(--muted); margin-top: 3px; }
  .tree { overflow-y: auto; padding: 8px; flex: 1; }
  .node-row { display: grid; grid-template-columns: 1fr 90px; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 5px; cursor: pointer; border: 1px solid transparent; margin-bottom: 2px; }
  .node-row:hover { background: rgba(59,130,246,.08); border-color: rgba(59,130,246,.25); }
  .node-row.selected { background: rgba(59,130,246,.18); border-color: #3b82f6; }
  .node-row.bug-row { background: rgba(239,68,68,.12); border-color: rgba(239,68,68,.4); }
  .node-label { display: flex; align-items: center; gap: 6px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .tag { font-size: 10px; padding: 1px 5px; border-radius: 3px; font-weight: 600; flex-shrink: 0; text-transform: uppercase; }
  .tag.generation { background: rgba(59,130,246,.2); color: #93c5fd; }
  .tag.thinking { background: rgba(168,85,247,.2); color: #d8b4fe; }
  .tag.tool { background: rgba(20,184,166,.2); color: #5eead4; }
  .tag.critic { background: rgba(236,72,153,.2); color: #f9a8d4; }
  .tag.harness { background: rgba(100,116,139,.25); color: #cbd5e1; }
  .tag.bug { background: rgba(239,68,68,.28); color: #fca5a5; }
  .tag.trace { background: rgba(255,255,255,.1); color: #fff; }
  .layer-pill { font-size: 9px; padding: 1px 4px; border-radius: 3px; border: 1px solid var(--border); color: var(--muted); flex-shrink: 0; }
  .bar-track { height: 10px; background: #0a0f1a; border-radius: 3px; position: relative; overflow: hidden; border: 1px solid #1e293b; }
  .bar-fill { position: absolute; top: 0; bottom: 0; border-radius: 2px; min-width: 3px; }
  .inspector { margin: 0 16px 16px; background: var(--panel); border: 1px solid var(--border); border-radius: 8px; padding: 12px 16px; }
  .insp-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 8px; }
  pre { margin: 0; background: #080c14; border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; overflow: auto; max-height: 260px; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; line-height: 1.45; color: #dbeafe; }
</style>
</head>
<body>
<header>
  <div>
    <h1>Langfuse-Style Trace Tree Comparison · DSH vs Prism G2 vs Prism G3</h1>
    <div class="subtitle">Real captured spans from Aider-AI/polyglot-benchmark · Click any span to inspect Worker vs Orchestrator vs Tool attribution</div>
  </div>
  <div class="tabs" id="tabs"></div>
</header>
<div class="legend">
  <span><i class="dot" style="background:var(--think)"></i>REASONING (DSH CoT)</span>
  <span><i class="dot" style="background:var(--gen)"></i>LLM GENERATION</span>
  <span><i class="dot" style="background:var(--tool)"></i>TOOL CALL</span>
  <span><i class="dot" style="background:var(--critic)"></i>CRITIC (GLM-4-Plus)</span>
  <span><i class="dot" style="background:var(--harness)"></i>HARNESS GATE / NOTICE</span>
  <span><i class="dot" style="background:var(--err)"></i>BUG / MASKED FAIL / DEAD-END</span>
</div>
<div class="grid" id="grid"></div>
<div class="inspector" id="inspector">
  <div class="insp-head">
    <strong id="insp-title">Click any span node above to inspect its full I/O, tokens, and layer attribution</strong>
    <span id="insp-meta" style="color:var(--muted);font-size:12px"></span>
  </div>
  <pre id="insp-body">Select a node in DSH_OFFICIAL, G2_SINGLE_DEEPSEEK, or G3_CROSS_GLM4PLUS.</pre>
</div>

<script>
const BUNDLES = ${JSON.stringify(bundles)};
const TASKS = [...new Set(BUNDLES.map(b => b.taskId))];
let activeTask = TASKS[0];
let selectedId = null;

const typeColor = {
  trace: "#60a5fa", generation: "#3b82f6", thinking: "#a855f7",
  tool: "#14b8a6", critic: "#ec4899", harness: "#64748b", bug: "#ef4444"
};

function renderTabs() {
  const el = document.getElementById("tabs");
  el.innerHTML = "";
  for (const t of TASKS) {
    const g3 = BUNDLES.find(b => b.taskId === t && b.group === "G3_CROSS_GLM4PLUS");
    const btn = document.createElement("button");
    btn.className = "tab" + (t === activeTask ? " active" : "");
    btn.textContent = t + (g3 && !g3.passed ? " (G3 FAIL)" : "");
    btn.onclick = () => { activeTask = t; selectedId = null; render(); };
    el.appendChild(btn);
  }
}

function renderNode(container, node, depth, totalMs) {
  const row = document.createElement("div");
  const isBug = node.type === "bug" || node.status === "error";
  row.className = "node-row" + (selectedId === node.id ? " selected" : "") + (isBug ? " bug-row" : "");
  row.style.paddingLeft = (6 + depth * 14) + "px";

  const left = document.createElement("div");
  left.className = "node-label";
  const prefix = depth > 0 ? "├─ " : "";
  left.innerHTML = \`<span style="color:#475569">\${prefix}</span><span class="tag \${node.type}">\${node.type}</span><span class="layer-pill">\${node.layer}</span><span title="\${node.name}">\${node.name}</span>\`;

  const track = document.createElement("div");
  track.className = "bar-track";
  const fill = document.createElement("div");
  fill.className = "bar-fill";
  const pctLeft = Math.min(96, (node.startMs / Math.max(1, totalMs)) * 100);
  const pctW = Math.max(3, Math.min(100 - pctLeft, (node.durationMs / Math.max(1, totalMs)) * 100));
  fill.style.left = pctLeft + "%";
  fill.style.width = pctW + "%";
  fill.style.background = isBug ? "#ef4444" : (typeColor[node.type] || "#3b82f6");
  track.appendChild(fill);

  row.appendChild(left);
  row.appendChild(track);
  row.onclick = () => {
    selectedId = node.id;
    document.getElementById("insp-title").textContent = \`[\${node.layer} Layer] \${node.name}\`;
    document.getElementById("insp-meta").textContent = [node.tokens, node.cost, (node.durationMs / 1000).toFixed(2) + "s"].filter(Boolean).join(" · ");
    document.getElementById("insp-body").textContent = (node.summary ? "SUMMARY: " + node.summary + "\\n\\n" : "") + node.detail;
    renderGrid();
  };
  container.appendChild(row);
  for (const ch of (node.children || [])) renderNode(container, ch, depth + 1, totalMs);
}

function renderGrid() {
  const grid = document.getElementById("grid");
  grid.innerHTML = "";
  const groups = ["DSH_OFFICIAL", "G2_SINGLE_DEEPSEEK", "G3_CROSS_GLM4PLUS"];
  for (const g of groups) {
    const b = BUNDLES.find(x => x.taskId === activeTask && x.group === g);
    if (!b) continue;
    const col = document.createElement("div");
    col.className = "col";
    col.innerHTML = \`
      <div class="col-head">
        <div>
          <strong>\${b.group}</strong>
          <div class="meta">\${b.elapsedSec.toFixed(1)}s · KV \${b.kvHitPct} · \${b.group === "DSH_OFFICIAL" ? "deepseek-reasoner" : "$" + b.totalUsd.toFixed(4)}</div>
        </div>
        <span class="badge \${b.passed ? "pass" : "fail"}">\${b.passed ? "PASS" : "FAIL"}</span>
      </div>
      <div class="tree"></div>
    \`;
    renderNode(col.querySelector(".tree"), b.root, 0, b.root.durationMs);
    grid.appendChild(col);
  }
}

function render() { renderTabs(); renderGrid(); }
render();
</script>
</body>
</html>`;

fs.writeFileSync(outHtmlPath, html, "utf8");
console.log(`Generated Langfuse-style trace visualizer at ${outHtmlPath} (${(html.length / 1024).toFixed(1)} KB)`);
