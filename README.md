# prism-harness

Cross-Model Coding Agent Harness built for Chinese frontier models (**DeepSeek + Zhipu GLM + Kimi**).

## Architecture (D1–D8)

- **Main Lane (DeepSeek)**: Lane-sticky Coordinator + Coding loop with frozen static prefix, append-only tail, observation masking, and server-reported KV Cache accounting.
- **Isolated Sub-Agents**:
  - **Kimi (`explore`)**: L0 read-only repo mapping & multimodal exploration returning first-hand `file:line` pointers.
  - **Zhipu GLM (`critic`)**: Heterogeneous independent Diff reviewer gated to `Blocker` / `Bug` findings (`<= 2` rework rounds).
- **Thin Native Provider Adapters**: Canonical Message IR isolating `reasoning_content` per lane, deterministic sorted-key Tool Schemas, and Main-Lane priority rate limiting.
- **Deterministic Tool & Safety Substrate**: Exact + unique fuzzy Edit with external file hash checks, anti-TTY shell with PGID process-group cleanup, L0/L1/L2 side-effect policy, SQLite event log, and triple hard circuit breakers (USD cap, wall-clock timeout, doom-loop fingerprint).

## Quickstart

```bash
cp .env.example .env
# Fill in DEEPSEEK_API_KEY, ZHIPU_API_KEY, KIMI_API_KEY

npm run test
npm run smoke
npm run dev -- run "Add unit tests for ledger.ts" --critic
```
