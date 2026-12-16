// Запись с телефона (AAC в MP4 у iPhone, Opus в WebM у остальных) → звук для
// моделей: 16 кГц, один канал. Файл лежит в памяти (/tmp — tmpfs) и удаляется
// сразу после чтения: записи голоса не храним.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RATE = 16_000;
// Дольше трех минут не распознаем: человек столько не ждет
export const MAX_SECONDS = 180;
const DECODE_MS = 20_000;

export class AudioError extends Error {
  constructor(readonly code: "unreadable" | "long") {
    super(code);
  }
}

export async function decodeAudio(audio: Buffer, ffmpeg = process.env.FFMPEG ?? "ffmpeg"): Promise<Float32Array> {
  const file = join(tmpdir(), `voice-${randomUUID()}`);
  try {
    await writeFile(file, audio, { mode: 0o600 });
    const samples = await run(ffmpeg, file);
    if (samples.length > MAX_SECONDS * RATE) throw new AudioError("long");
    return samples;
  } finally {
    await rm(file, { force: true });
  }
}

function run(ffmpeg: string, file: string): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      // Секунда сверх предела: так видно, что запись длиннее
      ["-v", "error", "-nostdin", "-protocol_whitelist", "file", "-i", file, "-map", "0:a:0", "-t", String(MAX_SECONDS + 1),
        "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_f32le", "-f", "f32le", "pipe:1"],
      { stdio: ["ignore", "pipe", "ignore"], timeout: DECODE_MS, killSignal: "SIGKILL" },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new AudioError("unreadable"));
      const bytes = Buffer.concat(chunks);
      const samples = new Float32Array(bytes.length >> 2);
      for (let i = 0; i < samples.length; i++) samples[i] = bytes.readFloatLE(i * 4);
      resolve(samples);
    });
  });
}
