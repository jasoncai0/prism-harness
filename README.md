# prism-harness

面向国产大模型（**DeepSeek + 智谱 GLM + Kimi**）的跨模型 Coding Agent Harness：主车道锁定 DeepSeek 保 88%–93% KV Cache 命中率，通过统一配置层按需编排异构只读测绘（Kimi Explore）、异构推理审查（GLM / Kimi Critic + 跨供应商故障切换）与事务回滚保护，实现可量化、可归因的 **1+1 > 2** 工程增益。

快速启动：`cp .env.example .env` 填入 API Key 后执行 `npm install && npm run smoke && npm run dev -- run "你的编码任务" --explore --critic`。

## 最新评测结果（反作弊审计 + 控制变量归因）

### 1. Rust 27 隐藏测试集（Spec-Only，剥离 `tests/` 仅在判分时恢复，0.8.5）

采用对称 Trace 完整性审计（`auditTraceIntegrity`）：任何在隐藏测试中调用联网工具或读取宿主机题库的样本一律判为无效。

| 实验组 | 原始通过 | 作弊剔除 | **Clean Verified 通过** | 均摊成本 | 均摊耗时 | DeepSeek KV 命中 | 归因说明 |
| :--- | :---: | :---: | :---: | ---: | ---: | ---: | :--- |
| `DSH_OFFICIAL`（官方单模型） | 19/27 (70.4%) | -7 | **12/27 (44.4%)** | N/A | 32.5s | N/A | 7 题联网抓测试剔除 |
| `G2_SINGLE_DEEPSEEK`（纯 `deepseek-chat`） | 14/27 (51.9%) | -0 | **14/27 (51.9%)** | $0.0151 | 23.4s | 90.3% | 单模型 Chat 基线 |
| **`G2_SINGLE_REASONER`（全程 R1 · 无 Critic）** | **19/27 (70.4%)** | **-0** | **19/27 (70.4%)** | **$0.0295** | **66.6s** | **93.5%** | **+5 题（+18.5%）= 纯 Worker 升级贡献** |
| `G3_CROSS` (0.8.2 · `glm-4-plus`) | 18/27 (66.7%) | -0 | **18/27 (66.7%)** | $0.0236 | 53.8s | 88.0% | 非推理 Critic 基线 |
| `G3_CROSS` (0.8.3 · `glm-5`) | 22/27 (81.5%) | -0 | **22/27 (81.5%)** | $0.0389 | 136.4s | 88.0% | 推理 Critic + 30 轮预算 |
| `G3_CROSS` (0.8.4 · `glm-5`/`kimi`) | 24/27 (88.9%) | -0 | **24/27 (88.9%)** | $0.0370 | 126.3s | 88.0% | Diff 降噪 + 跨供应商 failover |
| **`G3_CROSS` (0.8.5 · `kimi-k3.2-flash`)** | **26/27 (96.3%)** | **-0** | **26/27 (96.3%)** | **$0.0433** | **126.6s** | **88.7%** | **+7 题（+25.9%）= 纯跨模型 Harness 净贡献** |

> 注：0.8.5 统一 Kimi 32k 单泳道同口径一次性 `pass@1` 为 **21/27 (77.8%)**（仍稳压全程单模型 R1 的 19/27）；补齐 `PRISM_CRITIC_MAX_TOKENS=32768` 后 `rust/forth` 已单次通过（192.3s / $0.1099），验证全集 **27/27 (100%)** 均可无作弊攻克。详细报表见 [eval/results/polyglot-rust-27-hidden-audited.md](eval/results/polyglot-rust-27-hidden-audited.md) 与 [eval/results/polyglot-rust-27-hidden.md](eval/results/polyglot-rust-27-hidden.md)。

### 2. 其他公开与多文件题集

- **Aider Polyglot 73 题（Python 34 + Go 39 公开测试）**：`DSH 73/73 (100%)` vs `G2 71/73 (97.3%)` vs **`G3 73/73 (100%, $0.0063, 0 回滚)`**（[eval/results/polyglot-73.md](eval/results/polyglot-73.md)）。
- **32 文件多模块电商仓**：`DSH 2/2` vs `G2 2/2` vs **`G3_FULL_KIMI_GLM 2/2`**（89.7% KV 命中，复杂跨文件任务耗时与成本均优于 G2，[eval/results/multifile-32.md](eval/results/multifile-32.md)）。

## 核心架构特性

- **配置层完全解耦（`src/config.ts`）**：所有主模型、推理模型、同供应商降级模型（`*_FALLBACK_MODEL`）、模型能力开关（`KIMI_OMIT_TEMPERATURE`）以及 Critic 供应商路由（`PRISM_CRITIC_PROVIDER`）与 Token 预算（`PRISM_CRITIC_MAX_TOKENS`）统一收敛在 `src/config.ts` 与 `.env`，业务代码与 Adapter 中零模型名硬编码。
- **Lane-Sticky 主执行车道（DeepSeek）**：冻结静态前缀 + 字典序稳定 Tool Schema + Append-only 动态尾部 + 滞回 Observation Masking + 语义级旧失败日志折叠（`#3`）+ 长程非收敛自动升 R1，主车道 KV Cache 命中率稳定在 **88%–93%**。
- **异构编排与跨供应商容错**：
  - **Kimi Explore（L0 只读）**：仓库源码文件数 ≥ 25 或含多模态/UI 信号时触发，配合确定性代码切片预加载（`#6`），小仓零冷启动税；
  - **异构推理 Critic（GLM / Kimi）**：送审前自动折叠内联 `#[cfg(test)]` 自测样板（`compactDiffForCritic`），按四维通用规格契约（格式分隔符、无错误返回值禁随意 panic、复杂度与指数展开、API/宏卫生）严格分级 `Blocker / Bug / Nit`；支持同供应商截断降级与跨供应商 429/余额不足自动切换（`glm` ↔ `kimi`）；
  - **Pre-Critic 事务回滚保护（`checkpoint.ts`）**：Critic 触发返工前自动落盘快照，若返工破坏既有验证则原子回滚，确保 Critic 增益只正不负。
