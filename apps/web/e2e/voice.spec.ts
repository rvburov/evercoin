import { expect, test, type Page } from "@playwright/test";
import { bigBook, serveBook } from "./bigBook";

// У всех запросов здесь тестовые ответы: service worker их не перехватывает.
test.use({ serviceWorkers: "block" });

type MediaAction = "disconnect" | "auto-stop" | "error" | "inactive" | "no-stop-event" | "hold" | "release";

interface MediaControl {
  act(action: MediaAction): void;
  stats: { requests: number; starts: number; releasedTracks: number };
  uploads: number[];
}

declare global {
  interface Window {
    voiceTest: MediaControl;
  }
}

async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    const stats = { requests: 0, starts: 0, releasedTracks: 0 };
    const uploads: number[] = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (input, options) => {
      if (String(input).endsWith("/ai/transcribe") && options?.body instanceof Blob) uploads.push(options.body.size);
      return fetch(input, options);
    };
    let track: Track | undefined;
    let recorder: Recorder | undefined;
    let holdNext = false;
    let release: (() => void) | undefined;

    class Track extends EventTarget {
      readyState: MediaStreamTrackState = "live";
      muted = false;

      getSettings() { return { deviceId: "bluetooth-mic" }; }

      stop() {
        this.readyState = "ended";
        stats.releasedTracks += 1;
      }

      disconnect() {
        this.readyState = "ended";
        this.dispatchEvent(new Event("ended"));
      }
    }

    class Recorder extends EventTarget {
      static isTypeSupported(type: string) { return type === "audio/webm"; }

      state: RecordingState = "inactive";
      mimeType: string;
      omitStopEvent = false;
      ondataavailable: ((event: BlobEvent) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: (() => void) | null = null;

      constructor(_stream: unknown, options: MediaRecorderOptions) {
        super();
        this.mimeType = options.mimeType ?? "audio/webm";
        recorder = this;
      }

      start() {
        stats.starts += 1;
        this.state = "recording";
      }

      stop() {
        if (this.state === "inactive") throw new DOMException("Запись остановлена", "InvalidStateError");
        this.state = "inactive";
        if (this.omitStopEvent) return;
        queueMicrotask(() => {
          const data = new Blob([new Uint8Array(800)], { type: this.mimeType });
          const event = new Event("dataavailable") as BlobEvent;
          Object.defineProperty(event, "data", { value: data });
          this.ondataavailable?.(event);
          this.onstop?.();
        });
      }

      fail() {
        this.state = "inactive";
        this.onerror?.();
      }
    }

    const devices = new EventTarget();
    const getUserMedia = () => {
      stats.requests += 1;
      const input = new Track();
      track = input;
      const stream = { getAudioTracks: () => [input], getTracks: () => [input] };
      if (!holdNext) return Promise.resolve(stream);
      holdNext = false;
      return new Promise<typeof stream>((resolve) => { release = () => resolve(stream); });
    };
    Object.defineProperty(navigator, "mediaDevices", { value: Object.assign(devices, { getUserMedia }) });
    Object.defineProperty(window, "MediaRecorder", { value: Recorder });
    window.voiceTest = {
      stats,
      uploads,
      act(action) {
        if (action === "disconnect") track!.disconnect();
        if (action === "auto-stop") recorder!.stop();
        if (action === "error") recorder!.fail();
        if (action === "inactive") recorder!.state = "inactive";
        if (action === "no-stop-event") recorder!.omitStopEvent = true;
        if (action === "hold") holdNext = true;
        if (action === "release") release!();
      },
    };
  });
  return {
    act: (action: MediaAction) => page.evaluate((next) => window.voiceTest.act(next), action),
    stats: () => page.evaluate(() => window.voiceTest.stats),
  };
}

const phrase = "Запиши 300 рублей на обед";
const interrupted = "Запись прервалась. Попробуйте снова или напишите текстом";

