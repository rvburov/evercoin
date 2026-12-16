// Свое распознавание голоса (apps/speech): две модели на этом же сервере.
// Запись никуда не уходит и не хранится. Сервис не ответил — голос распознает
// ChatGPT, если есть его ключ, иначе следующую запись слушает браузер.
import type { Ctx } from "../../context.js";
import { AppError } from "../../lib/errors.js";

export interface Heard {
  text: string;
  second?: string;
}

const WAIT_MS = 80_000;
const HEALTH_MS = 1_500;
const HEALTH_KEEP = 10_000;

const health = new WeakMap<object, { at: number; ready: Promise<boolean> }>();

// Готов ли сервис: ответ помним 10 с — экраны спрашивают состояние часто
export function speechReady(ctx: Ctx): Promise<boolean> {
  const url = ctx.config.speechUrl;
  if (!url) return Promise.resolve(false);
  const known = health.get(ctx.config);
  if (known && Date.now() - known.at < HEALTH_KEEP) return known.ready;
  const ready = ctx.fetch(`${url}/health`, { signal: AbortSignal.timeout(HEALTH_MS) }).then((res) => res.ok, () => false);
  health.set(ctx.config, { at: Date.now(), ready });
  return ready;
}

// null — сервиса нет или он не справился: решает вызывающий
export async function hear(ctx: Ctx, audio: Buffer, check: boolean): Promise<Heard | null> {
  const url = ctx.config.speechUrl;
  if (!url) return null;
  let problem: string;
  try {
    const res = await ctx.fetch(`${url}/transcribe?check=${check ? 1 : 0}`, {
      method: "POST",
      body: new Uint8Array(audio),
      headers: { "content-type": "application/octet-stream" },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = (await res.json().catch(() => null)) as { text?: unknown; second?: unknown; error?: unknown } | null;
    if (res.ok && typeof body?.text === "string")
      return { text: body.text.trim(), ...(typeof body.second === "string" && body.second.trim() ? { second: body.second.trim() } : {}) };
    // Дело в самой записи: другой сервис не поможет
    if (res.status === 422) throw new AppError(400, body?.error === "long" ? "ai.audio_long" : "ai.audio");
    problem = `ответ ${res.status}`;
  } catch (error) {
    if (error instanceof AppError) throw error;
    problem = error instanceof Error ? error.name : "ошибка";
  }
  ctx.warn(`распознавание голоса не ответило: ${problem}`);
  return null;
}
