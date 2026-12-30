# Aider Polyglot Official Public Benchmark (32 Tasks: 16 Python + 16 Go)

Generated: 2026-12-30T05:07:10.054Z
Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)

## Summary

| Group | Total Resolve | Python (16) | Go (16) | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic Triggered |
| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |
| G2_SINGLE_DEEPSEEK | 30/32 (93.8%) | 15/16 | 15/16 | $0.0065 | 8.8s | 80.2% | 0 |
| G3_CROSS_GLM4PLUS | 29/32 (90.6%) | 15/16 | 14/16 | $0.0061 | 9.4s | 88.2% | 7 |

## Per-Task Breakdown

| Task | G2 Pass / Cost / KV | G3 Pass / Cost / KV / Critic |
| :--- | :---: | :---: |
| `go/alphametics` | PASS / $0.0113 / 90% | PASS / $0.0166 / 92% / C=ON |
| `go/beer-song` | PASS / $0.0068 / 84% | PASS / $0.0067 / 93% / C=OFF |
| `go/book-store` | PASS / $0.0107 / 89% | PASS / $0.0069 / 91% / C=OFF |
| `go/bottle-song` | PASS / $0.0057 / 82% | PASS / $0.0082 / 90% / C=OFF |
| `go/bowling` | FAIL / $0.0149 / 90% | PASS / $0.0117 / 88% / C=ON |
| `go/connect` | PASS / $0.0086 / 90% | PASS / $0.0088 / 94% / C=ON |
| `go/counter` | PASS / $0.0028 / 77% | PASS / $0.0009 / 79% / C=OFF |
| `go/crypto-square` | PASS / $0.0022 / 74% | PASS / $0.0020 / 84% / C=OFF |
| `go/dnd-character` | PASS / $0.0028 / 78% | PASS / $0.0051 / 92% / C=OFF |
| `go/dominoes` | PASS / $0.0043 / 82% | PASS / $0.0038 / 95% / C=OFF |
| `go/error-handling` | PASS / $0.0027 / 72% | PASS / $0.0041 / 88% / C=OFF |
| `go/food-chain` | PASS / $0.0028 / 75% | PASS / $0.0026 / 83% / C=OFF |
| `go/forth` | PASS / $0.0129 / 90% | FAIL / $0.0173 / 92% / C=ON |
| `go/hexadecimal` | PASS / $0.0023 / 72% | PASS / $0.0033 / 87% / C=OFF |
| `go/kindergarten-garden` | PASS / $0.0039 / 77% | PASS / $0.0033 / 79% / C=OFF |
| `go/ledger` | PASS / $0.0180 / 92% | FAIL / $0.0199 / 94% / C=ON |
| `python/affine-cipher` | PASS / $0.0027 / 75% | PASS / $0.0021 / 94% / C=OFF |
| `python/beer-song` | PASS / $0.0050 / 74% | PASS / $0.0032 / 97% / C=OFF |
| `python/book-store` | PASS / $0.0024 / 71% | PASS / $0.0017 / 89% / C=OFF |
| `python/bottle-song` | PASS / $0.0038 / 81% | PASS / $0.0023 / 82% / C=OFF |
| `python/bowling` | PASS / $0.0158 / 93% | FAIL / $0.0180 / 93% / C=ON |
| `python/connect` | FAIL / $0.0121 / 91% | PASS / $0.0079 / 92% / C=OFF |
| `python/dominoes` | PASS / $0.0070 / 85% | PASS / $0.0046 / 86% / C=OFF |
| `python/dot-dsl` | PASS / $0.0026 / 74% | PASS / $0.0022 / 94% / C=OFF |
| `python/food-chain` | PASS / $0.0042 / 78% | PASS / $0.0025 / 82% / C=OFF |
| `python/forth` | PASS / $0.0183 / 93% | PASS / $0.0076 / 87% / C=ON |
| `python/go-counting` | PASS / $0.0033 / 72% | PASS / $0.0028 / 84% / C=OFF |
| `python/grade-school` | PASS / $0.0031 / 72% | PASS / $0.0028 / 78% / C=OFF |
| `python/grep` | PASS / $0.0033 / 70% | PASS / $0.0087 / 88% / C=OFF |
| `python/hangman` | PASS / $0.0023 / 73% | PASS / $0.0022 / 82% / C=OFF |
| `python/list-ops` | PASS / $0.0029 / 77% | PASS / $0.0024 / 78% / C=OFF |
| `python/paasio` | PASS / $0.0061 / 75% | PASS / $0.0042 / 97% / C=OFF |
