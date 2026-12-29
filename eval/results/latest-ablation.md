# Prism Phase 0 Ablation Report (G2 vs G3 Gated)

Generated: 2026-12-29T14:03:29.062Z

| Group | Task | Pass | Cost (USD) | Time (s) | DeepSeek KV Hit | Diff Lines | Explore Gate | Critic Gate |
| :--- | :--- | :---: | ---: | ---: | ---: | ---: | :---: | :---: |
| G2_SINGLE_PRISM | T1-ttl-lru-cache | PASS | $0.0066 | 16.8 | 92.6% | 29 | OFF | OFF |
| G3_CROSS_MODEL | T1-ttl-lru-cache | PASS | $0.0056 | 14.8 | 90.9% | 32 | OFF | OFF |
| G2_SINGLE_PRISM | T2-semver-range | PASS | $0.0023 | 6.5 | 90.8% | 66 | OFF | OFF |
| G3_CROSS_MODEL | T2-semver-range | PASS | $0.0116 | 32.8 | 92.8% | 127 | OFF | ON |
| G2_SINGLE_PRISM | T3-multi-file-queue | PASS | $0.0053 | 12.9 | 84.8% | 31 | OFF | OFF |
| G3_CROSS_MODEL | T3-multi-file-queue | PASS | $0.0078 | 16.9 | 92.1% | 41 | OFF | OFF |
