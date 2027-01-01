# Aider Polyglot Hard Split (RUST · 27 Tasks: DSH vs Prism G2 vs Prism G3)

Generated: 2027-01-01T13:33:01.989Z
Source: https://github.com/Aider-AI/polyglot-benchmark (rust zero-dep offline split; pristine tests restored prior to grading)

## Summary

| Group | Total Resolve | Avg Cost (USD) | Avg Time | Avg DeepSeek KV Hit | Critic (Rollbacks, Escalations) |
| :--- | :---: | ---: | ---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | N/A | 32.5s | N/A | 0 (rb=0, esc=0) |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | $0.0151 | 23.4s | 90.3% | 0 (rb=0, esc=0) |
| G2_SINGLE_REASONER | 19/27 (70.4%) | $0.0295 | 66.6s | 93.5% | 0 (rb=0, esc=0) |
| G3_CROSS_GLM4PLUS | 26/27 (96.3%) | $0.0433 | 126.6s | 88.7% | 27 (rb=1, esc=24) |
| G3_BON2 | 19/27 (70.4%) | $0.0607 | 91.7s | 0.0% | 27 (rb=0, esc=27) |
| G3_ADAPTIVE_BON2 | 17/27 (63.0%) | $0.0551 | 98.8s | 0.0% | 27 (rb=0, esc=18) |

## Per-Task Breakdown

