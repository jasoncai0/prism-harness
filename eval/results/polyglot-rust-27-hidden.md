# Aider Polyglot Hard Split (RUST · 27 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2026-12-30T15:35:13.218Z
Source: https://github.com/Aider-AI/polyglot-benchmark (rust zero-dep offline split; pristine tests restored prior to grading)

## Summary

| Group | Total Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |
| :--- | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | N/A | 32.5s | N/A | 0 (rb=0, esc=0) |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | $0.0151 | 23.4s | 90.3% | 0 (rb=0, esc=0) |
| G3_CROSS_GLM4PLUS | 15/27 (55.6%) | $0.0278 | 57.1s | 90.2% | 27 (rb=1, esc=16) |

## Per-Task Breakdown

| Task | DSH (Official) | G2 (Prism Single) | G3 (Prism + glm-4-plus + R1 Escalate) |
| :--- | :---: | :---: | :---: |
| `rust/accumulate` | PASS / 15.4s | PASS / $0.0041 / 83% | PASS / $0.0042 / 85% / C=ON |
| `rust/acronym` | FAIL / 9.3s | FAIL / $0.0049 / 86% | PASS / $0.0110 / 88% / C=ON(R1) |
| `rust/alphametics` | FAIL / 23.4s | FAIL / $0.0293 / 97% | FAIL / $0.0382 / 92% / C=ON(R1) |
| `rust/book-store` | FAIL / 12.6s | PASS / $0.0045 / 86% | FAIL / $0.0805 / 94% / C=ON(R1) |
| `rust/bowling` | PASS / 25.3s | PASS / $0.0373 / 96% | PASS / $0.0290 / 89% / C=ON(R1) |
| `rust/decimal` | PASS / 42.5s | FAIL / $0.0196 / 94% | PASS / $0.0219 / 94% / C=ON |
| `rust/dot-dsl` | PASS / 25.1s | FAIL / $0.0077 / 90% | FAIL / $0.0434 / 91% / C=ON(RB)(R1) |
| `rust/doubly-linked-list` | PASS / 69.0s | PASS / $0.0253 / 95% | FAIL / $0.0830 / 95% / C=ON(R1) |
| `rust/fizzy` | FAIL / 36.3s | FAIL / $0.0122 / 92% | FAIL / $0.0079 / 83% / C=ON |
| `rust/forth` | PASS / 46.9s | FAIL / $0.0187 / 95% | FAIL / $0.0473 / 94% / C=ON(R1) |
| `rust/grade-school` | FAIL / 11.1s | FAIL / $0.0068 / 87% | FAIL / $0.0151 / 86% / C=ON(R1) |
| `rust/luhn-from` | PASS / 23.3s | PASS / $0.0069 / 89% | FAIL / $0.0096 / 91% / C=ON |
| `rust/macros` | FAIL / 13.6s | FAIL / $0.0050 / 86% | FAIL / $0.0059 / 83% / C=ON |
| `rust/nucleotide-codons` | PASS / 87.8s | FAIL / $0.0339 / 96% | PASS / $0.0253 / 93% / C=ON(R1) |
| `rust/ocr-numbers` | PASS / 26.0s | PASS / $0.0193 / 94% | PASS / $0.0421 / 95% / C=ON(R1) |
| `rust/parallel-letter-frequency` | PASS / 14.8s | PASS / $0.0149 / 93% | PASS / $0.0066 / 86% / C=ON |
| `rust/pig-latin` | PASS / 29.1s | PASS / $0.0035 / 79% | PASS / $0.0136 / 88% / C=ON(R1) |
| `rust/poker` | FAIL / 19.1s | FAIL / $0.0123 / 93% | FAIL / $0.0186 / 85% / C=ON(R1) |
| `rust/react` | FAIL / 45.3s | FAIL / $0.0296 / 96% | PASS / $0.0481 / 93% / C=ON(R1) |
| `rust/robot-name` | PASS / 29.5s | PASS / $0.0089 / 91% | PASS / $0.0122 / 91% / C=ON |
| `rust/say` | PASS / 9.9s | PASS / $0.0030 / 77% | PASS / $0.0086 / 90% / C=ON |
| `rust/scale-generator` | PASS / 59.7s | FAIL / $0.0289 / 96% | FAIL / $0.0496 / 90% / C=ON(R1) |
| `rust/two-bucket` | PASS / 32.5s | PASS / $0.0128 / 93% | FAIL / $0.0214 / 95% / C=ON |
| `rust/variable-length-quantity` | PASS / 11.0s | PASS / $0.0143 / 92% | PASS / $0.0096 / 90% / C=ON |
| `rust/word-count` | PASS / 10.5s | PASS / $0.0019 / 76% | PASS / $0.0052 / 87% / C=ON |
| `rust/wordy` | PASS / 29.7s | FAIL / $0.0199 / 94% | PASS / $0.0416 / 92% / C=ON(R1) |
| `rust/xorcism` | PASS / 119.3s | PASS / $0.0214 / 94% | PASS / $0.0503 / 94% / C=ON(R1) |
