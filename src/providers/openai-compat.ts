import { estimateCostUsd, type ProviderConfig } from "../config.js";
import { stableStringify, type CanonicalMessage, type ProviderId, type ToolCall, type ToolDefinition } from "../core/ir.js";
import { PriorityRateLimiter, type ProviderRequest, type ProviderResponse } from "./types.js";

export interface WireMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  reasoning_content?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

export interface OpenAICompatOptions {
  /** Whether to forward reasoning_content back to the SAME provider within the same turn chain */
  forwardSameProviderReasoning?: boolean;
  /** Whether to include stream_options: { include_usage: true } */
  includeStreamUsage?: boolean;
  /** Sanitize tool_call_id to provider-safe charset/length */
  sanitizeToolCallId?: (id: string) => string;
}

/**
 * Canonical IR -> OpenAI-compatible wire messages with strict safeguards:
 * 1. Never leaks reasoning_content across different providers.
 * 2. Merges or separates consecutive same-role messages that break strict Chinese provider APIs.
 * 3. Guarantees non-empty content where providers reject empty strings.
 */
export function toWireMessages(
  messages: CanonicalMessage[],
  targetProvider: ProviderId,
  opts: OpenAICompatOptions = {}
): WireMessage[] {
  const sanitizeId = opts.sanitizeToolCallId ?? ((id: string) => id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40));
  const wire: WireMessage[] = [];

  for (const msg of messages) {
    if (msg.role === "assistant") {
      const entry: WireMessage = {
        role: "assistant",
        content: msg.content || (msg.toolCalls && msg.toolCalls.length > 0 ? null : "(empty)"),
      };
      if (opts.forwardSameProviderReasoning && msg.reasoningContent && msg.providerOrigin === targetProvider) {
        entry.reasoning_content = msg.reasoningContent;
      }
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        entry.tool_calls = msg.toolCalls.map((tc) => ({
          id: sanitizeId(tc.id),
          type: "function",
          function: { name: tc.name, arguments: tc.argumentsJson },
        }));
      }
      wire.push(entry);
    } else if (msg.role === "tool") {
      wire.push({
        role: "tool",
        tool_call_id: sanitizeId(msg.toolCallId ?? "unknown"),
        name: msg.toolName,
        content: msg.content || "(empty tool output)",
      });
    } else {
      // Merge consecutive user messages to satisfy strict alternating-role APIs
      const prev = wire[wire.length - 1];
      if (msg.role === "user" && prev && prev.role === "user" && typeof prev.content === "string") {
        prev.content = `${prev.content}\n\n${msg.content}`;
      } else {
        wire.push({
          role: msg.role,
          content: msg.content || " ",
        });
      }
    }
  }
  return wire;
}

/**
 * Deterministic tool schema serialization (sorted keys) so prompt prefix bytes stay 100% identical across turns.
 */
export function toWireTools(tools: ToolDefinition[]): Array<Record<string, unknown>> {
  const sorted = [...tools].sort((a, b) => a.name.localeCompare(b.name));
  return sorted.map((t) =>
    JSON.parse(
      stableStringify({
        type: "function",
        function: {
          name: t.name,
          description: `[${t.sideEffectLevel}] ${t.description}`,
          parameters: t.parameters,
        },
      })
    ) as Record<string, unknown>
  );
}

/**
 * Shared streaming SSE executor for DeepSeek / GLM / Kimi native endpoints.
 * Handles fragmented tool_call deltas, jittered 429 retry, and real server usage/cached_tokens extraction.
 */
