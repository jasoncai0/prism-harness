# Multi-File Repository Benchmark (32-File Commerce Backend: DSH vs G2 vs G3 Full 3-Model Pipeline)

Generated: 2026-12-30T15:46:00.281Z
Workspace: 32 source files across 8 modules (`auth`, `billing`, `cache`, `inventory`, `orders`, `events`, `audit`, `shipping`) — exceeds 25-file Explore gating threshold.

| Group | Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Multi-Model Gates |
| :--- | :---: | ---: | ---: | ---: | :---: |
| DSH_OFFICIAL | 2/2 (100%) | N/A | 15.6s | N/A | explore=0, critic=0 |
| G2_SINGLE_DEEPSEEK | 2/2 (100%) | $0.0106 | 19.0s | 91.8% | explore=0, critic=0 |
| G3_FULL_KIMI_GLM | 2/2 (100%) | $0.0118 | 20.1s | 89.7% | explore=2, critic=2 |

## Per-Task Details

- **mf-01-tenant-cache-invalidation** · `DSH_OFFICIAL`: PASS | 17.1s | $0.0000 | KV 0.0% | explore=false | critic=false
- **mf-01-tenant-cache-invalidation** · `G2_SINGLE_DEEPSEEK`: PASS | 14.0s | $0.0073 | KV 89.8% | explore=false | critic=false
- **mf-01-tenant-cache-invalidation** · `G3_FULL_KIMI_GLM`: PASS | 22.5s | $0.0129 | KV 90.3% | explore=true | critic=true
- **mf-02-atomic-inventory-and-billing** · `DSH_OFFICIAL`: PASS | 14.2s | $0.0000 | KV 0.0% | explore=false | critic=false
- **mf-02-atomic-inventory-and-billing** · `G2_SINGLE_DEEPSEEK`: PASS | 24.1s | $0.0139 | KV 93.7% | explore=false | critic=false
- **mf-02-atomic-inventory-and-billing** · `G3_FULL_KIMI_GLM`: PASS | 17.7s | $0.0107 | KV 89.1% | explore=true | critic=true
