// Запуск: сначала порт, потом модели (около 8 с) — до них /health отвечает 503.
import { decodeAudio } from "./audio.js";
import { loadModels, type Recognize } from "./models.js";
import { createSpeechServer } from "./server.js";

let ready: Recognize | null = null;
const log = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
const server = createSpeechServer({ decode: (audio) => decodeAudio(audio), recognize: () => ready, log });
server.listen(Number(process.env.PORT ?? 3100), "0.0.0.0");

for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => server.close(() => process.exit(0)));

const started = Date.now();
ready = await loadModels(process.env.MODELS_DIR ?? "/models");
log(`модели загружены за ${Date.now() - started} мс`);