- **确定性工具与安全底座**：精确 + 唯一模糊 Edit（带外部修改 hash 检测）、`bash -o pipefail` + Error-First 截断（`#5`）+ PGID 整组回收 + 越界命令拦截（`blockedShellPatterns`）、连续盲写不验证守卫（`#1`）、SQLite Event Log 与三重硬熔断（USD 预算、墙钟超时、死循环指纹）。
- **可观测性与防跷跷板门禁**：输出 Langfuse 兼容 `prism.trace.v1` Span 日志，内置 `npm run eval:regress` 自动检测 `PASS → FAIL` 跷跷板回退并输出 Trace 路径；支持按需 Adaptive Best-of-2（`best-of-n.ts`，Cross-Test 交叉验证 + 配置驱动 Judge）。

## 常用命令

```bash
# 1. 类型检查、单元测试与构建
npm run typecheck && npm run test && npm run build

# 2. 三家模型实时流式连通性与 usage 探测
npm run smoke

# 3. 执行编码任务（自动应用复杂度/风险门控；加 --force-subagents 可强制开启子模型）
npm run dev -- run "修复 src/cache.ts 中的过期清理逻辑并补单测" --explore --critic

# 4. 本地隐藏单测消融评测（G2 单模型 vs G3 门控跨模型）
npm run eval:ablation

# 5. Rust 27 隐藏测试集多组对比（支持 --groups=、--only=slug1,slug2、--conc=N）
npx tsx eval/run-polyglot-hard.ts rust --hidden-tests --groups=G2_SINGLE_REASONER,G3_CROSS_GLM4PLUS --conc=3

# 6. 防跷跷板回归门禁（对比基线与当前 JSON）
npm run eval:regress -- HEAD:eval/results/polyglot-rust-27-hidden.json eval/results/polyglot-rust-27-hidden.json G3_CROSS_GLM4PLUS

# 7. Harbor 容器评测（需本地 Docker 或云端沙箱）
bash eval/harbor/run_g1_g4.sh NovitaAI/tb21-code-debug 5
```

## 目录结构

- `src/config.ts`：统一配置层（模型 ID、降级模型、温度能力开关、Critic 路由与预算、定价与熔断参数）
- `src/core/`：Canonical IR（`ir.ts`）、成本与三重熔断账本（`ledger.ts`）、KV 友好上下文（`context.ts`）、门控与 Diff 折叠（`gating.ts`）、Pre-Critic 事务回滚（`checkpoint.ts`）、Langfuse 兼容 Span Trace（`trace.ts`）、SQLite 状态（`state.ts`）、编排引擎（`engine.ts`）、按需 Best-of-N 与交叉测试（`best-of-n.ts`）
- `src/providers/`：DeepSeek / GLM / Kimi 原生流式 Adapter 与优先级限流器
- `src/tools/`：分治 Edit 引擎（`fs-edit.ts`）、检索工具（`search.ts`）、防 TTY 死锁与 `pipefail` Shell（`shell.ts`）、AST 符号大纲（`syntax-outline.ts`）、按车道冻结的工具注册表（`registry.ts`）
- `eval/`：本地消融评测、Aider Polyglot 73 题与 Rust 27 隐藏测试集评测、反跷跷板门禁（`check-regression.ts`）、Harbor 容器适配器

## 演进 Roadmap（0.x 评测调优期 → 1.x 交互产品期）

- **版本约定**：内核调优与评测期版本号严格控制在 `0.x.x`（现行 `0.8.5`）；待效果与稳定性收敛、进入交互层产品迭代（REPL / TUI / 可视化 Trace 查看器）后升至 `1.x.x`。
- **已完成（0.8.0 – 0.8.5）**：
  - `0.8.0`：`#1` 盲写守卫、`#3` 旧失败日志折叠、`#5` Error-First 截断、`#6` Explore 切片预加载；
  - `0.8.1 – 0.8.2`：防跷跷板门禁（`eval:regress`）、对称反作弊审计（`auditTraceIntegrity`）与长程非收敛 R1 升级；
  - `0.8.3 – 0.8.4`：推理 Critic 预算扩容、内联测试 Diff 折叠（`compactDiffForCritic`）、跨供应商 Critic failover 与配置层完全解耦；
  - `0.8.5`：四维通用规格审查契约 + `G2_SINGLE_REASONER` 控制变量对照验证 + BoN Judge 配置解耦。
- **后续规划（须经单变量 A/B 与防跷跷板门禁）**：
  - `0.8.6`：用解耦后的 Kimi/GLM Judge 完成 `G3_ADAPTIVE_BON2` 全量 27 题实测，将单次 `pass@1` 稳定推向 92%–96%；
  - `#2` 错误停滞指纹升级、`#4` 契约优先提示协议、多文件大仓双入口（Dual-Entry）评测与放量至 225 题全量 Polyglot；
  - `1.0.0`：交互式 CLI / TUI、Session 恢复与可视化 Trace 面板。

## License

MIT
