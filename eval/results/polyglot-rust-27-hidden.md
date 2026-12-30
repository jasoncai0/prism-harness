# Aider Polyglot Hard Split (RUST · 27 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2026-12-30T15:16:44.715Z
Source: https://github.com/Aider-AI/polyglot-benchmark (rust zero-dep offline split; pristine tests restored prior to grading)

## Summary

| Group | Total Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |
| :--- | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | N/A | 32.5s | N/A | 0 (rb=0, esc=0) |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | $0.0151 | 23.4s | 90.3% | 0 (rb=0, esc=0) |
| G3_CROSS_GLM4PLUS | 18/27 (66.7%) | $0.0336 | 69.7s | 89.6% | 27 (rb=0, esc=18) |

## Per-Task Breakdown

| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + R1 Escalate) |
| :--- | :---: | :---: | :---: |
| `rust/accumulate` | PASS / 15.4s | PASS / $0.0041 / 83% | PASS / $0.0049 / 82% / C=ON |
| `rust/acronym` | FAIL / 9.3s | FAIL / $0.0049 / 86% | PASS / $0.0140 / 87% / C=ON(R1) |
| `rust/alphametics` | FAIL / 23.4s | FAIL / $0.0293 / 97% | PASS / $0.0721 / 98% / C=ON(R1) |
| `rust/book-store` | FAIL / 12.6s | PASS / $0.0045 / 86% | PASS / $0.0183 / 84% / C=ON(R1) |
| `rust/bowling` | PASS / 25.3s | PASS / $0.0373 / 96% | PASS / $0.0377 / 96% / C=ON(R1) |
| `rust/decimal` | PASS / 42.5s | FAIL / $0.0196 / 94% | FAIL / $0.0276 / 93% / C=ON |
| `rust/dot-dsl` | PASS / 25.1s | FAIL / $0.0077 / 90% | FAIL / $0.0227 / 94% / C=ON |
| `rust/doubly-linked-list` | PASS / 69.0s | PASS / $0.0253 / 95% | PASS / $0.0765 / 98% / C=ON(R1) |
| `rust/fizzy` | FAIL / 36.3s | FAIL / $0.0122 / 92% | FAIL / $0.0392 / 97% / C=ON(R1) |
| `rust/forth` | PASS / 46.9s | FAIL / $0.0187 / 95% | FAIL / $0.0705 / 97% / C=ON(R1) |
| `rust/grade-school` | FAIL / 11.1s | FAIL / $0.0068 / 87% | FAIL / $0.0101 / 81% / C=ON(R1) |
| `rust/luhn-from` | PASS / 23.3s | PASS / $0.0069 / 89% | PASS / $0.0042 / 75% / C=ON |
| `rust/macros` | FAIL / 13.6s | FAIL / $0.0050 / 86% | FAIL / $0.0090 / 87% / C=ON(R1) |
| `rust/nucleotide-codons` | PASS / 87.8s | FAIL / $0.0339 / 96% | PASS / $0.0334 / 95% / C=ON(R1) |
| `rust/ocr-numbers` | PASS / 26.0s | PASS / $0.0193 / 94% | PASS / $0.0408 / 93% / C=ON(R1) |
| `rust/parallel-letter-frequency` | PASS / 14.8s | PASS / $0.0149 / 93% | PASS / $0.0079 / 82% / C=ON |
| `rust/pig-latin` | PASS / 29.1s | PASS / $0.0035 / 79% | PASS / $0.0141 / 85% / C=ON(R1) |
| `rust/poker` | FAIL / 19.1s | FAIL / $0.0123 / 93% | FAIL / $0.0298 / 96% / C=ON(R1) |
| `rust/react` | FAIL / 45.3s | FAIL / $0.0296 / 96% | PASS / $0.0903 / 98% / C=ON(R1) |
| `rust/robot-name` | PASS / 29.5s | PASS / $0.0089 / 91% | FAIL / $0.0216 / 95% / C=ON |
| `rust/say` | PASS / 9.9s | PASS / $0.0030 / 77% | PASS / $0.0127 / 80% / C=ON(R1) |
| `rust/scale-generator` | PASS / 59.7s | FAIL / $0.0289 / 96% | FAIL / $0.0753 / 85% / C=ON(R1) |
| `rust/two-bucket` | PASS / 32.5s | PASS / $0.0128 / 93% | PASS / $0.0609 / 94% / C=ON(R1) |
| `rust/variable-length-quantity` | PASS / 11.0s | PASS / $0.0143 / 92% | PASS / $0.0061 / 81% / C=ON |
| `rust/word-count` | PASS / 10.5s | PASS / $0.0019 / 76% | PASS / $0.0049 / 76% / C=ON |
| `rust/wordy` | PASS / 29.7s | FAIL / $0.0199 / 94% | PASS / $0.0115 / 90% / C=ON |
| `rust/xorcism` | PASS / 119.3s | PASS / $0.0214 / 94% | PASS / $0.0914 / 98% / C=ON(R1) |
