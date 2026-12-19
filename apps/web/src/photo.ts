// Файл для помощника: фото или PDF. PDF уходит как есть, фото телефон сам уменьшает снимок перед отправкой. Из
// 4–12 МБ остается примерно 300 КБ — текст чека читается, а место съемки
// и прочее из файла не уходит: в новую картинку попадают только точки
import { ApiError } from "./api";
import { newId, type ChatFile } from "./data";
import { language, t } from "./i18n";

export interface Attachment {
  file: ChatFile;
  // JPEG или PDF в base64
  data: string;
}
export interface Photo extends Attachment {
  thumb: string;
  // Миниатюра картинкой: видна до отправки и сразу в чате, без загрузки
  preview: string;
}

// Точек в полном фото и предел стороны: длинный снимок экрана остается
// читаемым, обычный — около 1200 × 1600
const AREA = 2_000_000;
const SIDE = 3200;
const FULL_BYTES = 380_000;
const THUMB_BYTES = 60_000;
const PDF_BYTES = 10 * 1024 * 1024;

const unreadable = () => new ApiError(400, "files.unreadable", t("assistant.file.unreadable"));

async function decode(source: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw unreadable();
    return image;
  } catch {
    // Не картинка или формат, который браузер не открывает
    throw unreadable();
  } finally {
    URL.revokeObjectURL(url);
  }
}

// JPEG нужного размера: качество снижается, пока файл не станет легким
function draw(image: HTMLImageElement, scale: number, limit: number): { w: number; h: number; url: string } {
  const w = Math.max(1, Math.round(image.naturalWidth * scale));
  const h = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const brush = canvas.getContext("2d");
  if (!brush) throw unreadable();
  // Прозрачное — белым: в JPEG оно стало бы черным
  brush.fillStyle = "#fff";
  brush.fillRect(0, 0, w, h);
  brush.drawImage(image, 0, 0, w, h);
  let url = "";
  for (const quality of [0.82, 0.7, 0.58, 0.45]) {
    url = canvas.toDataURL("image/jpeg", quality);
    if (url.length * 0.75 <= limit) break;
  }
  // Память большого холста Safari освобождает только так
  canvas.width = canvas.height = 0;
  if (!url.startsWith("data:image/jpeg")) throw unreadable();
  return { w, h, url };
}

export function photoScale(w: number, h: number): { full: number; thumb: number } {
  return {
    full: Math.min(1, Math.sqrt(AREA / (w * h)), SIDE / Math.max(w, h)),
    thumb: Math.min(1, 420 / Math.min(w, h), 800 / Math.max(w, h)),
  };
}

// PDF телефон присылает с типом, а «Файлы» — иногда только с именем
export const isPdf = (file: { type: string; name: string }) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

export function fileSize(bytes: number): string {
  const megabytes = bytes / 1024 / 1024;
  return megabytes >= 1
    ? t("assistant.file.megabytes", { size: megabytes.toLocaleString(language() === "en" ? "en-US" : "ru-RU", { maximumFractionDigits: 1 }) })
    : t("assistant.file.kilobytes", { size: Math.max(1, Math.round(bytes / 1024)) });
}

async function readPdf(source: File): Promise<Attachment> {
  if (source.size > PDF_BYTES) throw new ApiError(400, "files.big", t("assistant.file.big"));
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(unreadable());
    reader.readAsDataURL(source);
  });
  return { file: { id: newId(), kind: "pdf", name: source.name.slice(0, 200), size: source.size }, data: base64(url) };
}

export const readAttachment = (source: File): Promise<Attachment | Photo> => (isPdf(source) ? readPdf(source) : readPhoto(source));
export const isPhoto = (chosen: Attachment): chosen is Photo => chosen.file.kind === "photo";

const base64 = (url: string) => url.slice(url.indexOf(",") + 1);

export async function readPhoto(source: File): Promise<Photo> {
  const image = await decode(source);
  const scale = photoScale(image.naturalWidth, image.naturalHeight);
  const full = draw(image, scale.full, FULL_BYTES);
  const thumb = draw(image, scale.thumb, THUMB_BYTES);
  const data = base64(full.url);
  return {
    file: { id: newId(), kind: "photo", name: source.name.slice(0, 200), size: Math.round(data.length * 0.75), w: full.w, h: full.h },
    data,
    thumb: base64(thumb.url),
    preview: thumb.url,
  };
}

// Недавние снимки показываем сразу. Старые уже есть на сервере, не
// храним их все в памяти до закрытия приложения.
const fresh = new Map<string, string>();
export function keepPreview(photo: Photo) {
  fresh.set(photo.file.id, photo.preview);
  if (fresh.size > 12) fresh.delete(fresh.keys().next().value!);
}
export const thumbUrl = (file: ChatFile) => fresh.get(file.id) ?? file.src ?? `/api/v1/me/chat/files/${file.id}/thumb`;
export const fullUrl = (file: ChatFile) => file.src ?? `/api/v1/me/chat/files/${file.id}`;
