# Aider Polyglot Official Public Benchmark (32 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2026-12-30T13:12:56.686Z
Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)

## Summary

| Group | Total Resolve | Python (16) | Go (16) | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks) |
| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 32/32 (100.0%) | 16/16 | 16/16 | N/A | 11.7s | N/A | 0 (rb=0, esc=0) |
| G2_SINGLE_DEEPSEEK | 30/32 (93.8%) | 16/16 | 14/16 | $0.0052 | 7.7s | 78.3% | 0 (rb=0, esc=0) |
| G3_CROSS_GLM4PLUS | 32/32 (100.0%) | 16/16 | 16/16 | $0.0071 | 10.9s | 78.8% | 7 (rb=0, esc=4) |

## Per-Task Breakdown

| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + Rollback) |
| :--- | :---: | :---: | :---: |
| `go/alphametics` | PASS / 21.0s | FAIL / $0.0154 / 91% | PASS / $0.0208 / 87% / C=ON(R1) |
| `go/beer-song` | PASS / 13.6s | PASS / $0.0133 / 91% | PASS / $0.0057 / 83% / C=OFF |
| `go/book-store` | PASS / 6.6s | PASS / $0.0045 / 83% | PASS / $0.0078 / 88% / C=OFF |
| `go/bottle-song` | PASS / 7.1s | PASS / $0.0029 / 76% | PASS / $0.0028 / 72% / C=OFF |
| `go/bowling` | PASS / 15.1s | PASS / $0.0132 / 89% | PASS / $0.0262 / 94% / C=ON |
| `go/connect` | PASS / 12.9s | PASS / $0.0029 / 74% | PASS / $0.0039 / 75% / C=ON |
| `go/counter` | PASS / 39.6s | PASS / $0.0011 / 58% | PASS / $0.0011 / 57% / C=OFF |
| `go/crypto-square` | PASS / 10.2s | PASS / $0.0030 / 78% | PASS / $0.0037 / 80% / C=OFF |
| `go/dnd-character` | PASS / 11.0s | PASS / $0.0023 / 75% | PASS / $0.0048 / 84% / C=OFF |
| `go/dominoes` | PASS / 10.7s | PASS / $0.0052 / 84% | PASS / $0.0065 / 86% / C=OFF |
| `go/error-handling` | PASS / 9.3s | PASS / $0.0037 / 80% | PASS / $0.0030 / 72% / C=OFF |
| `go/food-chain` | PASS / 9.1s | PASS / $0.0041 / 79% | PASS / $0.0045 / 81% / C=OFF |
| `go/forth` | PASS / 18.9s | FAIL / $0.0132 / 90% | PASS / $0.0097 / 82% / C=ON |
| `go/hexadecimal` | PASS / 7.5s | PASS / $0.0041 / 83% | PASS / $0.0040 / 84% / C=OFF |
| `go/kindergarten-garden` | PASS / 7.6s | PASS / $0.0035 / 73% | PASS / $0.0036 / 73% / C=OFF |
| `go/ledger` | PASS / 20.0s | PASS / $0.0094 / 89% | PASS / $0.0123 / 88% / C=ON |
| `python/affine-cipher` | PASS / 6.6s | PASS / $0.0023 / 69% | PASS / $0.0029 / 74% / C=OFF |
| `python/beer-song` | PASS / 6.3s | PASS / $0.0059 / 79% | PASS / $0.0049 / 74% / C=OFF |
| `python/book-store` | PASS / 7.1s | PASS / $0.0039 / 79% | PASS / $0.0024 / 74% / C=OFF |
| `python/bottle-song` | PASS / 5.6s | PASS / $0.0024 / 72% | PASS / $0.0032 / 79% / C=OFF |
| `python/bowling` | PASS / 14.7s | PASS / $0.0049 / 78% | PASS / $0.0319 / 88% / C=ON(R1) |
| `python/connect` | PASS / 15.0s | PASS / $0.0025 / 73% | PASS / $0.0024 / 73% / C=OFF |
| `python/dominoes` | PASS / 9.4s | PASS / $0.0030 / 73% | PASS / $0.0029 / 73% / C=OFF |
| `python/dot-dsl` | PASS / 8.5s | PASS / $0.0026 / 74% | PASS / $0.0026 / 75% / C=OFF |
| `python/food-chain` | PASS / 7.1s | PASS / $0.0028 / 73% | PASS / $0.0081 / 88% / C=OFF |
| `python/forth` | PASS / 24.6s | PASS / $0.0102 / 87% | PASS / $0.0178 / 85% / C=ON(R1) |
| `python/go-counting` | PASS / 7.2s | PASS / $0.0030 / 76% | PASS / $0.0032 / 74% / C=OFF |
| `python/grade-school` | PASS / 5.1s | PASS / $0.0026 / 73% | PASS / $0.0025 / 72% / C=OFF |
| `python/grep` | PASS / 6.5s | PASS / $0.0034 / 71% | PASS / $0.0103 / 77% / C=OFF(R1) |
| `python/hangman` | PASS / 7.0s | PASS / $0.0071 / 88% | PASS / $0.0022 / 74% / C=OFF |
| `python/list-ops` | PASS / 5.8s | PASS / $0.0023 / 73% | PASS / $0.0022 / 73% / C=OFF |
| `python/paasio` | PASS / 18.1s | PASS / $0.0060 / 75% | PASS / $0.0078 / 83% / C=OFF |
