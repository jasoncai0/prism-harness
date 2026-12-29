#!/usr/bin/env bash
set -euo pipefail

# Controlled G1-G4 Harbor Benchmark Runner
# Usage: bash eval/harbor/run_g1_g4.sh [dataset] [n_tasks]
# Example: bash eval/harbor/run_g1_g4.sh swe-bench-verified 10

DATASET="${1:-NovitaAI/tb21-code-debug}"
LIMIT="${2:-5}"
JOBS_DIR="eval/harbor/jobs"
HARBOR=".venv-eval/bin/harbor"

npm run build
set -a
source .env
set +a

export PYTHONPATH="."

echo "=== Running G1: Baseline (mini-swe-agent + DeepSeek) ==="
"$HARBOR" run -d "$DATASET" -a mini-swe-agent -m deepseek/deepseek-chat -l "$LIMIT" -n 2 -o "$JOBS_DIR" --job-name "G1-mini-swe-deepseek" || true

echo "=== Running DSH: DeepSeek Harness (official single-model reference) ==="
"$HARBOR" run -d "$DATASET" -a deepseek-harness -m deepseek/deepseek-chat -l "$LIMIT" -n 2 -o "$JOBS_DIR" --job-name "DSH-deepseek-harness" || true

echo "=== Running G2: Prism Single-Model (DeepSeek + Prism Harness) ==="
"$HARBOR" run -d "$DATASET" -a eval.harbor.prism_agent:PrismG2Agent -l "$LIMIT" -n 2 -o "$JOBS_DIR" --job-name "G2-prism-single" || true

echo "=== Running G3: Prism Cross-Model (DeepSeek + Gated Kimi + Gated GLM) ==="
"$HARBOR" run -d "$DATASET" -a eval.harbor.prism_agent:PrismG3Agent -l "$LIMIT" -n 2 -o "$JOBS_DIR" --job-name "G3-prism-cross" || true

if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
  echo "=== Running G4: Commercial Anchor (Claude Code) ==="
  "$HARBOR" run -d "$DATASET" -a claude-code -l "$LIMIT" -n 2 -o "$JOBS_DIR" --job-name "G4-claude-code" || true
else
  echo "=== Skipping G4 (Claude Code): ANTHROPIC_API_KEY not set in .env ==="
fi

.venv-eval/bin/python eval/harbor/summarize_pareto.py "$JOBS_DIR"
