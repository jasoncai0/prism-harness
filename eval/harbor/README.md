# Phase 0 Evaluation Infrastructure (Local Ablation + Harbor / Inspect AI)

## 1. Zero-Docker Local Controlled Ablation (Ready Immediately)

Runs hidden-verifier coding tasks in isolated temp Git repos comparing **G2 (DeepSeek + Prism Harness)** vs **G3 (DeepSeek + Kimi Explore + GLM Critic + Prism Harness)** under identical USD budget caps:

```bash
npm run eval:ablation
```

Outputs:
- `eval/results/latest-ablation.md`
- `eval/results/latest-ablation.json`

## 2. Scaling to SWE-bench Live / Multi-SWE-bench / Terminal-Bench via Harbor + Inspect AI

Once Docker Desktop (or OrbStack) is running locally:

```bash
# Install Harbor & Inspect AI in a dedicated Python 3.13 venv
python3 -m venv .venv-eval
source .venv-eval/bin/activate
pip install harbor inspect-ai

# Example: run Prism CLI inside Harbor containerized benchmarks
# 1) Build Prism CLI: npm run build
# 2) Run Terminal-Bench or SWE-bench Verified with identical budget caps across G1-G4:
harbor run --dataset terminal-bench@latest --agent custom --agent-cmd "node /workspace/prism-harness/dist/index.js run --explore --critic"
```
