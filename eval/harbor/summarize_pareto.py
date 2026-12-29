"""Aggregate Harbor job outputs for G1-G4 into a Markdown table + SVG Pareto Frontier chart."""

from __future__ import annotations

import json
import sys
from pathlib import Path


def load_job_metrics(job_dir: Path) -> dict | None:
    result_file = job_dir / "result.json"
    if not result_file.exists():
        return None
    data = json.loads(result_file.read_text(encoding="utf-8"))
    trials = data.get("trials", [])
    if not trials:
        # Fallback: scan trial subdirectories
        trials = []
        for p in job_dir.glob("*/result.json"):
            trials.append(json.loads(p.read_text(encoding="utf-8")))
    if not trials:
        return None

    passed = 0
    total_usd = 0.0
    total_in = 0
    total_cached = 0
    for t in trials:
        vr = t.get("verifier_result") or {}
        rewards = vr.get("rewards") or {}
        reward = rewards.get("reward", 0)
        if reward and float(reward) >= 1.0:
            passed += 1
        agent_res = t.get("agent_result") or {}
        total_usd += float(agent_res.get("cost_usd") or 0.0)
        total_in += int(agent_res.get("n_input_tokens") or 0)
        total_cached += int(agent_res.get("n_cache_tokens") or 0)

    n = len(trials)
    return {
        "job": job_dir.name,
        "n": n,
        "passed": passed,
        "resolve_rate": (passed / n) * 100.0,
        "avg_usd": total_usd / n,
        "kv_hit_pct": (total_cached / total_in * 100.0) if total_in > 0 else 0.0,
    }


def render_pareto_svg(rows: list[dict], out_path: Path) -> None:
    w, h = 760, 400
    pad_l, pad_r, pad_t, pad_b = 70, 40, 50, 60
    plot_w = w - pad_l - pad_r
    plot_h = h - pad_t - pad_b
    max_usd = max([r["avg_usd"] for r in rows] + [0.1]) * 1.25

    colors = ["#64748b", "#2563eb", "#059669", "#d97706", "#9333ea"]
    points = []
    for idx, r in enumerate(rows):
        x = pad_l + (r["avg_usd"] / max_usd) * plot_w
        y = pad_t + plot_h - (r["resolve_rate"] / 100.0) * plot_h
        c = colors[idx % len(colors)]
        points.append(
            f'<circle cx="{x:.1f}" cy="{y:.1f}" r="7" fill="{c}" stroke="#fff" stroke-width="2"/>'
            f'<text x="{x + 10:.1f}" y="{y + 4:.1f}" font-family="sans-serif" font-size="12" font-weight="700" fill="{c}">'
            f'{r["job"]} ({r["resolve_rate"]:.1f}%, ${r["avg_usd"]:.3f})</text>'
        )

    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <rect x="4" y="4" width="{w-8}" height="{h-8}" rx="12" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5"/>
  <text x="28" y="34" font-family="sans-serif" font-size="16" font-weight="700" fill="#0f172a">G1–G4 Cost vs Resolve Rate Pareto Frontier</text>
  <line x1="{pad_l}" y1="{pad_t}" x2="{pad_l}" y2="{pad_t+plot_h}" stroke="#475569" stroke-width="1.5"/>
  <line x1="{pad_l}" y1="{pad_t+plot_h}" x2="{pad_l+plot_w}" y2="{pad_t+plot_h}" stroke="#475569" stroke-width="1.5"/>
  <text x="{pad_l + plot_w/2}" y="{h-16}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#334155">Average Cost per Task (USD)</text>
  <text x="22" y="{pad_t + plot_h/2}" text-anchor="middle" transform="rotate(-90 22 {pad_t + plot_h/2})" font-family="sans-serif" font-size="12" fill="#334155">Resolve Rate (%)</text>
  {"".join(points)}
</svg>
"""
    out_path.write_text(svg, encoding="utf-8")


def main() -> None:
    jobs_root = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("eval/harbor/jobs")
    rows = []
    if jobs_root.exists():
        for sub in sorted(jobs_root.iterdir()):
            if sub.is_dir():
                m = load_job_metrics(sub)
                if m:
                    rows.append(m)

    if not rows:
        print(f"No completed Harbor jobs found under {jobs_root}")
        return

    md = [
        "# Harbor G1–G4 Pareto Frontier Report",
        "",
        "| Job / Group | Tasks | Passed | Resolve Rate | Avg Cost (USD) | KV Cache Hit |",
        "| :--- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in rows:
        md.append(
            f"| {r['job']} | {r['n']} | {r['passed']} | {r['resolve_rate']:.1f}% | ${r['avg_usd']:.4f} | {r['kv_hit_pct']:.1f}% |"
        )

    out_dir = Path("eval/results")
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "harbor-pareto.md").write_text("\n".join(md) + "\n", encoding="utf-8")
    render_pareto_svg(rows, out_dir / "harbor-pareto.svg")
    print("\n".join(md))


if __name__ == "__main__":
    main()
