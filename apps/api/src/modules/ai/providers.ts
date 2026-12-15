// Сервисы ИИ помощника. DeepSeek, ChatGPT и Gemini говорят на API в формате
// OpenAI: /models, /chat/completions; Claude — через SDK Anthropic (claude.ts).
// Адреса зашиты в коде: свой адрес сервиса пользователь не задает — сервер не ходит
// по чужим адресам (защита от запросов во внутреннюю сеть)
import type { Fetch } from "../../lib/passwords.js";
import { AppError } from "../../lib/errors.js";
import { CLAUDE_BASE, claudeChat, claudeModels } from "./claude.js";

export const PROVIDER_IDS = ["deepseek", "openai", "anthropic", "google"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDERS: Record<ProviderId, { name: string; base: string; model: string; json: boolean }> = {
  // api-docs.deepseek.com: deepseek-flash — быстрая и дешевая, deepseek-v4-pro — умнее
  deepseek: { name: "DeepSeek", base: "https://api.deepseek.com", model: "deepseek-flash", json: true },
  // developers.openai.com: gpt-6-luna — самая дешевая из неустаревших на 01.12.2026
  openai: { name: "ChatGPT", base: "https://api.openai.com/v1", model: "gpt-6-luna", json: true },
  // platform.claude.com: claude-opus-5-5 — основная модель; дешевле всех claude-haiku-5-5
  anthropic: { name: "Claude", base: CLAUDE_BASE, model: "claude-opus-5-5", json: false },
  // aistudio.google.com/docs/openai: gemini-3.8-flash — быстрая с вызовом инструментов
  google: { name: "Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.8-flash", json: false },
};

export const isProvider = (value: string): value is ProviderId => value in PROVIDERS;

// Распознавание речи — только у OpenAI (у DeepSeek в API его нет)
export const VOICE_MODEL = "gpt-4o-mini-transcribe";

// Модели для чата: без картинок, звука, эмбеддингов и модерации
const NOT_CHAT = /embed|whisper|tts|transcribe|audio|realtime|image|dall-e|moderation|search|vision|sora|davinci|babbage/i;
// У Gemini еще открытые модели, живой голос, видео, музыка и роботы
const NOT_CHAT_GOOGLE = /gemma|aqa|live|robotics|veo|imagen|lyria|genie|omni|banana|decision|translate|computer-use|learnlm/i;

// Вызов инструмента моделью: имя и аргументы JSON-строкой (формат OpenAI)
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

// raw — ответ модели в формате ее сервиса: Claude ждет его обратно без изменений
// images — фото к сообщению человека: JPEG в base64
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string; images?: string[] }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: "tool"; toolCallId: string; content: string };

