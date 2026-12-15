// Текст PDF: страницы → строки. Разбирает отдельный поток с пределом памяти
// и времени: испорченный или огромный файл не остановит сервер. Файл никуда
// не отправляется — дальше идет только текст, номера счетов и карт в нем
// скрыты до последних цифр
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError } from "../../lib/errors.js";

const PAGES_MAX = 60;
const TEXT_MAX = 150_000;
const WAIT = 30_000;

// Куски текста одной высоты — одна строка таблицы, слева направо
const CODE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const { getDocumentProxy } = await import(workerData.lib);
  const pdf = await getDocumentProxy(workerData.bytes, { isEvalSupported: false });
  if (pdf.numPages > workerData.pages) return parentPort.postMessage({ error: "long" });
  const lines = [];
  let size = 0;
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    const rows = [];
    for (const item of items) {
      if (typeof item.str !== "string" || !item.str.trim()) continue;
      const x = item.transform[4], y = item.transform[5];
      let row = rows.find((entry) => Math.abs(entry.y - y) < 3);
      if (!row) rows.push((row = { y, parts: [] }));
      row.parts.push({ x, end: x + (item.width || 0), text: item.str });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      row.parts.sort((a, b) => a.x - b.x);
      let line = "", end = null;
      for (const part of row.parts) {
        // Ячейки таблицы отделяет «|», слова одной ячейки — пробел
        line += end === null ? "" : part.x - end > 8 ? " | " : part.x - end > 0.8 ? " " : "";
        line += part.text;
        end = part.end;
      }
      line = line.replace(/\\s+/g, " ").trim();
      size += line.length;
      if (line) lines.push(line);
    }
    page.cleanup();
    if (size > workerData.max) return parentPort.postMessage({ error: "long" });
  }
  parentPort.postMessage({ lines });
})().catch((error) => parentPort.postMessage({ error: error && error.name === "PasswordException" ? "password" : "broken" }));
`;

const ERRORS = { long: "files.long", password: "files.password", broken: "files.unreadable" } as const;

// Номер счета, карты или телефона — только последние цифры. Суммы и даты
// короче или с другими разделителями
export function hideNumbers(line: string): string {
  return line
    .replace(/(?<!\d)\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}(?:[ -]?\d{1,4})?(?!\d)/g, (found) => `*${found.replace(/\D/g, "").slice(-4)}`)
    .replace(/(?<!\d)\d{4}[ -]?(?:\d{2})?[*•·xXхХ][ *•·xXхХ-]*(\d{4})(?!\d)/g, "*$1")
    .replace(/\+\d[\d ()-]{8,16}\d/g, (found) => `*${found.replace(/\D/g, "").slice(-4)}`)
    .replace(/(?<!\d|\d[.,])\d{11,}(?!\d|[.,]\d)/g, (found) => `*${found.slice(-4)}`);
}

export async function pdfLines(bytes: Buffer): Promise<string[]> {
  const lib = pathToFileURL(createRequire(import.meta.url).resolve("unpdf")).href;
  const worker = new Worker(CODE, {
    eval: true,
    env: {},
    // Ключи запуска самого сервера сюда не переходят
    execArgv: [],
    workerData: { lib, bytes: new Uint8Array(bytes), pages: PAGES_MAX, max: TEXT_MAX },
    resourceLimits: { maxOldGenerationSizeMb: 256 },
    // Предупреждения библиотеки о шрифтах в журнал не пишем
    stdout: true,
    stderr: true,
  });
  try {
    const result = await new Promise<{ lines?: string[]; error?: keyof typeof ERRORS }>((resolve) => {
      const timer = setTimeout(() => resolve({ error: "broken" }), WAIT);
      const finish = (value: { lines?: string[]; error?: keyof typeof ERRORS }) => {
        clearTimeout(timer);
        resolve(value);
      };
      worker.once("message", finish);
      worker.once("error", () => finish({ error: "broken" }));
      worker.once("exit", () => finish({ error: "broken" }));
    });
    if (!result.lines) throw new AppError(400, ERRORS[result.error ?? "broken"]);
    // Снимок страницы без текста
    if (result.lines.join("").replace(/\P{L}/gu, "").length < 20) throw new AppError(400, "files.scan");
    return result.lines.map(hideNumbers);
  } finally {
    void worker.terminate();
  }
}
