# Aider Polyglot Official Public Benchmark (32 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2026-12-30T05:23:43.693Z
Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)

## Summary

| Group | Total Resolve | Python (16) | Go (16) | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks) |
| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 32/32 (100.0%) | 16/16 | 16/16 | N/A | 13.8s | N/A | 0 (rb=0) |
| G2_SINGLE_DEEPSEEK | 28/32 (87.5%) | 14/16 | 14/16 | $0.0055 | 10.5s | 90.7% | 0 (rb=0) |
| G3_CROSS_GLM4PLUS | 30/32 (93.8%) | 15/16 | 15/16 | $0.0059 | 10.8s | 90.5% | 8 (rb=0) |

## Per-Task Breakdown

| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + Rollback) |
| :--- | :---: | :---: | :---: |
| `go/alphametics` | PASS / 43.3s | FAIL / $0.0143 / 93% | PASS / $0.0068 / 96% / C=ON |
| `go/beer-song` | PASS / 21.2s | PASS / $0.0050 / 92% | PASS / $0.0121 / 95% / C=OFF |
| `go/book-store` | PASS / 8.8s | PASS / $0.0036 / 93% | PASS / $0.0036 / 88% / C=OFF |
| `go/bottle-song` | PASS / 6.8s | PASS / $0.0025 / 80% | PASS / $0.0024 / 93% / C=OFF |
| `go/bowling` | PASS / 13.0s | PASS / $0.0123 / 92% | PASS / $0.0210 / 93% / C=ON |
| `go/connect` | PASS / 15.2s | PASS / $0.0040 / 93% | PASS / $0.0078 / 92% / C=ON |
| `go/counter` | PASS / 76.3s | PASS / $0.0096 / 92% | PASS / $0.0009 / 78% / C=OFF |
| `go/crypto-square` | PASS / 6.7s | PASS / $0.0040 / 85% | PASS / $0.0017 / 92% / C=OFF |
| `go/dnd-character` | PASS / 9.8s | PASS / $0.0018 / 93% | PASS / $0.0032 / 86% / C=OFF |
| `go/dominoes` | PASS / 9.8s | PASS / $0.0026 / 94% | FAIL / $0.0164 / 96% / C=ON |
| `go/error-handling` | PASS / 12.6s | PASS / $0.0058 / 89% | PASS / $0.0034 / 85% / C=OFF |
| `go/food-chain` | PASS / 7.8s | PASS / $0.0033 / 93% | PASS / $0.0060 / 91% / C=OFF |
| `go/forth` | PASS / 21.5s | PASS / $0.0167 / 94% | PASS / $0.0129 / 92% / C=ON |
| `go/hexadecimal` | PASS / 9.7s | PASS / $0.0018 / 90% | PASS / $0.0031 / 90% / C=OFF |
| `go/kindergarten-garden` | PASS / 8.6s | PASS / $0.0027 / 94% | PASS / $0.0026 / 95% / C=OFF |
| `go/ledger` | PASS / 27.3s | FAIL / $0.0158 / 93% | PASS / $0.0163 / 96% / C=ON |
| `python/affine-cipher` | PASS / 7.5s | PASS / $0.0020 / 94% | PASS / $0.0021 / 92% / C=OFF |
| `python/beer-song` | PASS / 7.0s | PASS / $0.0052 / 87% | PASS / $0.0049 / 86% / C=OFF |
| `python/book-store` | PASS / 7.3s | PASS / $0.0021 / 83% | PASS / $0.0021 / 89% / C=OFF |
| `python/bottle-song` | PASS / 8.6s | PASS / $0.0019 / 82% | PASS / $0.0020 / 83% / C=OFF |
| `python/bowling` | PASS / 15.5s | FAIL / $0.0199 / 93% | FAIL / $0.0165 / 93% / C=ON |
| `python/connect` | PASS / 7.0s | PASS / $0.0023 / 83% | PASS / $0.0021 / 92% / C=OFF |
| `python/dominoes` | PASS / 9.5s | PASS / $0.0036 / 94% | PASS / $0.0020 / 93% / C=OFF |
| `python/dot-dsl` | PASS / 6.3s | PASS / $0.0035 / 85% | PASS / $0.0026 / 92% / C=OFF |
| `python/food-chain` | PASS / 7.3s | PASS / $0.0022 / 93% | PASS / $0.0040 / 88% / C=OFF |
| `python/forth` | PASS / 14.4s | FAIL / $0.0109 / 95% | PASS / $0.0047 / 96% / C=ON |
| `python/go-counting` | PASS / 8.2s | PASS / $0.0029 / 94% | PASS / $0.0035 / 93% / C=OFF |
| `python/grade-school` | PASS / 6.0s | PASS / $0.0024 / 82% | PASS / $0.0022 / 79% / C=OFF |
| `python/grep` | PASS / 4.8s | PASS / $0.0023 / 96% | PASS / $0.0023 / 95% / C=OFF |
| `python/hangman` | PASS / 6.6s | PASS / $0.0018 / 92% | PASS / $0.0021 / 91% / C=OFF |
| `python/list-ops` | PASS / 6.2s | PASS / $0.0020 / 90% | PASS / $0.0019 / 84% / C=OFF |
| `python/paasio` | PASS / 21.3s | PASS / $0.0046 / 97% | PASS / $0.0141 / 92% / C=OFF |
