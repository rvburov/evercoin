// Какой экран открыть по нажатию на уведомление. Три пути, потому что
// на iPhone ни один не надежен сам по себе: адрес /?open=assistant (приложение
// было закрыто), сообщение от service worker (было открыто) и запись, которую
// он оставил в кэше (сообщение не дошло до спящего приложения).
export type OpenTarget = "assistant";

// Старше этого нажатие уже не про сейчас
const FRESH_MS = 2 * 60_000;
const CACHE = "open-from";
const KEY = "/open-from";

export const targetOf = (value: unknown): OpenTarget | null => (value === "assistant" ? value : null);

// Запись service worker: свежая — экран, старая или чужая — ничего
export function savedTarget(raw: unknown, now: number): OpenTarget | null {
  if (!raw || typeof raw !== "object") return null;
  const { open, at } = raw as { open?: unknown; at?: unknown };
  return typeof at === "number" && now - at >= 0 && now - at < FRESH_MS ? targetOf(open) : null;
}

let pending: OpenTarget | null = null;
let listener: ((target: OpenTarget) => void) | null = null;

function arrived(target: OpenTarget | null) {
  if (!target) return;
  if (listener) listener(target);
  else pending = target;
}

async function readSaved() {
  if (!("caches" in window)) return;
  try {
    const cache = await caches.open(CACHE);
    const found = await cache.match(KEY);
    if (!found) return;
    // Одно нажатие — один переход
    await cache.delete(KEY);
    arrived(savedTarget(await found.json(), Date.now()));
  } catch {
    // Кэш недоступен: остаются адрес и сообщение
  }
}

export function startOpenFrom() {
  const query = new URLSearchParams(location.search);
  const open = query.get("open");
  if (open !== null) {
    arrived(targetOf(open));
    // Обновление страницы не должно снова уводить в чат
    query.delete("open");
    const rest = query.toString();
    history.replaceState(null, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
  }
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data as { type?: unknown; open?: unknown } | null;
    if (data?.type !== "open") return;
    arrived(targetOf(data.open));
    if ("caches" in window) void caches.delete(CACHE).catch(() => undefined);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void readSaved();
  });
  void readSaved();
}

// Приложение готово показать экран. Нажатие до входа ждет здесь
export function onOpenFrom(next: (target: OpenTarget) => void): () => void {
  listener = next;
  if (pending) {
    const target = pending;
    pending = null;
    next(target);
  }
  return () => {
    if (listener === next) listener = null;
  };
}
