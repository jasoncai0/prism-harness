#!/usr/bin/env bash
set -euo pipefail

# 32-task Public Harbor Benchmark: DSH vs Prism G2 vs Prism G3 (glm-4-plus)
# Usage: bash eval/harbor/run_dsh_g2_g3_32.sh [dataset] [limit] [concurrency] [env_backend]
# Example (local Docker):  bash eval/harbor/run_dsh_g2_g3_32.sh NovitaAI/tb21-code-debug 32 2 docker
# Example (Modal cloud):   bash eval/harbor/run_dsh_g2_g3_32.sh NovitaAI/tb21-code-debug 32 8 modal

DATASET="${1:-NovitaAI/tb21-code-debug}"
LIMIT="${2:-32}"
CONC="${3:-2}"
ENV_BACKEND="${4:-docker}"
JOBS_DIR="eval/harbor/jobs-tb21-32"
HARBOR=".venv-eval/bin/harbor"

npm run build
set -a
source .env
set +a
export PYTHONPATH="."

mkdir -p "$JOBS_DIR"

echo "=== [1/3] Running DSH (deepseek-harness + deepseek-chat) on $DATASET (n=$LIMIT, env=$ENV_BACKEND) ==="
"$HARBOR" run -d "$DATASET" -e "$ENV_BACKEND" -a deepseek-harness -m deepseek/deepseek-chat \
  -l "$LIMIT" -n "$CONC" --environment-build-timeout-multiplier 3.0 \
  -o "$JOBS_DIR" --job-name "DSH-tb21-${LIMIT}" || true

echo "=== [2/3] Running G2 (Prism Single-Model DeepSeek) on $DATASET (n=$LIMIT, env=$ENV_BACKEND) ==="
"$HARBOR" run -d "$DATASET" -e "$ENV_BACKEND" -a eval.harbor.prism_agent:PrismG2Agent \
  -l "$LIMIT" -n "$CONC" --environment-build-timeout-multiplier 3.0 \
  -o "$JOBS_DIR" --job-name "G2-prism-tb21-${LIMIT}" || true

echo "=== [3/3] Running G3 (Prism Cross-Model: DeepSeek + Kimi + ${ZHIPU_MODEL:-glm-4-plus}) on $DATASET (n=$LIMIT, env=$ENV_BACKEND) ==="
"$HARBOR" run -d "$DATASET" -e "$ENV_BACKEND" -a eval.harbor.prism_agent:PrismG3Agent \
  -l "$LIMIT" -n "$CONC" --environment-build-timeout-multiplier 3.0 \
  -o "$JOBS_DIR" --job-name "G3-prism-tb21-${LIMIT}" || true

.venv-eval/bin/python eval/harbor/summarize_pareto.py "$JOBS_DIR"
