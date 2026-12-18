// Фото и файлы переписки. Лежат отдельно от сообщений: в сообщении — только
// id, имя и размеры, поэтому чат открывается так же быстро. Миниатюра и
// полный файл — разными адресами: полный загружается по нажатию. Файл видит
// только его хозяин. Хранится файл 30 дней, миниатюра — всегда
import { and, asc, eq, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { writeChat } from "./chat.js";
import type { Ctx } from "../../context.js";
import { chatFiles, chatMessages, type User } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";

// PDF — до 10 МБ. Телефон сжимает фото примерно до 300 КБ; предел — с запасом
const PDF_MAX = 10 * 1024 * 1024;
const PHOTO_MAX = 1_500_000;
const THUMB_MAX = 80_000;
const KEEP_DAYS = 30;
// Место под файлы одного человека: не хватает — уходят самые старые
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
  return writeChat(ctx.db, user.id, async (tx) => {
    // Квота проверяется только для новой записи. Удаление старых файлов
    // и вставка нового фиксируются вместе или вместе откатываются.
    const [row] = await tx
      .insert(chatFiles)
      .values({ id: input.id, userId: user.id, kind: input.kind, name: input.name, ...size, size: data.length, data, thumb })
      .onConflictDoNothing()
      .returning({ id: chatFiles.id, size: chatFiles.size });
    if (row) {
      await freeSpace({ ...ctx, db: tx }, user.id, data.length, QUOTA, row.id);
      return row;
    }
    const [mine] = await tx
      .select({ id: chatFiles.id, size: chatFiles.size })
      .from(chatFiles)
      .where(and(eq(chatFiles.id, input.id), eq(chatFiles.userId, user.id)));
    if (!mine) throw new AppError(404, "common.not_found");
    return mine;
  });
}

// Удалить сами файлы. Сообщение узнает об этом (file.gone) и приходит на
// устройства как обычное изменение переписки
async function dropFiles(ctx: Ctx, userId: number, ids: string[]) {
  if (!ids.length) return;
  await writeChat(ctx.db, userId, async (tx) => {
    await tx.update(chatFiles).set({ data: null }).where(and(eq(chatFiles.userId, userId), inArray(chatFiles.id, ids)));
    await tx
      .update(chatMessages)
      .set({ body: sql`jsonb_set(${chatMessages.body}, '{file,gone}', 'true')`, rev: sql`nextval('chat_rev')` })
      .where(and(eq(chatMessages.userId, userId), eq(chatMessages.who, "me"), inArray(sql`${chatMessages.body}->'file'->>'id'`, ids)));
  });
}

// Место под новый файл: удаляются самые старые, пока он не поместится
export async function freeSpace(ctx: Ctx, userId: number, incoming: number, quota = QUOTA, exclude?: string) {
  const files = await ctx.db
    .select({ id: chatFiles.id, size: chatFiles.size })
    .from(chatFiles)
    .where(and(eq(chatFiles.userId, userId), isNotNull(chatFiles.data), exclude ? ne(chatFiles.id, exclude) : undefined))
    .orderBy(asc(chatFiles.createdAt), asc(chatFiles.id));
  let extra = files.reduce((sum, file) => sum + file.size, incoming) - quota;
  const old: string[] = [];
  for (const file of files) {
    if (extra <= 0) break;
    old.push(file.id);
    extra -= file.size;
  }
  await dropFiles(ctx, userId, old);
}

// Файлы старше 30 дней: раз в час из worker
export async function cleanupFiles(ctx: Ctx, now = new Date()): Promise<number> {
  const old = await ctx.db
    .select({ id: chatFiles.id, userId: chatFiles.userId })
    .from(chatFiles)
    .where(and(isNotNull(chatFiles.data), lt(chatFiles.createdAt, new Date(now.getTime() - KEEP_DAYS * 86_400_000))))
    .limit(1000);
  for (const userId of new Set(old.map((file) => file.userId)))
    await dropFiles(ctx, userId, old.filter((file) => file.userId === userId).map((file) => file.id));
  return old.length;
}

export async function fileData(ctx: Ctx, user: User, id: string, part: "data" | "thumb") {
  const [row] = await ctx.db
    .select({ kind: chatFiles.kind, name: chatFiles.name, bytes: chatFiles[part] })
    .from(chatFiles)
    .where(and(eq(chatFiles.id, id), eq(chatFiles.userId, user.id)));
  if (row && !row.bytes && part === "data") throw new AppError(410, "files.expired");
  if (!row?.bytes) throw new AppError(404, "common.not_found");
  return { kind: row.kind, name: row.name, bytes: row.bytes };
}
