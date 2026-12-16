// Сервис распознавания: POST /transcribe — запись голоса, ответ — текст.
// Виден только серверу API (сеть speech без выхода наружу). Модели общие,
// поэтому записи идут по одной; очередь короткая — лишним сразу отказ.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AudioError } from "./audio.js";
import type { Recognize } from "./models.js";

export const AUDIO_LIMIT = 5 * 1024 * 1024;
const QUEUE = 6;

interface Options {
  decode: (audio: Buffer) => Promise<Float32Array>;
  // null — модели еще загружаются
  recognize: () => Recognize | null;
  log?: (line: string) => void;
}

export function createSpeechServer({ decode, recognize, log = () => undefined }: Options): Server {
  let last: Promise<unknown> = Promise.resolve();
  let waiting = 0;

  async function transcribe(req: IncomingMessage, res: ServerResponse, check: boolean) {
    const run = recognize();
    if (!run) return reply(res, 503, { error: "loading" });
    if (waiting >= QUEUE) {
      req.resume();
      return reply(res, 503, { error: "busy" });
    }
    waiting += 1;
    // Человек отменил или не дождался: очередь идет дальше без него
    let gone = false;
    res.on("close", () => { gone = !res.writableFinished; });
    try {
      const audio = await bodyOf(req);
      if (!audio) return reply(res, 413, { error: "large" });
      const turn = last.then(async () => {
        if (gone) return null;
        const started = Date.now();
        const samples = await decode(audio);
        const heard = await run(samples, check);
        // В журнал — только длительность: слова человека туда не попадают
        log(`запись ${(samples.length / 16_000).toFixed(1)} с, распознана за ${Date.now() - started} мс`);
        return heard;
      });
      last = turn.catch(() => undefined);
      const heard = await turn;
      if (heard) reply(res, 200, heard);
    } catch (error) {
      if (error instanceof AudioError) return reply(res, 422, { error: error.code });
      log(`ошибка: ${error instanceof Error ? error.message : String(error)}`);
      reply(res, 500, { error: "failed" });
    } finally {
      waiting -= 1;
    }
  }

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://speech");
    if (req.method === "GET" && url.pathname === "/health") return reply(res, recognize() ? 200 : 503, { ready: Boolean(recognize()) });
    if (req.method === "POST" && url.pathname === "/transcribe") return void transcribe(req, res, url.searchParams.get("check") !== "0");
    return reply(res, 404, { error: "not_found" });
  });
}

function reply(res: ServerResponse, status: number, body: object) {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
}

async function bodyOf(req: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Лишнее дочитываем, но не храним: иначе ответ не дойдет
    if (size <= AUDIO_LIMIT) chunks.push(chunk);
  }
  return size <= AUDIO_LIMIT ? Buffer.concat(chunks) : null;
}
