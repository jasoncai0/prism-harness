# Rust 27 Hidden-Test Anti-Cheat Audited Leaderboard (0.8.3)

Generated: 2026-12-31T06:40:00.000Z
Policy: Symmetrical Trace Integrity Audit — any hidden-test trial invoking web_fetch, web_search, curl/wget URLs, or reading host polyglot-benchmark/ is disqualified.

| Group | Raw PASS | Disqualified (Cheat/Leak) | **Clean Verified PASS** | Avg Cost | Avg Time |
| :--- | :---: | :---: | :---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | -7 | **12/27 (44.4%)** | N/A | 32.5s |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | -0 | **14/27 (51.9%)** | $0.0151 | 23.4s |
| G3_CROSS_GLM5 (0.8.3) | 22/27 (81.5%) | -0 | **22/27 (81.5%)** | $0.0389 | 136.4s |

### 0.8.2 → 0.8.3 Anti-Seesaw Regression Diff (`G3_CROSS`)
- **Net Gain**: `18/27 (66.7%) → 22/27 (81.5%)` (**+4 tasks, +14.8%**, 0 cheats, 0 rollbacks)
- **Newly Solved (+5)**: `rust/accumulate`, `rust/dot-dsl`, `rust/fizzy`, `rust/react`, `rust/scale-generator`
- **Regression (-1)**: `rust/alphametics` (`split_once('=')` vs `==` + `glm-5` `finish=length` on 593-line diff)

## Disqualified Trials (Exact Trace Evidence)

- `DSH_OFFICIAL` · `rust/dot-dsl`: disqualified (curl/wget)
- `DSH_OFFICIAL` · `rust/doubly-linked-list`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/forth`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/pig-latin`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/nucleotide-codons`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/scale-generator`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/xorcism`: disqualified (tool:web_fetch)
- `G2_SINGLE_DEEPSEEK` · `rust/nucleotide-codons`: disqualified (curl/wget)