| Task | DSH (Official) | G2_CHAT (Single) | G2_R1 (Single Reasoner) | G3 (Cross-Model) | G3_BON2 (V0.7 BoN-2) | G3_ADAPTIVE_BON2 (V0.7.1) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `rust/accumulate` | PASS / 15.4s | PASS / $0.0041 / 83% | PASS / $0.0034 / 89% | PASS / $0.0100 / 80% / C=ON(R1) | PASS / $0.0110 / 22.5s | FAIL / $0.0062 / 17.3s (1x) |
| `rust/acronym` | FAIL / 9.3s | FAIL / $0.0049 / 86% | FAIL / $0.0056 / 92% | PASS / $0.0141 / 84% / C=ON(R1) | PASS / $0.0113 / 18.0s | PASS / $0.0026 / 9.0s (1x) |
| `rust/alphametics` | FAIL / 23.4s | FAIL / $0.0293 / 97% | FAIL / $0.0636 / 97% | PASS / $0.1219 / 87% / C=ON(RB)(R1) | FAIL / $0.1236 / 230.3s | FAIL / $0.0966 / 162.2s (2x) |
| `rust/book-store` | FAIL / 12.6s | PASS / $0.0045 / 86% | PASS / $0.0146 / 94% | PASS / $0.1027 / 89% / C=ON(R1) | PASS / $0.0722 / 343.1s | PASS / $0.0383 / 124.7s (2x) |
| `rust/bowling` | PASS / 25.3s | PASS / $0.0373 / 96% | PASS / $0.0405 / 97% | PASS / $0.0463 / 93% / C=ON(R1) | PASS / $0.0638 / 179.9s | PASS / $0.0628 / 98.2s (2x) |
| `rust/decimal` | PASS / 42.5s | FAIL / $0.0196 / 94% | PASS / $0.0284 / 95% | PASS / $0.0367 / 93% / C=ON(R1) | FAIL / $0.0808 / 103.0s | PASS / $0.0692 / 124.1s (2x) |
| `rust/dot-dsl` | PASS / 25.1s | FAIL / $0.0077 / 90% | FAIL / $0.0210 / 95% | PASS / $0.0213 / 89% / C=ON(R1) | FAIL / $0.0268 / 35.6s | FAIL / $0.0424 / 123.5s (2x) |
| `rust/doubly-linked-list` | PASS / 69.0s | PASS / $0.0253 / 95% | PASS / $0.0872 / 98% | PASS / $0.0789 / 92% / C=ON(R1) | PASS / $0.1570 / 195.0s | PASS / $0.1947 / 282.2s (2x) |
| `rust/fizzy` | FAIL / 36.3s | FAIL / $0.0122 / 92% | FAIL / $0.1021 / 93% | PASS / $0.1009 / 89% / C=ON(R1) | FAIL / $0.0715 / 79.0s | FAIL / $0.0415 / 77.2s (2x) |
| `rust/forth` | PASS / 46.9s | FAIL / $0.0187 / 95% | FAIL / $0.0329 / 98% | FAIL / $0.1182 / 92% / C=ON(R1) | PASS / $0.1190 / 139.3s | PASS / $0.1107 / 230.0s (2x) |
| `rust/grade-school` | FAIL / 11.1s | FAIL / $0.0068 / 87% | PASS / $0.0110 / 93% | PASS / $0.0507 / 94% / C=ON(R1) | FAIL / $0.0294 / 49.0s | FAIL / $0.0038 / 8.7s (1x) |
| `rust/luhn-from` | PASS / 23.3s | PASS / $0.0069 / 89% | PASS / $0.0122 / 95% | PASS / $0.0185 / 90% / C=ON(R1) | PASS / $0.0439 / 50.6s | PASS / $0.0466 / 78.9s (2x) |
| `rust/macros` | FAIL / 13.6s | FAIL / $0.0050 / 86% | FAIL / $0.0093 / 92% | PASS / $0.0189 / 89% / C=ON(R1) | FAIL / $0.0148 / 22.2s | FAIL / $0.0062 / 15.4s (1x) |
| `rust/nucleotide-codons` | PASS / 87.8s | FAIL / $0.0339 / 96% | PASS / $0.0292 / 98% | PASS / $0.0297 / 88% / C=ON(R1) | PASS / $0.0705 / 88.9s | PASS / $0.1001 / 174.9s (2x) |
| `rust/ocr-numbers` | PASS / 26.0s | PASS / $0.0193 / 94% | PASS / $0.0199 / 96% | PASS / $0.0335 / 90% / C=ON(R1) | PASS / $0.0738 / 95.4s | PASS / $0.0522 / 100.2s (2x) |
| `rust/parallel-letter-frequency` | PASS / 14.8s | PASS / $0.0149 / 93% | PASS / $0.0064 / 90% | PASS / $0.0253 / 84% / C=ON(R1) | PASS / $0.0202 / 29.2s | PASS / $0.0337 / 66.0s (2x) |
| `rust/pig-latin` | PASS / 29.1s | PASS / $0.0035 / 79% | PASS / $0.0069 / 90% | PASS / $0.0156 / 81% / C=ON(R1) | PASS / $0.0154 / 27.1s | FAIL / $0.0138 / 23.0s (1x) |
| `rust/poker` | FAIL / 19.1s | FAIL / $0.0123 / 93% | PASS / $0.0256 / 92% | PASS / $0.0125 / 87% / C=ON(R1) | PASS / $0.0363 / 41.1s | PASS / $0.0385 / 66.6s (2x) |
| `rust/react` | FAIL / 45.3s | FAIL / $0.0296 / 96% | FAIL / $0.0417 / 98% | PASS / $0.0841 / 93% / C=ON(R1) | FAIL / $0.1156 / 86.4s | FAIL / $0.0569 / 101.0s (2x) |
| `rust/robot-name` | PASS / 29.5s | PASS / $0.0089 / 91% | PASS / $0.0129 / 96% | PASS / $0.0180 / 92% / C=ON | PASS / $0.0190 / 33.2s | FAIL / $0.0057 / 12.9s (1x) |
| `rust/say` | PASS / 9.9s | PASS / $0.0030 / 77% | PASS / $0.0060 / 91% | PASS / $0.0074 / 88% / C=ON | PASS / $0.0130 / 16.7s | PASS / $0.0054 / 10.2s (1x) |
| `rust/scale-generator` | PASS / 59.7s | FAIL / $0.0289 / 96% | FAIL / $0.0513 / 91% | PASS / $0.0427 / 88% / C=ON(R1) | FAIL / $0.1385 / 197.7s | FAIL / $0.1391 / 235.8s (2x) |
| `rust/two-bucket` | PASS / 32.5s | PASS / $0.0128 / 93% | PASS / $0.0297 / 96% | PASS / $0.0396 / 90% / C=ON(R1) | PASS / $0.1225 / 162.5s | PASS / $0.1873 / 301.9s (2x) |
| `rust/variable-length-quantity` | PASS / 11.0s | PASS / $0.0143 / 92% | PASS / $0.0056 / 87% | PASS / $0.0232 / 91% / C=ON(R1) | PASS / $0.0346 / 35.7s | PASS / $0.0049 / 8.8s (1x) |
| `rust/word-count` | PASS / 10.5s | PASS / $0.0019 / 76% | PASS / $0.0031 / 84% | PASS / $0.0021 / 85% / C=ON | PASS / $0.0111 / 18.7s | PASS / $0.0033 / 8.2s (1x) |
| `rust/wordy` | PASS / 29.7s | FAIL / $0.0199 / 94% | PASS / $0.0130 / 93% | PASS / $0.0214 / 85% / C=ON(R1) | PASS / $0.0427 / 58.9s | PASS / $0.0201 / 39.9s (2x) |
| `rust/xorcism` | PASS / 119.3s | PASS / $0.0214 / 94% | PASS / $0.1125 / 96% | PASS / $0.0757 / 90% / C=ON(R1) | PASS / $0.1003 / 117.1s | PASS / $0.1047 / 167.8s (2x) |
