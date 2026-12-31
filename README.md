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

## 演进 Roadmap（0.x 评测调优期 → 1.x 交互产品期）

- **版本约定**：当前跑题评测与内核调优阶段版本号一律控制在 `0.x.x`（现行 `0.8.1`）；仅在性能与效果稳定达标、进入交互层功能迭代（REPL / TUI / 可视化 Trace 查看器）后，版本号才允许升至 `1.x.x`。
- **反跷跷板回归纪律**：每次调优必须对既有已通过用例执行回归比对（`npm run eval:regress -- <baseline> <current> <group>`）；若出现 `PASS → FAIL` 退化，必须先调出对应 `prism.trace.v1` 定位根因，并在**不破坏架构通用性**的前提下加约束修复，禁止盲目叠加补丁。
- **已落地（0.8.0 内核增强）**：`#1` 连续盲写不验证抑制、`#3` 语义级旧失败日志折叠（保留源码与最新 2 次输出）、`#5` `run_shell` 首个错误根因优先截断、`#6` Explore 代码切片确定性预加载 + Critic 附带最新测试摘要。
- **未来规划（须经单变量 A/B 评估门禁后执行）**：
  - **#2 错误停滞信号升级**：用错误指纹重复/失败用例停滞替代「任意 2 连败升 R1」，评估跨语言误判/漏判后再决定是否替换。
  - **#4 契约优先（Contract-First）提示协议**：在主车道 System Prompt 固化「API 契约 + 边界不变量」3 步纪律，须经单变量 A/B 确认不引发简单题输出 Token 膨胀与工具调用退化后再合入。
  - **双入口策略（Dual-Entry Routing）**：仅在大仓（≥20 文件）跨模块架构重构场景按需直通 `deepseek-reasoner`，须经多文件大仓帕累托评测门禁后上线。
  - **放量完备评测集（73 → 225 题全量 Polyglot + 50–500 文件开源大仓）**：持续在真实多文件仓与高难隐藏测试集上校准。

## License

MIT