export async function executeStreamingCompletion(
  config: ProviderConfig,
  modelOverride: string | undefined,
  req: ProviderRequest,
  limiter: PriorityRateLimiter,
  opts: OpenAICompatOptions = {}
): Promise<ProviderResponse> {
  if (!config.apiKey) {
    throw new Error(`Provider "${config.id}" is missing API key in .env`);
  }

  const release = await limiter.acquire(req.lane === "main" ? "main" : "sub");
  const model = modelOverride ?? config.model;
  const startedAt = Date.now();
  let firstTokenAt: number | null = null;

  try {
    const wireMessages = toWireMessages(req.messages, config.id, opts);
    const wireTools = toWireTools(req.tools);

    const body: Record<string, unknown> = {
      model,
      messages: wireMessages,
      stream: true,
    };
    if (opts.includeStreamUsage !== false) {
      body.stream_options = { include_usage: true };
    }
    if (wireTools.length > 0) {
      body.tools = wireTools;
    }
    if (req.temperature !== undefined) {
      body.temperature = req.temperature;
    }
    if (req.maxTokens !== undefined) {
      body.max_tokens = req.maxTokens;
    }

    const res = await fetchWithJitteredRetry(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: req.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`[${config.id}] HTTP ${res.status}: ${errBody.slice(0, 600)}`);
    }

    if (!res.body) {
      throw new Error(`[${config.id}] Empty response stream`);
    }

    let content = "";
    let reasoningContent = "";
    let finishReason = "stop";
    const toolCallAcc = new Map<number, { id: string; name: string; args: string }>();

    let inputTokens = 0;
    let cachedInputTokens = 0;
    let outputTokens = 0;
    let reasoningTokens: number | undefined;
    let serverReportedUsage = false;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") continue;

        let chunk: Record<string, unknown>;
        try {
          chunk = JSON.parse(payload) as Record<string, unknown>;
        } catch {
          continue;
        }

        // Extract real server usage across DeepSeek / GLM / Kimi field variations
        const usage = chunk.usage as Record<string, unknown> | undefined;
        if (usage) {
          serverReportedUsage = true;
          inputTokens = Number(usage.prompt_tokens ?? inputTokens);
          outputTokens = Number(usage.completion_tokens ?? outputTokens);
          const promptDetails = usage.prompt_tokens_details as Record<string, unknown> | undefined;
          const completionDetails = usage.completion_tokens_details as Record<string, unknown> | undefined;
          cachedInputTokens = Number(
            usage.prompt_cache_hit_tokens ??
              promptDetails?.cached_tokens ??
              usage.cached_tokens ??
              cachedInputTokens
          );
          if (completionDetails?.reasoning_tokens !== undefined) {
            reasoningTokens = Number(completionDetails.reasoning_tokens);
          }
        }

        const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
        if (!choices || choices.length === 0) continue;
        const choice = choices[0];
        if (typeof choice.finish_reason === "string") {
          finishReason = choice.finish_reason;
        }
        const delta = choice.delta as Record<string, unknown> | undefined;
        if (!delta) continue;

        if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          reasoningContent += delta.reasoning_content;
          req.onReasoningDelta?.(delta.reasoning_content);
        }
        if (typeof delta.content === "string" && delta.content.length > 0) {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          content += delta.content;
          req.onTextDelta?.(delta.content);
        }
        if (Array.isArray(delta.tool_calls)) {
          if (firstTokenAt === null) firstTokenAt = Date.now();
          for (const tcDelta of delta.tool_calls as Array<Record<string, unknown>>) {
            const idx = Number(tcDelta.index ?? 0);
            const cur = toolCallAcc.get(idx) ?? { id: "", name: "", args: "" };
            if (typeof tcDelta.id === "string" && tcDelta.id) cur.id = tcDelta.id;
            const fn = tcDelta.function as Record<string, unknown> | undefined;
            if (fn) {
              if (typeof fn.name === "string" && fn.name) cur.name += fn.name;
              if (typeof fn.arguments === "string") cur.args += fn.arguments;
            }
            toolCallAcc.set(idx, cur);
          }
        }
      }
    }

    const totalMs = Date.now() - startedAt;
    const ttftMs = firstTokenAt !== null ? firstTokenAt - startedAt : totalMs;

    const toolCalls: ToolCall[] = [...toolCallAcc.entries()]
      .sort(([a], [b]) => a - b)
      .map(([idx, tc]) => ({
        id: tc.id || `call_${config.id}_${Date.now()}_${idx}`,
        name: tc.name,
        argumentsJson: tc.args || "{}",
      }));

    return {
      content,
      reasoningContent: reasoningContent || undefined,
      toolCalls,
      finishReason,
      usage: {
        provider: config.id,
        model,
        inputTokens,
        cachedInputTokens,
        outputTokens,
        reasoningTokens,
        ttftMs,
        totalMs,
        estimatedUsd: estimateCostUsd(config.pricing, inputTokens, cachedInputTokens, outputTokens),
        serverReportedUsage,
      },
    };
  } finally {
    release();
  }
}

async function fetchWithJitteredRetry(url: string, init: RequestInit, maxRetries = 3): Promise<Response> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        if (attempt === maxRetries) return res;
        const baseDelay = Math.min(8000, 600 * 2 ** attempt);
        const jitter = Math.floor(Math.random() * 400);
        await sleep(baseDelay + jitter, init.signal ?? undefined);
        continue;
      }
      return res;
    } catch (err) {
      if ((err as Error)?.name === "AbortError") throw err;
      lastErr = err;
      if (attempt === maxRetries) throw err;
      await sleep(500 * 2 ** attempt, init.signal ?? undefined);
    }
  }
  throw lastErr;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}
