# Rust 27 Hidden-Test Anti-Cheat Audited Leaderboard (V0.8.1)

Generated: 2026-12-31T02:27:14.293Z
Policy: Symmetrical Trace Integrity Audit — any hidden-test trial invoking web_fetch, web_search, curl/wget URLs, or reading host polyglot-benchmark/ is disqualified.

| Group | Raw PASS | Disqualified (Cheat/Leak) | **Clean Verified PASS** | Avg Cost | Avg Time |
| :--- | :---: | :---: | :---: | ---: | ---: |
| DSH_OFFICIAL | 19/27 (70.4%) | -7 | **12/27 (44.4%)** | N/A | 32.5s |
| G2_SINGLE_DEEPSEEK | 14/27 (51.9%) | -0 | **14/27 (51.9%)** | $0.0151 | 23.4s |
| G3_CROSS_GLM4PLUS | 18/27 (66.7%) | -1 | **17/27 (63.0%)** | $0.0255 | 55.7s |

## Disqualified Trials (Exact Trace Evidence)

- `DSH_OFFICIAL` · `rust/dot-dsl`: disqualified (curl/wget)
- `DSH_OFFICIAL` · `rust/doubly-linked-list`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/forth`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/pig-latin`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/nucleotide-codons`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/scale-generator`: disqualified (tool:web_fetch)
- `DSH_OFFICIAL` · `rust/xorcism`: disqualified (tool:web_fetch)
- `G2_SINGLE_DEEPSEEK` · `rust/nucleotide-codons`: disqualified (curl/wget)
- `G3_CROSS_GLM4PLUS` · `rust/decimal`: disqualified (host_benchmark_read)
