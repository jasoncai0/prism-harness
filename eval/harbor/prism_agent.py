"""Harbor BaseAgent adapters for Prism Harness (G2 Single-Model & G3 Cross-Model).

Usage with Harbor CLI (from prism-harness repo root):
  PYTHONPATH=. .venv-eval/bin/harbor run \
    -d <dataset> \
    -a eval.harbor.prism_agent:PrismG3Agent \
    -n 2 -l 5
"""

from __future__ import annotations

import os
import re
import shlex
from pathlib import Path

from dotenv import load_dotenv
from harbor.agents.base import BaseAgent
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(REPO_ROOT / ".env", override=False)


class _BasePrismHarborAgent(BaseAgent):
    enable_explore: bool = False
    enable_critic: bool = False

    @staticmethod
    def name() -> str:
        return "prism-harness"

    def version(self) -> str:
        return "0.4.0"

    async def setup(self, environment: BaseEnvironment) -> None:
        # Ensure Node.js >= 22 is available in the container
        check = await environment.exec("node -v 2>/dev/null || true")
        stdout = (check.stdout or "").strip()
        major = 0
        m = re.match(r"v(\d+)", stdout)
        if m:
            major = int(m.group(1))
        if major < 22:
            await environment.exec(
                "apt-get update -qq && apt-get install -y -qq curl ca-certificates && "
                "curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && "
                "apt-get install -y -qq nodejs",
                timeout_sec=240,
            )

        await environment.exec("mkdir -p /opt/prism-harness/dist /opt/prism-harness/node_modules")
        await environment.upload_file(REPO_ROOT / "package.json", "/opt/prism-harness/package.json")
        await environment.upload_dir(REPO_ROOT / "dist", "/opt/prism-harness/dist")
        await environment.upload_dir(REPO_ROOT / "node_modules/dotenv", "/opt/prism-harness/node_modules/dotenv")

    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        flags = []
        if self.enable_explore:
            flags.append("--explore")
        if self.enable_critic:
            flags.append("--critic")
        if getattr(self, "use_scheme_a", False):
            flags.append("--scheme-a")

        flag_str = " ".join(flags)
        cmd = f"node /opt/prism-harness/dist/index.js run {shlex.quote(instruction)} {flag_str}".strip()

        env = {
            "DEEPSEEK_API_KEY": os.environ.get("DEEPSEEK_API_KEY", ""),
            "ZHIPU_API_KEY": os.environ.get("ZHIPU_API_KEY", ""),
            "KIMI_API_KEY": os.environ.get("KIMI_API_KEY", ""),
            "DEEPSEEK_BASE_URL": os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
            "DEEPSEEK_MODEL": os.environ.get("DEEPSEEK_MODEL", "deepseek-chat"),
            "ZHIPU_BASE_URL": os.environ.get("ZHIPU_BASE_URL", "https://open.bigmodel.cn/api/paas/v4"),
            "ZHIPU_MODEL": os.environ.get("ZHIPU_MODEL", "glm-4-flash"),
            "KIMI_BASE_URL": os.environ.get("KIMI_BASE_URL", "https://api.moonshot.cn/v1"),
            "KIMI_MODEL": getattr(self, "kimi_model_override", None) or os.environ.get("KIMI_MODEL", "kimi-k3.2-flash"),
            "PRISM_CRITIC_PROVIDER": getattr(self, "critic_provider", None) or os.environ.get("PRISM_CRITIC_PROVIDER", "glm"),
            "PRISM_MAX_USD_PER_TASK": os.environ.get("PRISM_MAX_USD_PER_TASK", "1.00"),
            "PRISM_MAX_WALL_CLOCK_SEC": os.environ.get("PRISM_MAX_WALL_CLOCK_SEC", "480"),
        }

        res = await environment.exec(cmd, env=env, timeout_sec=540)
        combined = f"{res.stdout or ''}\n{res.stderr or ''}"
        (self.logs_dir / "prism_run.log").write_text(combined, encoding="utf-8")

        # Parse server-reported telemetry emitted by Prism CLI into Harbor AgentContext
        usd_match = re.search(r"usd=\$([0-9.]+)", combined)
        if usd_match:
            context.cost_usd = float(usd_match.group(1))

        total_in = 0
        total_cached = 0
        for m in re.finditer(r"in=(\d+)\s+cached=(\d+)", combined):
            total_in += int(m.group(1))
            total_cached += int(m.group(2))
        if total_in > 0:
            context.n_input_tokens = total_in
            context.n_cache_tokens = total_cached

        context.metadata = {
            "prism_mode": "G3_CROSS_MODEL" if (self.enable_explore or self.enable_critic) else "G2_SINGLE_PRISM",
            "exit_code": res.return_code,
        }


class PrismG1BaselineAgent(_BasePrismHarborAgent):
    """G1: Minimal single-model baseline (DeepSeek, no explore/critic, thinking off)."""

    enable_explore = False
    enable_critic = False

    @staticmethod
    def name() -> str:
        return "prism-g1-baseline"


class PrismG2Agent(_BasePrismHarborAgent):
    """G2: Single-Model DeepSeek + Prism Harness (no Explore/Critic sub-agents)."""

    enable_explore = False
    enable_critic = False

    @staticmethod
    def name() -> str:
        return "prism-g2-single"


class PrismG3Agent(_BasePrismHarborAgent):
    """G3: Cross-Model Prism Harness (DeepSeek Main + Gated Kimi Explore + Gated GLM Critic)."""

    enable_explore = True
    enable_critic = True

    @staticmethod
    def name() -> str:
        return "prism-g3-cross"


class PrismG3SchemeAAgent(_BasePrismHarborAgent):
    """G3-SchemeA: Kimi Coordinator Planner -> DeepSeek Coding Lane -> GLM Critic."""

    enable_explore = True
    enable_critic = True
    use_scheme_a = True

    @staticmethod
    def name() -> str:
        return "prism-g3-scheme-a"


class PrismG3KimiCriticAgent(_BasePrismHarborAgent):
    """G3-StrongCritic: DeepSeek Main Lane + kimi-k3 Heterogeneous Critic."""

    enable_explore = True
    enable_critic = True
    critic_provider = "kimi"
    kimi_model_override = "kimi-k3"

    @staticmethod
    def name() -> str:
        return "prism-g3-kimi-critic"
