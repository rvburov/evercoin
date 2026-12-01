// Сервисы ИИ помощника. Оба говорят на API в формате OpenAI: /models, /chat/completions.
// Адреса зашиты в коде: свой адрес сервиса пользователь не задает — сервер не ходит
// по чужим адресам (защита от запросов во внутреннюю сеть)
import type { Fetch } from "../../lib/passwords.js";
import { AppError } from "../../lib/errors.js";

export type ProviderId = "deepseek" | "openai";

export const PROVIDERS: Record<ProviderId, { name: string; base: string; model: string; json: boolean }> = {
  // api-docs.deepseek.com: deepseek-flash — быстрая и дешевая, deepseek-v4-pro — умнее
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com", model: "deepseek-flash", json: true },
  // developers.openai.com: gpt-6-luna — самая дешевая из неустаревших на 01.12.2026
  openai: { name: "ChatGPT", base: "https://api.openai.com/v1", model: "gpt-6-luna", json: true },
};

export const isProvider = (value: string): value is ProviderId => value in PROVIDERS;

// Распознавание речи — только у OpenAI (у DeepSeek в API его нет)
export const VOICE_MODEL = "gpt-4o-mini-transcribe";

// Модели для чата: без картинок, звука, эмбеддингов и модерации
const NOT_CHAT = /embed|whisper|tts|transcribe|audio|realtime|image|dall-e|moderation|search|vision|sora|davinci|babbage/i;

// Вызов инструмента моделью: имя и аргументы JSON-строкой (формат OpenAI)
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

// Описание инструмента для модели: JSON Schema аргументов
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

// Сообщения в формате /chat/completions
function wire(message: ChatMessage) {
  if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.content };
  if (message.role === "assistant" && message.toolCalls?.length)
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  return { role: message.role, content: message.content };
}

async function call(fetchImpl: Fetch, url: string, key: string, init: { method: string; body?: FormData; json?: unknown; timeout: number; headers?: Record<string, string> }) {
  let res: Response;
  try {
    res = await fetchImpl(url, {
      method: init.method,
      headers: {
        authorization: `Bearer ${key}`,
        ...(init.json === undefined ? {} : { "content-type": "application/json" }),
        ...init.headers,
      },
      body: init.json === undefined ? init.body : JSON.stringify(init.json),
      redirect: "error",
      signal: AbortSignal.timeout(init.timeout),
    });
  } catch {
    throw new AppError(502, "ai.unavailable");
  }
  // 401 и 403 — ключ неверный или отозван; 402 — у DeepSeek кончились деньги на счете
  if (res.status === 401 || res.status === 403 || res.status === 402) throw new AppError(400, "ai.key_rejected");
  if (!res.ok) throw new AppError(502, "ai.unavailable");
  return res;
}

// Проверка ключа и список моделей для выбора
export async function listModels(fetchImpl: Fetch, provider: ProviderId, key: string): Promise<string[]> {
  const res = await call(fetchImpl, `${PROVIDERS[provider].base}/models`, key, { method: "GET", timeout: 10_000 });
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  const ids = (body?.data ?? []).map((model) => model.id).filter((id): id is string => typeof id === "string");
  return [...new Set(ids.filter((id) => !NOT_CHAT.test(id)))].sort();
}

// С инструментами модель может вместо ответа попросить их вызвать: тогда
// content пустой, а toolCalls — что вызвать. Без инструментов — ответ JSON-объектом
export async function chat(
  fetchImpl: Fetch,
  provider: ProviderId,
  key: string,
  model: string,
  messages: ChatMessage[],
  tools: ToolSpec[] = [],
): Promise<ChatResult> {
  const res = await call(fetchImpl, `${PROVIDERS[provider].base}/chat/completions`, key, {
    method: "POST",
    timeout: 45_000,
    json: {
      model,
      messages: messages.map(wire),
      ...(tools.length
        ? {
            tools: tools.map((tool) => ({ type: "function", function: tool })),
            tool_choice: "auto",
          }
        : PROVIDERS[provider].json
          ? { response_format: { type: "json_object" } }
          : {}),
      max_completion_tokens: 900,
    },
  });
  const body = (await res.json().catch(() => null)) as {
    choices?: {
      message?: {
        content?: unknown;
        tool_calls?: { id?: unknown; function?: { name?: unknown; arguments?: unknown } }[];
      };
    }[];
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_cache_hit_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
  } | null;
  const message = body?.choices?.[0]?.message;
  const toolCalls: ToolCall[] = (message?.tool_calls ?? [])
    .map((tool, index) => ({
      id: typeof tool.id === "string" ? tool.id : `call_${index}`,
      name: typeof tool.function?.name === "string" ? tool.function.name : "",
      arguments: typeof tool.function?.arguments === "string" ? tool.function.arguments : "{}",
    }))
    .filter((tool) => tool.name);
  const content = message?.content;
  if (typeof content !== "string" && toolCalls.length === 0) throw new AppError(502, "ai.unavailable");
  const usage = body?.usage ?? {};
  return {
    content: typeof content === "string" ? content : "",
    toolCalls,
    inputTokens: usage.prompt_tokens ?? 0,
    cachedTokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0,
    outputTokens: usage.completion_tokens ?? 0,
  };
}

// Голос в текст: запись с телефона (m4a из Safari, webm из Chrome)
export async function transcribe(fetchImpl: Fetch, key: string, audio: Buffer, type: string, language: "ru" | "en" = "ru"): Promise<string> {
  const form = new FormData();
  const ext = type.includes("mp4") || type.includes("m4a") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `voice.${ext}`);
  form.append("model", VOICE_MODEL);
  // Язык речи — язык интерфейса человека: так точнее
  form.append("language", language);
  const res = await call(fetchImpl, `${PROVIDERS.openai.base}/audio/transcriptions`, key, {
    method: "POST",
    body: form,
    timeout: 60_000,
  });
  const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
  return typeof body?.text === "string" ? body.text.trim() : "";
}