async function openAssistant(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const media = await fakeMicrophone(page);
  await serveBook(page, { ...bigBook({ operations: 0 }), chat: [] });
  await page.route(/\/api\/v1\/ai$/, (route) => route.fulfill({
    json: {
      keys: [], source: "own", active: { provider: "openai", name: "ChatGPT", model: "gpt-5-mini" },
      voice: true, usage: { costMicro: 0, tokens: 0, requests: 0 }, admin: null,
    },
  }));
  const transcriptions: { type: string | undefined }[] = [];
  await page.route("**/api/v1/ai/transcribe", (route) => {
    const request = route.request();
    transcriptions.push({ type: request.headers()["content-type"] });
    return route.fulfill({ json: { text: phrase } });
  });
  const sent: string[] = [];
  await page.route("**/api/v1/books/*/assistant", (route) => {
    sent.push(route.request().postDataJSON().text);
    return route.fulfill({ json: { kind: "text", text: "Принято" } });
  });

  const aiReady = page.waitForResponse(/\/api\/v1\/ai$/);
  await page.goto("/");
  await aiReady;
  const toggle = page.getByRole("navigation", { name: "Основное меню" }).locator(".bottom-nav-assistant");
  await toggle.click();
  await expect(page.getByRole("textbox", { name: "Сообщение помощнику" })).toBeEnabled();
  const assertIdle = async () => {
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).not.toHaveClass(/\bis-rec\b/);
  };
  const start = async (number: number) => {
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveClass(/\bis-rec\b/);
    await expect.poll(async () => (await media.stats()).starts).toBe(number);
  };
  return { media, toggle, start, assertIdle, transcriptions, sent, errors };
}

test("Отключение микрофона сбрасывает запись, повторная запись отправляется один раз", async ({ page }) => {
  const { media, toggle, start, assertIdle, transcriptions, sent, errors } = await openAssistant(page);
  await start(1);
  await media.act("disconnect");
  await assertIdle();
  await expect(page.getByText(interrupted)).toBeVisible();
  expect(transcriptions).toHaveLength(0);

  await start(2);
  await toggle.click();
  await assertIdle();
  await expect(page.getByText("Принято", { exact: true })).toBeVisible();
  expect(transcriptions).toEqual([{ type: "audio/webm" }]);
  expect(await page.evaluate(() => window.voiceTest.uploads)).toEqual([800]);
  expect(sent).toEqual([phrase]);
  expect(errors).toEqual([]);
});

test("Самопроизвольная остановка, ошибка и неактивный рекордер освобождают микрофон", async ({ page }) => {
  const { media, toggle, start, assertIdle, transcriptions, errors } = await openAssistant(page);
  await start(1);
  await media.act("auto-stop");
  await assertIdle();

  await start(2);
  await media.act("error");
  await assertIdle();

  await start(3);
  await media.act("inactive");
  await toggle.click();
  await assertIdle();
  await expect.poll(async () => (await media.stats()).releasedTracks).toBe(3);
  expect(transcriptions).toHaveLength(0);

  await start(4);
  await page.getByRole("navigation", { name: "Основное меню" }).getByRole("button", { name: "Главная" }).click();
  await assertIdle();
  await expect.poll(async () => (await media.stats()).releasedTracks).toBe(4);
  await toggle.click();
  await expect(page.getByRole("textbox", { name: "Сообщение помощнику" })).toBeEnabled();
  expect((await media.stats()).starts).toBe(4);
  expect(errors).toEqual([]);
});

test("Отмена ожидающего микрофона и остановка без события позволяют начать снова", async ({ page }) => {
  const { media, toggle, start, assertIdle, transcriptions, errors } = await openAssistant(page);
  await media.act("hold");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await media.stats()).requests).toBe(1);
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await assertIdle();
  await media.act("release");
  await expect.poll(() => media.stats()).toEqual({ requests: 1, starts: 0, releasedTracks: 1 });

  await start(1);
  await media.act("no-stop-event");
  await toggle.click();
  await expect(page.getByText(interrupted)).toBeVisible();
  await expect.poll(async () => (await media.stats()).releasedTracks).toBe(2);

  await start(2);
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await assertIdle();
  await expect.poll(async () => (await media.stats()).releasedTracks).toBe(3);
  expect(transcriptions).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("Повторное нажатие во время распознавания сохраняет уже отправленную запись", async ({ page }) => {
  const { toggle, start, assertIdle, sent, errors } = await openAssistant(page);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/api/v1/ai/transcribe", async (route) => {
    await pending;
    await route.fulfill({ json: { text: phrase } });
  });
  await start(1);
  const requested = page.waitForRequest("**/api/v1/ai/transcribe");
  await toggle.click();
  await requested;
  await assertIdle();
  await toggle.click();
  await assertIdle();
  await expect(page.getByText("Распознаю предыдущую запись. Дождитесь ответа")).toBeVisible();
  finish();
  await expect(page.getByText("Принято", { exact: true })).toBeVisible();
  expect(sent).toEqual([phrase]);
  await start(2);
  await page.getByRole("button", { name: "Отмена", exact: true }).click();
  await assertIdle();
  expect(errors).toEqual([]);
});
