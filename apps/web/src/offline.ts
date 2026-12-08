// Копия книги на этом устройстве — для просмотра без сети. IndexedDB хранит
// Map как есть. Одна запись — последний вошедший; выход из аккаунта ее удаляет.
// Записи без сети нет (docs/ROADMAP.md, «Нужно решить», п. 1).
import type { ApiUser } from "./api";
import type { Snapshot } from "./server";

const DB_NAME = "evercoin";
const STORE = "offline";
const KEY = "book";
const VERSION = 1;
export const SESSION_KEY = "evercoin-signed-in";

// null — выход подтвержден, undefined — старое хранилище без отметки.
export function offlineUser(): number | null | undefined {
  try {
    const value = localStorage.getItem(SESSION_KEY);
    return value === null ? undefined : value === "" ? null : Number(value);
  } catch {
    return undefined;
  }
}

export function setOfflineUser(userId: number | null) {
  try {
    localStorage.setItem(SESSION_KEY, userId === null ? "" : String(userId));
  } catch {
    // В приватном режиме сверку сессии все равно делает API.
  }
}

export interface SavedBook {
  version: typeof VERSION;
  user: ApiUser;
  snap: Snapshot;
  savedAt: Date;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("нет IndexedDB"));
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
  active?: () => boolean,
): Promise<T | undefined> {
  const db = await openDb();
  try {
    if (active && !active()) return undefined;
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// Ошибки хранилища (приватный режим, нет места) не мешают работе с сервером
export function saveBook(user: ApiUser, snap: Snapshot, active: () => boolean): Promise<void> {
  const value: SavedBook = { version: VERSION, user, snap, savedAt: new Date() };
  return run("readwrite", (store) => store.put(value, KEY), () => {
    const owner = offlineUser();
    return active() && (owner === undefined || owner === user.id);
  }).then(
    () => undefined,
    () => undefined,
  );
}

export async function loadBook(): Promise<SavedBook | null> {
  try {
    const value = await run<SavedBook | undefined>("readonly", (store) => store.get(KEY));
    return value?.version === VERSION ? value : null;
  } catch {
    return null;
  }
}

export function clearBook(userId?: number): Promise<void> {
  return run("readwrite", (store) => {
    const request: IDBRequest<SavedBook | undefined> = store.get(KEY);
    request.onsuccess = () => {
      const owner = offlineUser();
      if (userId === undefined ? owner == null : owner !== userId && request.result?.user.id === userId) store.delete(KEY);
    };
    return request;
  }).then(
    () => undefined,
    () => undefined,
  );
}