// Описание инструмента для модели: JSON Schema аргументов
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// inputTokens — весь вход, вместе с прочитанным из кэша (cachedTokens)
// и записанным в кэш (writtenTokens, у Claude он дороже обычного)
export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  inputTokens: number;
  cachedTokens: number;
  writtenTokens: number;
  outputTokens: number;
  model?: string;
  raw?: unknown;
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
  if (message.role === "user" && message.images?.length)
    return {
      role: "user",
      content: [
        { type: "text", text: message.content },
        ...message.images.map((data) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${data}` } })),
      ],
    };
  return { role: message.role, content: message.content };
}

// Видит ли модель фото. У DeepSeek картинки понимает flash, pro — нет
// (api-docs.deepseek.com, 15.12.2026); остальные сервисы — все модели чата
export const seesPhotos = (provider: ProviderId, model: string) => !(provider === "deepseek" && /pro/i.test(model));

async function call(
  fetchImpl: Fetch,
  url: string,
  key: string,
  init: { method: string; body?: FormData; json?: unknown; timeout: number; headers?: Record<string, string>; badKey400?: boolean; photo?: boolean },
) {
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
  // Google на неверный ключ отвечает 400
  if (res.status === 400 && init.badKey400) throw new AppError(400, "ai.key_rejected");
  // Запрос с фото модель не приняла
  if (res.status === 400 && init.photo) throw new AppError(400, "ai.no_photo");
  if (!res.ok) throw new AppError(502, "ai.unavailable");
  return res;
}

// Проверка ключа и список моделей для выбора
export async function listModels(fetchImpl: Fetch, provider: ProviderId, key: string): Promise<string[]> {
  if (provider === "anthropic") return claudeModels(fetchImpl, key);
  const google = provider === "google";
  const res = await call(fetchImpl, `${PROVIDERS[provider].base}/models`, key, { method: "GET", timeout: 10_000, badKey400: google });
  const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
  const ids = (body?.data ?? [])
    .map((model) => model.id)
    .filter((id): id is string => typeof id === "string")
    // Gemini отдает имена вида models/gemini-3.8-flash, а в запросах ждет без models/
    .map((id) => id.replace(/^models\//, ""));
  return [...new Set(ids.filter((id) => !NOT_CHAT.test(id) && !(google && NOT_CHAT_GOOGLE.test(id))))].sort();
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
  // Длинный ответ — список операций из файла
  limits: { output: number; timeout: number } = { output: 900, timeout: 45_000 },
): Promise<ChatResult> {
  if (provider === "anthropic") return claudeChat(fetchImpl, key, model, messages, tools);
  const res = await call(fetchImpl, `${PROVIDERS[provider].base}/chat/completions`, key, {
    method: "POST",
    timeout: limits.timeout,
    photo: messages.some((message) => message.role === "user" && message.images?.length),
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
      // Gemini 3 рассуждает всегда, и рассуждения могут входить в предел — даем запас
      ...(provider === "google" ? { max_tokens: Math.max(8192, limits.output * 3) } : { max_completion_tokens: limits.output }),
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
      total_tokens?: number;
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
  const input = usage.prompt_tokens ?? 0;
  const output = usage.completion_tokens ?? 0;
  // Рассуждения Gemini оплачиваются как ответ, но в completion_tokens могут
  // не входить — тогда они видны только в total_tokens
  const thoughts = Math.max(0, (usage.total_tokens ?? 0) - input - output);
  return {
    content: typeof content === "string" ? content : "",
    toolCalls,
    inputTokens: input,
    cachedTokens: usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0,
    writtenTokens: 0,
    outputTokens: output + thoughts,
  };
}

// Голос в текст: запись с телефона (m4a из Safari, webm из Chrome)
export async function transcribe(fetchImpl: Fetch, key: string, audio: Buffer, type: string, language: "ru" | "en" = "ru") {
  const form = new FormData();
  const ext = type.includes("mp4") || type.includes("m4a") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
  form.append("file", new Blob([new Uint8Array(audio)], { type }), `voice.${ext}`);
  form.append("model", VOICE_MODEL);
  form.append("response_format", "json");
  // Язык речи — язык интерфейса человека: так точнее
  form.append("language", language);
  const res = await call(fetchImpl, `${PROVIDERS.openai.base}/audio/transcriptions`, key, {
    method: "POST",
    body: form,
    timeout: 60_000,
  });
  const body = (await res.json().catch(() => null)) as {
    text?: unknown;
    usage?: { type?: unknown; seconds?: unknown; input_tokens?: unknown; output_tokens?: unknown };
  } | null;
  const usage = body?.usage;
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (usage?.type === "duration" && typeof usage.seconds === "number" && Number.isFinite(usage.seconds) && usage.seconds >= 0) {
    return { text, seconds: Math.max(1, Math.ceil(usage.seconds)) };
  }
  if (usage?.type === "tokens" && typeof usage.input_tokens === "number" && typeof usage.output_tokens === "number" &&
      Number.isSafeInteger(usage.input_tokens) && usage.input_tokens >= 0 &&
      Number.isSafeInteger(usage.output_tokens) && usage.output_tokens >= 0) {
    return { text, input: usage.input_tokens, output: usage.output_tokens };
  }
  return { text };
}
