// Claude (Anthropic) — через официальный SDK: у Claude свой формат сообщений,
// инструментов и расхода. Адрес зашит, как у остальных сервисов
import Anthropic from "@anthropic-ai/sdk";
import type { Fetch } from "../../lib/passwords.js";
import { AppError } from "../../lib/errors.js";
import type { ChatMessage, ChatResult, ToolCall, ToolSpec } from "./providers.js";

type Param = Anthropic.Beta.BetaMessageParam;
type Block = Anthropic.Beta.BetaContentBlockParam;

export const CLAUDE_BASE = "https://api.anthropic.com";

// Модели, которым при отказе по правилам безопасности сервис сам подставляет
// запасную модель в том же запросе (server-side fallback)
const WITH_FALLBACK = new Set(["claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"]);

function client(fetchImpl: Fetch, key: string, timeout: number) {
  // Ключ и адрес — только явные: переменные окружения сервера не подхватываем
  return new Anthropic({ apiKey: key, authToken: null, baseURL: CLAUDE_BASE, fetch: fetchImpl, timeout, maxRetries: 1 });
}

// 401 и 403 — ключ неверный или отозван, 402 — не оплачено; остальное — сервис недоступен
async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError)
      throw new AppError(400, "ai.key_rejected");
    if (error instanceof Anthropic.APIError && error.status === 402) throw new AppError(400, "ai.key_rejected");
    if (error instanceof Anthropic.APIError) throw new AppError(502, "ai.unavailable");
    throw error;
  }
}

export async function claudeModels(fetchImpl: Fetch, key: string): Promise<string[]> {
  return guard(async () => {
    const ids: string[] = [];
    for await (const model of client(fetchImpl, key, 10_000).models.list({ limit: 100 })) ids.push(model.id);
    return [...new Set(ids)].sort();
  });
}

function args(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// Переписка в формате Claude: подсказка отдельно, результаты всех вызовов
// одного шага — одним сообщением человека, ответ модели с вызовами — как пришел
// (вместе с блоками рассуждений: их нужно возвращать без изменений)
export function toClaude(messages: ChatMessage[]): { system: string; messages: Param[] } {
  const system: string[] = [];
  const out: Param[] = [];
  for (const message of messages) {
    if (message.role === "system") {
      system.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      const block: Block = { type: "tool_result", tool_use_id: message.toolCallId, content: message.content };
      const last = out.at(-1);
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((entry) => entry.type === "tool_result"))
        last.content.push(block);
      else out.push({ role: "user", content: [block] });
      continue;
    }
    if (message.role === "assistant") {
      // Переписка начинается с человека: приветствие помощника в начале пропускаем
      if (!out.length) continue;
      if (Array.isArray(message.raw)) {
        out.push({ role: "assistant", content: message.raw as Block[] });
        continue;
      }
      const blocks: Block[] = [];
      if (message.content.trim()) blocks.push({ type: "text", text: message.content });
      for (const call of message.toolCalls ?? [])
        blocks.push({ type: "tool_use", id: call.id, name: call.name, input: args(call.arguments) });
      if (blocks.length) out.push({ role: "assistant", content: blocks });
      continue;
    }
    if (message.images?.length)
      out.push({
        role: "user",
        content: [
          ...message.images.map((data): Block => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })),
          { type: "text", text: message.content },
        ],
      });
    else if (message.content.trim()) out.push({ role: "user", content: message.content });
  }
  return { system: system.join("\n\n"), messages: out };
}

export async function claudeChat(
  fetchImpl: Fetch,
  key: string,
  model: string,
  messages: ChatMessage[],
  tools: ToolSpec[],
): Promise<ChatResult> {
  const wire = toClaude(messages);
  const response = await guard(() =>
    client(fetchImpl, key, 90_000).beta.messages.create({
      model,
      // С запасом: рассуждения модели тоже идут в этот предел
      max_tokens: 16_000,
      ...(wire.system ? { system: wire.system } : {}),
      messages: wire.messages,
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters as Anthropic.Beta.BetaTool.InputSchema,
            })),
          }
        : {}),
      // Подсказка и инструменты одинаковы на всех шагах — со второго шага читаются из кэша
      cache_control: { type: "ephemeral" },
      ...(WITH_FALLBACK.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    }),
  );
  // Вызовы берем, только если модель остановилась ради них: при обрыве
  // по пределу токенов аргументы могут быть неполными
  const toolCalls: ToolCall[] =
    response.stop_reason === "tool_use"
      ? response.content.flatMap((block) =>
          block.type === "tool_use" ? [{ id: block.id, name: block.name, arguments: JSON.stringify(block.input ?? {}) }] : [],
        )
      : [];
  // Отказ по правилам безопасности — пустой ответ, помощник скажет, что не понял
  const content =
    response.stop_reason === "refusal"
      ? ""
      : response.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n")
          .trim();
  const usage = response.usage;
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  return {
    content,
    toolCalls,
    inputTokens: usage.input_tokens + read + written,
    cachedTokens: read,
    writtenTokens: written,
    outputTokens: usage.output_tokens,
    // При отказе ответ могла дать запасная модель — считаем по ее ценам
    model: response.model,
    raw: response.content,
  };
}
