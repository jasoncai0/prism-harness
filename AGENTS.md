# AGENTS.md — prism-harness

本文件为在本仓库协作开发与评测调优的 Coding Agent 提供强制工程约束与快速导航。

## 1. 仓库定位与目录边界

- `src/config.ts`：**唯一模型与策略配置真源**。所有模型 ID（主/推理/降级）、能力开关（如 `omitTemperature`）、Critic 供应商路由（`PRISM_CRITIC_PROVIDER`）与 Token 上限（`PRISM_CRITIC_MAX_TOKENS`）必须收敛于此，由 `.env` 注入。
- `src/core/`：编排核心（`engine.ts`、`context.ts`、`gating.ts`、`checkpoint.ts`、`ledger.ts`、`trace.ts`、`state.ts`、`best-of-n.ts`、`ir.ts`）。
- `src/providers/`：DeepSeek / GLM / Kimi 原生流式 Adapter，负责协议归一化与限流，**禁止**在 Adapter 内硬编码模型名正则或写死跨供应商路由。
- `src/tools/`：确定性工具层（`fs-edit.ts`、`shell.ts`、`search.ts`、`syntax-outline.ts`、`registry.ts`）。
- `eval/`：评测流水线、反作弊审计与防跷跷板回归门禁（`run-polyglot-hard.ts`、`check-regression.ts`、`run-ablation.ts`、`harbor/`）。
- `test/prism.test.ts`：Vitest 单元测试。

## 2. 不可违背的工程红线

1. **配置与代码解耦**：禁止在 `src/core/`、`src/providers/`、`eval/` 的业务逻辑中硬编码具体模型字符串（如 `glm-4-plus`、`glm-5`、`kimi-k3.2-flash`）或供应商特判分支；所有模型选择、降级目标与能力标志一律从 `PrismConfig` 读取。
2. **通用 Harness 原则（禁 Tricky 特化）**：禁止针对具体评测题目名、特定 Exercism 练习或固定测试文件写启发式特判。任何调优改动必须具备跨语言、跨项目的通用工程语义。
3. **版本号门禁（`0.x.x`）**：评测与内核调优阶段版本号一律保持 `0.x.x`；仅在性能与通过率稳定后进入交互层产品迭代时，才允许升至 `1.x.x`。
4. **防跷跷板回归纪律**：每次改动 Harness 策略后，必须运行回归门禁对比基线：
   ```bash
   npm run eval:regress -- HEAD:eval/results/polyglot-rust-27-hidden.json eval/results/polyglot-rust-27-hidden.json G3_CROSS_GLM4PLUS
   ```
   若出现任何 `PASS → FAIL` 回退，必须先定位对应 `eval/results/traces/` 中的 `prism.trace.v1` 根因并修复，禁止无视回退强行合入。
5. **控制变量评测**：评估跨模型编排增益时，必须与相同轮次/时间预算的纯单模型对照组（`G2_SINGLE_DEEPSEEK`、`G2_SINGLE_REASONER`）同口径对比，并确保对称反作弊审计（`auditTraceIntegrity`）0 违例。
6. **KV Cache 保护**：主车道（DeepSeek）必须保持静态 System Prompt 前缀与字典序稳定 Tool Schema 不变；动态路径、提示与错误恢复只允许 append 到尾部消息，且严格隔离 `reasoning_content` 不跨供应商透传。

## 3. 已知坑与禁止重复的废弃方案

- **Vitest + `node:sqlite` 限制**：`test/prism.test.ts` 禁止直接 import `src/core/engine.ts` 或 `src/core/best-of-n.ts`（会触发 `node:sqlite` 在 Vitest 下的加载问题）；新增可单测的纯逻辑（如门控、Diff 折叠、规则判定）统一放到 `src/core/gating.ts`、`src/core/context.ts` 或 `src/tools/`。
- **已验证负收益的废弃方向（勿重复引入）**：
  - 激进对抗式 Critic Prompt（会引发隐藏测试误报与破坏性返工，Critic 必须保持高精准 `Blocker/Bug` 锚点）；
  - 由 Critic 生成语言测试代码直接编译执行的自动对抗测试（`enableAdversarialTests` 默认 `false`）；
  - 使用 `glm-5.3-flash` 作为 Critic（单次耗时 245–295s 且存在严重幻觉误报）。

## 4. 开发与提交前必跑门禁

```bash
# 类型检查 + 单元测试 + 构建
npm run typecheck && npm run test && npm run build
```

- 禁止提交 `.env`、API Key、个人本机绝对路径或未清理的临时评测脏数据。
- 推送前必须通过密钥扫描（`gitleaks protect --staged --redact`）并保持 `git status` 干净。
- 提交格式：`type: 一句话摘要` + `-` 列表说明改动与验证结果。
