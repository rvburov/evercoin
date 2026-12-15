// Фото и файлы переписки. Лежат отдельно от сообщений: в сообщении — только
// id, имя и размеры, поэтому чат открывается так же быстро. Миниатюра и
// полный файл — разными адресами: полный загружается по нажатию. Файл видит
// только его хозяин
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Ctx } from "../../context.js";
import { chatFiles, type User } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";

// PDF — до 10 МБ. Телефон сжимает фото примерно до 300 КБ; предел — с запасом
const PDF_MAX = 10 * 1024 * 1024;
const PHOTO_MAX = 1_500_000;
const THUMB_MAX = 80_000;
// Место под файлы одного человека
const QUOTA = 1024 ** 3;
// Тело запроса: base64 на треть длиннее файла
export const FILE_BODY = Math.ceil(PDF_MAX * 1.4);

const Base64 = z.base64();

export const FileIn = z.discriminatedUnion("kind", [
  z.object({
  // id дает устройство: повтор после обрыва связи не заведет второй файл
  id: z.uuid(),
  kind: z.literal("photo"),
  name: z.string().trim().max(200).default(""),
  w: z.number().int().min(1).max(10_000),
  h: z.number().int().min(1).max(10_000),
  data: Base64.max(Math.ceil(PHOTO_MAX * 1.4)),
  thumb: Base64.max(Math.ceil(THUMB_MAX * 1.4)),
  }),
  z.object({
    id: z.uuid(),
    kind: z.literal("pdf"),
    name: z.string().trim().max(200).default(""),
    data: z.base64().max(Math.ceil(PDF_MAX * 1.4)),
  }),
]);

export const FileOut = z.object({ id: z.string(), size: z.number() });

// Что внутри, решают первые байты, а не слова устройства: телефон всегда
// присылает JPEG
const isJpeg = (data: Buffer) => data.length > 100 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;

export async function saveFile(ctx: Ctx, user: User, input: z.infer<typeof FileIn>): Promise<z.infer<typeof FileOut>> {
  const data = Buffer.from(input.data, "base64");
  const thumb = input.kind === "photo" ? Buffer.from(input.thumb, "base64") : null;
  const good = thumb
    ? isJpeg(data) && isJpeg(thumb) && data.length <= PHOTO_MAX && thumb.length <= THUMB_MAX
    : data.length <= PDF_MAX && data.subarray(0, 1024).includes("%PDF-");
  if (!good) throw new AppError(400, "files.unreadable");
  const size = input.kind === "photo" ? { w: input.w, h: input.h } : {};
  const [used] = await ctx.db
    .select({ bytes: sql<string>`coalesce(sum(${chatFiles.size}), 0)` })
    .from(chatFiles)
    .where(eq(chatFiles.userId, user.id));
  if (Number(used?.bytes ?? 0) + data.length > QUOTA) throw new AppError(409, "files.quota");
  const [row] = await ctx.db
    .insert(chatFiles)
    .values({ id: input.id, userId: user.id, kind: input.kind, name: input.name, ...size, size: data.length, data, thumb })
    .onConflictDoNothing()
    .returning({ id: chatFiles.id, size: chatFiles.size });
  if (row) return row;
  // Этот файл уже сохранен; чужой id — как несуществующий
  const [mine] = await ctx.db
    .select({ id: chatFiles.id, size: chatFiles.size })
    .from(chatFiles)
    .where(and(eq(chatFiles.id, input.id), eq(chatFiles.userId, user.id)));
  if (!mine) throw new AppError(404, "common.not_found");
  return mine;
}

export async function fileData(ctx: Ctx, user: User, id: string, part: "data" | "thumb") {
  const [row] = await ctx.db
    .select({ kind: chatFiles.kind, name: chatFiles.name, bytes: chatFiles[part] })
    .from(chatFiles)
    .where(and(eq(chatFiles.id, id), eq(chatFiles.userId, user.id)));
  if (!row?.bytes) throw new AppError(404, "common.not_found");
  return { kind: row.kind, name: row.name, bytes: row.bytes };
}
