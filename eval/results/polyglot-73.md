# Aider Polyglot Official Public Benchmark (73 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2026-12-30T13:42:16.102Z
Source: https://github.com/Aider-AI/polyglot-benchmark (pristine official tests restored prior to grading; .meta/ stripped)

## Summary

| Group | Total Resolve | Python | Go | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |
| :--- | :---: | :---: | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 73/73 (100.0%) | 34/34 | 39/39 | N/A | 11.5s | N/A | 0 (rb=0, esc=0) |
| G2_SINGLE_DEEPSEEK | 71/73 (97.3%) | 33/34 | 38/39 | $0.0055 | 9.8s | 78.5% | 0 (rb=0, esc=0) |
| G3_CROSS_GLM4PLUS | 73/73 (100.0%) | 34/34 | 39/39 | $0.0063 | 12.0s | 82.2% | 23 (rb=0, esc=13) |

## Per-Task Breakdown

| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + Rollback) |
| :--- | :---: | :---: | :---: |
| `go/alphametics` | PASS / 22.0s | PASS / $0.0205 / 94% | PASS / $0.0092 / 90% / C=ON |
| `go/beer-song` | PASS / 11.6s | PASS / $0.0060 / 74% | PASS / $0.0086 / 90% / C=OFF |
| `go/book-store` | PASS / 14.8s | PASS / $0.0084 / 90% | PASS / $0.0069 / 91% / C=OFF |
| `go/bottle-song` | PASS / 7.9s | PASS / $0.0027 / 72% | PASS / $0.0026 / 81% / C=OFF |
| `go/bowling` | PASS / 15.1s | PASS / $0.0074 / 84% | PASS / $0.0141 / 78% / C=ON(R1) |
| `go/connect` | PASS / 16.1s | PASS / $0.0049 / 84% | PASS / $0.0178 / 89% / C=ON(R1) |
| `go/counter` | PASS / 32.1s | PASS / $0.0011 / 60% | PASS / $0.0014 / 80% / C=OFF |
| `go/crypto-square` | PASS / 8.4s | PASS / $0.0022 / 74% | PASS / $0.0021 / 82% / C=OFF |
| `go/dnd-character` | PASS / 7.1s | PASS / $0.0025 / 76% | PASS / $0.0028 / 79% / C=OFF |
| `go/dominoes` | PASS / 12.5s | PASS / $0.0041 / 81% | PASS / $0.0030 / 83% / C=OFF |
| `go/error-handling` | PASS / 7.3s | PASS / $0.0025 / 69% | PASS / $0.0025 / 79% / C=OFF |
| `go/food-chain` | PASS / 6.8s | PASS / $0.0048 / 81% | PASS / $0.0042 / 84% / C=OFF |
| `go/forth` | PASS / 18.3s | PASS / $0.0085 / 89% | PASS / $0.0139 / 79% / C=ON(R1) |
| `go/hexadecimal` | PASS / 10.6s | PASS / $0.0022 / 73% | PASS / $0.0019 / 82% / C=OFF |
| `go/kindergarten-garden` | PASS / 9.7s | PASS / $0.0039 / 73% | PASS / $0.0033 / 78% / C=OFF |
| `go/ledger` | PASS / 19.0s | PASS / $0.0127 / 88% | PASS / $0.0286 / 87% / C=ON(R1) |
| `go/markdown` | PASS / 20.4s | PASS / $0.0120 / 90% | PASS / $0.0063 / 87% / C=ON |
| `go/matrix` | PASS / 7.9s | PASS / $0.0035 / 72% | PASS / $0.0042 / 82% / C=OFF |
| `go/octal` | PASS / 5.7s | PASS / $0.0017 / 75% | PASS / $0.0015 / 83% / C=OFF |
| `go/paasio` | PASS / 24.0s | PASS / $0.0041 / 78% | PASS / $0.0034 / 76% / C=OFF |
| `go/palindrome-products` | PASS / 8.3s | PASS / $0.0023 / 66% | PASS / $0.0036 / 86% / C=OFF |
| `go/pig-latin` | PASS / 9.9s | PASS / $0.0028 / 78% | PASS / $0.0061 / 77% / C=OFF(R1) |
| `go/poker` | PASS / 16.5s | PASS / $0.0051 / 73% | PASS / $0.0079 / 86% / C=ON |
| `go/pov` | PASS / 9.4s | PASS / $0.0126 / 91% | PASS / $0.0058 / 78% / C=ON |
| `go/protein-translation` | PASS / 8.1s | PASS / $0.0027 / 73% | PASS / $0.0030 / 77% / C=OFF |
| `go/react` | PASS / 10.6s | PASS / $0.0064 / 83% | PASS / $0.0118 / 89% / C=ON |
| `go/robot-simulator` | PASS / 35.7s | FAIL / $0.0250 / 94% | PASS / $0.0294 / 86% / C=ON(R1) |
| `go/say` | PASS / 5.8s | PASS / $0.0026 / 74% | PASS / $0.0026 / 83% / C=OFF |
| `go/scale-generator` | PASS / 20.8s | PASS / $0.0055 / 84% | PASS / $0.0230 / 87% / C=ON(R1) |
| `go/simple-linked-list` | PASS / 8.0s | PASS / $0.0033 / 77% | PASS / $0.0028 / 78% / C=OFF |
| `go/sublist` | PASS / 5.8s | PASS / $0.0019 / 76% | PASS / $0.0027 / 82% / C=OFF |
| `go/transpose` | PASS / 19.6s | PASS / $0.0064 / 87% | PASS / $0.0020 / 80% / C=OFF |
| `go/tree-building` | PASS / 9.4s | PASS / $0.0085 / 89% | PASS / $0.0167 / 92% / C=ON |
| `go/trinary` | PASS / 7.3s | PASS / $0.0017 / 73% | PASS / $0.0020 / 85% / C=OFF |
| `go/two-bucket` | PASS / 21.2s | PASS / $0.0041 / 78% | PASS / $0.0064 / 86% / C=ON |
| `go/variable-length-quantity` | PASS / 14.9s | PASS / $0.0038 / 78% | PASS / $0.0029 / 80% / C=OFF |
| `go/word-search` | PASS / 8.0s | PASS / $0.0038 / 70% | PASS / $0.0037 / 75% / C=OFF |
| `go/wordy` | PASS / 6.4s | PASS / $0.0034 / 78% | PASS / $0.0083 / 79% / C=ON(R1) |
| `go/zebra-puzzle` | PASS / 25.4s | PASS / $0.0079 / 86% | PASS / $0.0074 / 92% / C=ON |
| `python/affine-cipher` | PASS / 7.7s | PASS / $0.0026 / 75% | PASS / $0.0025 / 81% / C=OFF |
| `python/beer-song` | PASS / 7.3s | PASS / $0.0049 / 83% | PASS / $0.0046 / 77% / C=OFF |
| `python/book-store` | PASS / 8.3s | PASS / $0.0031 / 73% | PASS / $0.0027 / 84% / C=OFF |
| `python/bottle-song` | PASS / 6.8s | PASS / $0.0022 / 73% | PASS / $0.0020 / 80% / C=OFF |
| `python/bowling` | PASS / 13.4s | PASS / $0.0041 / 71% | PASS / $0.0106 / 74% / C=OFF(R1) |
| `python/connect` | PASS / 8.3s | PASS / $0.0061 / 87% | PASS / $0.0021 / 82% / C=OFF |
| `python/dominoes` | PASS / 10.1s | PASS / $0.0025 / 73% | PASS / $0.0024 / 80% / C=OFF |
| `python/dot-dsl` | PASS / 7.6s | PASS / $0.0024 / 71% | PASS / $0.0031 / 82% / C=OFF |
| `python/food-chain` | PASS / 5.9s | PASS / $0.0046 / 79% | PASS / $0.0041 / 84% / C=OFF |
| `python/forth` | PASS / 11.9s | PASS / $0.0081 / 84% | PASS / $0.0068 / 83% / C=ON |
| `python/go-counting` | PASS / 6.2s | PASS / $0.0030 / 75% | PASS / $0.0028 / 82% / C=OFF |
| `python/grade-school` | PASS / 4.6s | PASS / $0.0026 / 72% | PASS / $0.0025 / 81% / C=OFF |
| `python/grep` | PASS / 6.0s | PASS / $0.0034 / 71% | PASS / $0.0031 / 76% / C=OFF |
| `python/hangman` | PASS / 7.0s | PASS / $0.0023 / 73% | PASS / $0.0022 / 81% / C=OFF |
| `python/list-ops` | PASS / 9.6s | PASS / $0.0024 / 73% | PASS / $0.0026 / 77% / C=OFF |
| `python/paasio` | PASS / 14.5s | PASS / $0.0062 / 76% | PASS / $0.0136 / 73% / C=OFF(R1) |
| `python/phone-number` | PASS / 5.1s | PASS / $0.0027 / 74% | PASS / $0.0026 / 80% / C=OFF |
| `python/pig-latin` | PASS / 7.9s | PASS / $0.0036 / 81% | PASS / $0.0042 / 86% / C=OFF |
| `python/poker` | PASS / 8.4s | PASS / $0.0038 / 72% | PASS / $0.0034 / 77% / C=OFF |
| `python/pov` | PASS / 8.0s | PASS / $0.0138 / 92% | PASS / $0.0108 / 79% / C=OFF(R1) |
| `python/proverb` | PASS / 5.1s | PASS / $0.0020 / 73% | PASS / $0.0020 / 82% / C=OFF |
| `python/react` | PASS / 8.1s | PASS / $0.0049 / 81% | PASS / $0.0081 / 88% / C=ON |
| `python/rest-api` | PASS / 8.4s | PASS / $0.0037 / 74% | PASS / $0.0118 / 75% / C=ON(R1) |
| `python/robot-name` | PASS / 9.3s | PASS / $0.0025 / 80% | PASS / $0.0015 / 85% / C=OFF |
| `python/scale-generator` | PASS / 21.5s | PASS / $0.0028 / 74% | PASS / $0.0043 / 87% / C=OFF |
| `python/sgf-parsing` | PASS / 20.5s | PASS / $0.0078 / 84% | PASS / $0.0055 / 80% / C=ON |
| `python/simple-linked-list` | PASS / 6.3s | PASS / $0.0042 / 61% | PASS / $0.0042 / 86% / C=OFF |
| `python/transpose` | PASS / 15.6s | FAIL / $0.0121 / 92% | PASS / $0.0099 / 85% / C=OFF(R1) |
| `python/tree-building` | PASS / 7.8s | PASS / $0.0034 / 73% | PASS / $0.0112 / 76% / C=OFF |
| `python/two-bucket` | PASS / 6.9s | PASS / $0.0031 / 75% | PASS / $0.0040 / 83% / C=ON |
| `python/variable-length-quantity` | PASS / 4.5s | PASS / $0.0043 / 81% | PASS / $0.0042 / 83% / C=OFF |
| `python/wordy` | PASS / 11.0s | PASS / $0.0051 / 81% | PASS / $0.0041 / 81% / C=ON |
| `python/zebra-puzzle` | PASS / 15.4s | PASS / $0.0074 / 89% | PASS / $0.0039 / 87% / C=ON |
| `python/zipper` | PASS / 5.3s | PASS / $0.0250 / 95% | PASS / $0.0068 / 85% / C=ON |
