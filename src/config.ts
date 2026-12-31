import dotenv from "dotenv";
import path from "node:path";
import type { ProviderId } from "./core/ir.js";

export interface ProviderPricing {
  /** USD per 1M uncached input tokens */
  inputPerMillionUsd: number;
  /** USD per 1M cached input tokens */
  cachedInputPerMillionUsd: number;
  /** USD per 1M output tokens */
  outputPerMillionUsd: number;
}

export interface ProviderConfig {
  id: ProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  reasonerModel?: string;
  /** Optional fast non-reasoning fallback model within the same provider (e.g. on Critic length truncation) */
  fallbackModel?: string;
  /** Whether the provider/model rejects custom temperature values (e.g. Kimi K2.5/K3+ requires default temperature) */
  omitTemperature?: boolean;
  maxRpm: number;
  pricing: ProviderPricing;
}

export interface PrismConfig {
  workspaceDir: string;
  maxUsdPerTask: number;
  maxWallClockSec: number;
  maxCriticRounds: number;
  criticProvider: "glm" | "kimi";
  criticMaxTokens: number;
  providers: Record<ProviderId, ProviderConfig>;
}

export function loadConfig(workspaceDir = process.cwd(), envPath?: string): PrismConfig {
  dotenv.config({ path: envPath ?? path.resolve(process.cwd(), ".env"), quiet: true } as dotenv.DotenvConfigOptions);

  const kimiModel = process.env.KIMI_MODEL ?? "kimi-k3.2-flash";
  const kimiOmitTemp =
    process.env.KIMI_OMIT_TEMPERATURE !== undefined
      ? process.env.KIMI_OMIT_TEMPERATURE !== "false"
      : /^kimi-k(2\.5|3)/i.test(kimiModel);

  return {
    workspaceDir: path.resolve(workspaceDir),
    maxUsdPerTask: Number(process.env.PRISM_MAX_USD_PER_TASK ?? "1.0"),
    maxWallClockSec: Number(process.env.PRISM_MAX_WALL_CLOCK_SEC ?? "600"),
    maxCriticRounds: Number(process.env.PRISM_MAX_CRITIC_ROUNDS ?? "2"),
    criticProvider: process.env.PRISM_CRITIC_PROVIDER === "kimi" ? "kimi" : "glm",
    criticMaxTokens: Number(process.env.PRISM_CRITIC_MAX_TOKENS ?? "16384"),
    providers: {
      deepseek: {
        id: "deepseek",
        apiKey: process.env.DEEPSEEK_API_KEY ?? "",
        baseUrl: (process.env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com").replace(/\/+$/, ""),
        model: process.env.DEEPSEEK_MODEL ?? "deepseek-chat",
        reasonerModel: process.env.DEEPSEEK_REASONER_MODEL ?? "deepseek-reasoner",
        fallbackModel: process.env.DEEPSEEK_FALLBACK_MODEL || undefined,
        maxRpm: 60,
        pricing: {
          inputPerMillionUsd: 0.27,
          cachedInputPerMillionUsd: 0.07,
          outputPerMillionUsd: 1.1,
        },
      },
      glm: {
        id: "glm",
        apiKey: process.env.ZHIPU_API_KEY ?? "",
        baseUrl: (process.env.ZHIPU_BASE_URL ?? "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, ""),
        model: process.env.ZHIPU_MODEL ?? "glm-4-flash",
        fallbackModel: process.env.ZHIPU_FALLBACK_MODEL ?? "glm-4-flash",
        maxRpm: 40,
        pricing: {
          inputPerMillionUsd: 0.7,
          cachedInputPerMillionUsd: 0.14,
          outputPerMillionUsd: 0.7,
        },
      },
      kimi: {
        id: "kimi",
        apiKey: process.env.KIMI_API_KEY ?? "",
        baseUrl: (process.env.KIMI_BASE_URL ?? "https://api.moonshot.cn/v1").replace(/\/+$/, ""),
        model: kimiModel,
        fallbackModel: process.env.KIMI_FALLBACK_MODEL || undefined,
        omitTemperature: kimiOmitTemp,
        maxRpm: Number(process.env.KIMI_MAX_RPM ?? "3"),
        pricing: {
          inputPerMillionUsd: 0.85,
          cachedInputPerMillionUsd: 0.2,
          outputPerMillionUsd: 2.5,
        },
      },
    },
  };
}

export function estimateCostUsd(
  pricing: ProviderPricing,
  inputTokens: number,
  cachedInputTokens: number,
  outputTokens: number
): number {
  const uncached = Math.max(0, inputTokens - cachedInputTokens);
  return (
    (uncached / 1_000_000) * pricing.inputPerMillionUsd +
    (cachedInputTokens / 1_000_000) * pricing.cachedInputPerMillionUsd +
    (outputTokens / 1_000_000) * pricing.outputPerMillionUsd
  );
}
