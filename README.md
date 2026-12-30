# prism-harness

面向国产大模型（**DeepSeek + 智谱 GLM + Kimi**）的跨模型 Coding Agent Harness：主车道锁定 DeepSeek 保 90%+ KV Cache 命中率，按仓库规模与改动风险门控派发 Kimi 只读测绘与 GLM 独立 Diff 审查。
快速启动：`cp .env.example .env` 填入 API Key 后执行 `npm install && npm run smoke && npm run dev -- run "你的编码任务" --explore --critic`。

## 核心架构特性

- **Lane-Sticky 主执行车道（DeepSeek）**：冻结静态前缀 + 字典序稳定 Tool Schema + Append-only 动态尾部 + Observation Masking，实测主车道 KV Cache 命中率稳定在 **90%–93%**。
- **复杂度与风险门控路由**：
  - **Kimi Explore（L0 只读）**：仅在仓库源码文件数 ≥ 25 或任务含多模态/UI 关键词时触发，小仓零冷启动税；
  - **GLM Critic（独立审查）**：仅在 `git diff` 改动文件数 ≥ 2、改动行数 ≥ 80 或触发死循环升级时触发，严格按 `Blocker / Bug / Nit` 分级且返工 ≤ 2 轮；
  - 子模型触发 429 限流时自动记录 `subagent_degraded` 并平滑降级回主车道，不拖崩主线。
- **国产 API 原生薄 Adapter**：Canonical Message IR 严格隔离 `reasoning_content` 不跨车道泄露，统一解析服务端真实 `usage` / `cached_tokens` 账本，主车道优先限流队列。
- **确定性工具与安全底座**：精确 + 唯一模糊 Edit（带外部文件修改 hash 检测）、防 TTY 死锁 Shell（PGID 进程组整组回收 + `exit_code` 与尾错保留截断）、L0/L1/L2 副作用门禁、Node 内置 SQLite Event Log 与三重硬熔断（USD 预算上限、墙钟超时、死循环指纹）。
- **自动化评测底座（Phase 0）**：内置零 Docker 本地消融评测（`npm run eval:ablation`）与 **Harbor + Inspect AI** 容器适配器（`eval/harbor/`），支持 G1–G4 同预算帕累托前沿对比。

## 常用命令

```bash
# 1. 类型检查与单元测试
npm run typecheck && npm run test

# 2. 三家模型实时流式连通性与 usage 探测
npm run smoke

# 3. 执行编码任务（自动应用复杂度/风险门控；加 --force-subagents 可强制开启子模型）
npm run dev -- run "修复 src/cache.ts 中的过期清理逻辑并补单测" --explore --critic

# 4. 本地隐藏单测消融评测（G2 单模型 vs G3 门控跨模型）
npm run eval:ablation

# 5. Harbor 容器评测（需本地 Docker 或云端沙箱）
bash eval/harbor/run_g1_g4.sh NovitaAI/tb21-code-debug 5
```

## 目录结构

- `src/core/`：Canonical IR（`ir.ts`）、成本与三重熔断账本（`ledger.ts`）、KV 友好上下文（`context.ts`）、门控策略（`gating.ts`）、Pre-Critic 事务回滚（`checkpoint.ts`）、Langfuse 兼容 Span Trace（`trace.ts`）、SQLite 状态与黑板（`state.ts`）、编排引擎（`engine.ts`）
- `src/providers/`：DeepSeek / GLM / Kimi 原生流式 Adapter 与优先级限流器
- `src/tools/`：分治 Edit 引擎（`fs-edit.ts`）、尊重 `.gitignore` 的检索工具（`search.ts`）、防 TTY 死锁与 `pipefail` Shell（`shell.ts`）、AST 符号大纲（`syntax-outline.ts`）、按车道冻结的工具注册表（`registry.ts`）
- `eval/`：本地 G2 vs G3 消融评测、官方 Aider Polyglot 放量三方评测（支持断点续跑与 `prism.trace.v1` 落盘）、类 Langfuse 树形对比可视化与 Harbor 容器适配器

## 演进 Roadmap（V0.6+）

- **放量完备评测集（32 → 73 → 225 题全量 Polyglot）**：当前 32 题集（16 Python + 16 Go）上 `DSH` 与 `Prism G3 (V0.5)` 均已达到 `32/32 (100.0%)`（`G3` 均耗时 `10.9s` 快于 `DSH` 的 `11.7s`）。下一步先放量走完本地全量 **Python (34) + Go (39) = 73 题**（`npm run eval:polyglot:73`），再扩展至 JavaScript / Rust / Java / C++（最高 225 题），在更高难度失分区持续校准。
- **双入口策略（Dual-Entry Routing · 待完备评测验证后上线）**：在默认「`deepseek-chat` 起手 + 失败升级 `deepseek-reasoner`」之外，规划入口复杂度路由——对跨 ≥3 文件架构重构、复杂状态机/并发/算法硬题直接从第 1 步走 `deepseek-reasoner` 直通档，省掉前 2 次试错延迟。**上线硬门禁**：必须在放量评测集上验证解决率不降且延迟/成本帕累托更优后方可合入默认策略。

## License

MIT
