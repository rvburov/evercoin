// Копия книги на этом устройстве — для просмотра без сети. IndexedDB хранит
// Map как есть. Одна запись — последний вошедший; выход из аккаунта ее удаляет.
// Записи без сети нет (docs/ROADMAP.md, «Нужно решить», п. 1).
import type { ApiUser } from "./api";
import type { Snapshot } from "./server";

const DB_NAME = "evercoin";
const STORE = "offline";
const KEY = "book";
const VERSION = 1;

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

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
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
export function saveBook(user: ApiUser, snap: Snapshot): Promise<void> {
  const value: SavedBook = { version: VERSION, user, snap, savedAt: new Date() };
  return run("readwrite", (store) => store.put(value, KEY)).then(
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

export function clearBook(): Promise<void> {
  return run("readwrite", (store) => store.delete(KEY)).then(
    () => undefined,
    () => undefined,
  );
}
