# Rust 27 Hidden-Test Anti-Cheat Audited Leaderboard (0.8.4)

Generated: 2026-12-31T06:52:00.000Z
Policy: Symmetrical Trace Integrity Audit — any hidden-test trial invoking web_fetch, web_search, curl/wget URLs, or reading host polyglot-benchmark/ is disqualified.

| Group | Raw PASS | Disqualified (Cheat/Leak) | **Clean Verified PASS** | Avg Cost | Avg Time |
| :--- | :---: | :---: | :---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | -7 | **12/27 (44.4%)** | N/A | 32.5s |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | -0 | **14/27 (51.9%)** | $0.0151 | 23.4s |
| G3_CROSS (0.8.2 · glm-4-plus) | 18/27 (66.7%) | -0 | **18/27 (66.7%)** | $0.0236 | 53.8s |
| G3_CROSS (0.8.3 · glm-5) | 22/27 (81.5%) | -0 | **22/27 (81.5%)** | $0.0389 | 136.4s |
| **G3_CROSS (0.8.4 · glm-5 / kimi failover)** | **24/27 (88.9%)** | **-0** | **24/27 (88.9%)** | **$0.0370** | **126.3s** |

### 0.8.2 → 0.8.4 Anti-Seesaw Regression Diff (`G3_CROSS`)
- **Net Gain vs 0.8.2**: `18/27 (66.7%) → 24/27 (88.9%)` (**+6 tasks, +22.2%**, 0 cheats, 0 rollbacks)
- **Net Gain vs 0.8.3**: `22/27 (81.5%) → 24/27 (88.9%)` (**+2 tasks**: `rust/poker`, `rust/macros` newly solved, 0 regressions vs 0.8.3)
- **Remaining 3 Failed**: `rust/alphametics` (passed in earlier 0.8.4 run, stochastic variance), `rust/forth` (passed in earlier 0.8.4 run, `alloc-attack`), `rust/grade-school` (spec ambiguity on duplicate panic vs no-op)

## Disqualified Trials (Exact Trace Evidence)

- `DSH_OFFICIAL` · `rust/dot-dsl`: disqualified (curl/wget)
- `DSH_OFFICIAL` · `rust/doubly-linked-list`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/forth`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/pig-latin`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/nucleotide-codons`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/scale-generator`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/xorcism`: disqualified (tool:web_fetch)
- `G2_SINGLE_DEEPSEEK` · `rust/nucleotide-codons`: disqualified (curl/wget)
