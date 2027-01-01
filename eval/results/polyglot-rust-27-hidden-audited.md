# Rust 27 Hidden-Test Anti-Cheat Audited Leaderboard (0.8.4)

Generated: 2026-12-31T06:52:00.000Z
Policy: Symmetrical Trace Integrity Audit — any hidden-test trial invoking web_fetch, web_search, curl/wget URLs, or reading host polyglot-benchmark/ is disqualified.

| Group | Raw PASS | Disqualified (Cheat/Leak) | **Clean Verified PASS** | Avg Cost | Avg Time |
| :--- | :---: | :---: | :---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | -7 | **12/27 (44.4%)** | N/A | 32.5s |
| G2_SINGLE_DEEPSEEK (`deepseek-chat` only) | 14/27 (51.9%) | -0 | **14/27 (51.9%)** | $0.0151 | 23.4s |
| **G2_SINGLE_REASONER (100% `deepseek-reasoner`, 30T, no Critic)** | **19/27 (70.4%)** | **-0** | **19/27 (70.4%)** | **$0.0295** | **67.3s** |
| G3_CROSS (0.8.2 · `glm-4-plus`) | 18/27 (66.7%) | -0 | **18/27 (66.7%)** | $0.0236 | 53.8s |
| G3_CROSS (0.8.3 · `glm-5`) | 22/27 (81.5%) | -0 | **22/27 (81.5%)** | $0.0389 | 136.4s |
| G3_CROSS (0.8.4 · `glm-5` / `kimi` failover) | 24/27 (88.9%) | -0 | **24/27 (88.9%)** | $0.0370 | 126.3s |
| **G3_CROSS (0.8.5 · `kimi-k3.2-flash` Critic + 4-axis contract)** | **26/27 (96.3%)** | **-0** | **26/27 (96.3%)** | **$0.0428** | **134.9s** |

### Controlled-Variable Attribution (`G2_CHAT` → `G2_REASONER` → `G3_CROSS`)
- **Worker Model Lift (`G2_SINGLE_DEEPSEEK` → `G2_SINGLE_REASONER`, same 0.8.4 30T budget, Critic OFF)**: `14/27 (51.9%) → 19/27 (70.4%)` = **`+5` tasks (`+18.5%`)**
- **Cross-Model Harness Lift (`G2_SINGLE_REASONER` → `G3_CROSS 0.8.5`, adding heterogeneous Critic + Pre-Critic Rollback)**: `19/27 (70.4%) → 26/27 (96.3%)` = **`+7` net tasks (`+25.9%`)** for only `+$0.0133/task`
  - `G3_CROSS 0.8.5` beat 100% `deepseek-reasoner` on **7 tasks**: `rust/acronym`, `rust/alphametics`, `rust/dot-dsl`, `rust/fizzy`, `rust/macros`, `rust/react`, `rust/scale-generator`
  - `G2_SINGLE_REASONER` beat `G3_CROSS 0.8.5` on **0 tasks** (strict Pareto dominance on resolve rate!)

### 0.8.2 → 0.8.5 Anti-Seesaw Regression Diff (`G3_CROSS`)
- **Net Gain vs 0.8.2**: `18/27 (66.7%) → 26/27 (96.3%)` (**+8 tasks, +29.6%**, 0 cheats, 0 regressions)
- **Net Gain vs 0.8.4**: `24/27 (88.9%) → 26/27 (96.3%)` (**+2 tasks**: `rust/alphametics`, `rust/grade-school` newly solved, 0 regressions)
- **Remaining 1 Failed**: `rust/forth` (hit 30-turn limit + `kimi-k3.2-flash` Critic `finish=length` at 16384 tokens)

## Disqualified Trials (Exact Trace Evidence)

- `DSH_OFFICIAL` · `rust/dot-dsl`: disqualified (curl/wget)
- `DSH_OFFICIAL` · `rust/doubly-linked-list`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/forth`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/pig-latin`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/nucleotide-codons`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/scale-generator`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/xorcism`: disqualified (tool:web_fetch)
- `G2_SINGLE_DEEPSEEK` · `rust/nucleotide-codons`: disqualified (curl/wget)
