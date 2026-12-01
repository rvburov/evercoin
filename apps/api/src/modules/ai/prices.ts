// Цены сервисов ИИ за 1 млн токенов, в долларах — по страницам цен на 01.12.2026:
// api-docs.deepseek.com/quick_start/pricing и developers.openai.com/api/docs/pricing.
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
};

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

function priceOf(provider: string, model: string): Price {
  const table = provider === "deepseek" ? DEEPSEEK : OPENAI;
  // Снимок модели с датой стоит как сама модель: gpt-6-luna-2026-10-01
  const base = Object.keys(table)
    .sort((a, b) => b.length - a.length)
    .find((name) => model === name || model.startsWith(`${name}-`));
  return base ? table[base]! : UNKNOWN;
}

// Стоимость запроса в микродолларах (1 $ = 1 000 000)
export function costMicro(
  provider: string,
  model: string,
  tokens: { input: number; cached: number; output: number },
  now = new Date(),
): number {
  const price = priceOf(provider, model);
  const factor = provider === "deepseek" && !deepseekPeak(now) ? 0.5 : 1;
  const fresh = Math.max(0, tokens.input - tokens.cached);
  return Math.ceil((fresh * price.input + tokens.cached * price.cached + tokens.output * price.output) * factor);
}
