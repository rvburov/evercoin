// Цены сервисов ИИ за 1 млн токенов, в долларах — по страницам цен на 02.12.2026:
// api-docs.deepseek.com/quick_start/pricing, developers.openai.com/api/docs/pricing,
// platform.claude.com/docs/en/about-claude/pricing и aistudio.google.com/docs/pricing.
// Расход в приложении — оценка, точный счет — в кабинете сервиса
interface Price {
  input: number;
  cached: number;
  output: number;
}

// DeepSeek — цены часов пик; в остальное время вдвое дешевле
const DEEPSEEK: Record<string, Price> = {
  "deepseek-flash": { input: 0.3, cached: 0.006, output: 1.2 },
  "deepseek-v4-flash": { input: 0.3, cached: 0.006, output: 1.2 },
  "deepseek-v4-pro": { input: 1.32, cached: 0.044, output: 3.96 },
};

const OPENAI: Record<string, Price> = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
  "gpt-5.4-nano": { input: 0.2, cached: 0.02, output: 1.25 },
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
  "gpt-5-nano": { input: 0.05, cached: 0.005, output: 0.4 },
  "gpt-5-mini": { input: 0.25, cached: 0.025, output: 2 },
  "gpt-4.1-mini": { input: 0.4, cached: 0.1, output: 1.6 },
  "gpt-4o-mini": { input: 0.15, cached: 0.075, output: 0.6 },
  "gpt-4o-mini-transcribe": { input: 1.25, cached: 1.25, output: 5 },
};

// Claude: запись в кэш на 5 минут — в 1,25 раза дороже обычного входа
const ANTHROPIC: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, cached: 0.2, output: 40 },
  "claude-mythos-5-2": { input: 8, cached: 0.2, output: 40 },
  "claude-fable-5-1": { input: 10, cached: 0.25, output: 50 },
  "claude-mythos-5-1": { input: 10, cached: 0.25, output: 50 },
  "claude-fable-5": { input: 10, cached: 1, output: 50 },
  "claude-mythos-5": { input: 10, cached: 1, output: 50 },
  "claude-opus-5-5": { input: 4, cached: 0.2, output: 20 },
  "claude-opus-5": { input: 5, cached: 0.5, output: 25 },
  "claude-opus-4-8": { input: 5, cached: 0.5, output: 25 },
  "claude-opus-4-7": { input: 5, cached: 0.5, output: 25 },
  "claude-opus-4-6": { input: 5, cached: 0.5, output: 25 },
  "claude-opus-4-5": { input: 5, cached: 0.5, output: 25 },
  "claude-sonnet-5-5": { input: 2, cached: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cached: 0.2, output: 10 },
  "claude-sonnet-4-6": { input: 3, cached: 0.3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, cached: 0.01, output: 0.5 },
  "claude-haiku-4-5": { input: 1, cached: 0.1, output: 5 },
};
const CACHE_WRITE = 1.25;
// Haiku 5.5 с запросом длиннее 100 000 токенов — впятеро дороже
const HAIKU_LONG = 100_000;

const GOOGLE: Record<string, Price> = {
  "gemini-4-carbon": { input: 4, cached: 0.2, output: 20 },
  "gemini-4-argon": { input: 4, cached: 0.2, output: 20 },
  "gemini-4-neon": { input: 3, cached: 0.15, output: 15 },
  "gemini-4-hydrogen": { input: 1.5, cached: 0.075, output: 7.5 },
  "gemini-3.8-flash": { input: 0.75, cached: 0.075, output: 3.75 },
  "gemini-3.6-flash": { input: 0.75, cached: 0.075, output: 3.75 },
  "gemini-3.5-flash-lite": { input: 0.3, cached: 0.03, output: 2.5 },
  "gemini-3.1-flash-lite": { input: 0.25, cached: 0.025, output: 1.5 },
  "gemini-3.1-pro-preview": { input: 2, cached: 0.2, output: 12 },
  "gemini-3-flash-preview": { input: 0.5, cached: 0.05, output: 3 },
  "gemini-2.5-flash-lite": { input: 0.1, cached: 0.01, output: 0.4 },
};
// С 01.01.2027 Google поднимает цены 3.6 и 3.8 Flash вдвое
const GOOGLE_2027: Record<string, Price> = {
  "gemini-3.8-flash": { input: 1.5, cached: 0.15, output: 7.5 },
  "gemini-3.6-flash": { input: 1.5, cached: 0.15, output: 7.5 },
};
const GOOGLE_RISE = Date.UTC(2027, 0, 1);

// Неизвестная модель — считаем дорогой, чтобы лимит не пробили незаметно
const UNKNOWN: Price = { input: 2, cached: 0.5, output: 8 };

// Голос: 0,003 $ за минуту
export const VOICE_MICRO_PER_SECOND = 50;

// Часы пик DeepSeek: 01:00–04:00 и 06:00–10:00 UTC, понедельник — пятница
export function deepseekPeak(now: Date): boolean {
  const day = now.getUTCDay();
  const hour = now.getUTCHours();
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

// Снимок модели с датой стоит как сама модель: gpt-6-luna-2026-10-01
function find(table: Record<string, Price>, model: string): Price | undefined {
  const base = Object.keys(table)
    .sort((a, b) => b.length - a.length)
    .find((name) => model === name || model.startsWith(`${name}-`));
  return base ? table[base] : undefined;
}

function priceOf(provider: string, model: string, now: Date): Price {
  if (provider === "google") return (now.getTime() >= GOOGLE_RISE ? find(GOOGLE_2027, model) : undefined) ?? find(GOOGLE, model) ?? UNKNOWN;
  const table = provider === "deepseek" ? DEEPSEEK : provider === "anthropic" ? ANTHROPIC : OPENAI;
  return find(table, model) ?? UNKNOWN;
}

// Стоимость запроса в микродолларах (1 $ = 1 000 000). input — весь вход,
// вместе с прочитанным из кэша (cached) и записанным в кэш (written)
export function costMicro(
  provider: string,
  model: string,
  tokens: { input: number; cached: number; output: number; written?: number },
  now = new Date(),
): number {
  const price = priceOf(provider, model, now);
  const written = tokens.written ?? 0;
  let factor = provider === "deepseek" && !deepseekPeak(now) ? 0.5 : 1;
  if (provider === "anthropic" && model.startsWith("claude-haiku-5-5") && tokens.input > HAIKU_LONG) factor = 5;
  const fresh = Math.max(0, tokens.input - tokens.cached - written);
  return Math.ceil(
    (fresh * price.input + written * price.input * CACHE_WRITE + tokens.cached * price.cached + tokens.output * price.output) * factor,
  );
}
