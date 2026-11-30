// Приложение на экране телефона: service worker, кнопка «Установить»
// и уведомления на этом устройстве (Web Push). В макете ничего этого нет.
import { useSyncExternalStore } from "react";
import { api } from "./api";

const MOCKUP = import.meta.env.MODE === "mockup";
// Чья подписка на этом устройстве: после входа другого человека она снимается
const PUSH_USER = "evercoin-push-user";

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export function startPwa() {
  if (MOCKUP) return;
  // Браузер готов установить сайт: кнопка «Установить» покажет его окно
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    changed();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    changed();
  });
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }
}

// Открыто с иконки на экране, без адресной строки
export const isStandalone = () =>
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true;

export const isIos = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useCanInstall(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => deferred !== null,
    () => false,
  );
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = deferred;
  if (!event) return "unavailable";
  deferred = null;
  changed();
  await event.prompt();
  return (await event.userChoice).outcome;
}

// ---------- уведомления ----------

// install — iPhone и iPad: уведомления приходят только в приложение на экране «Домой»
export type PushState = "unsupported" | "install" | "denied" | "off" | "on";

const pushSupported = () =>
  !MOCKUP && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? "install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  if (Notification.permission !== "granted") return "off";
  return (await currentSubscription()) ? "on" : "off";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function sameKey(subscription: PushSubscription, key: Uint8Array): boolean {
  const own = subscription.options.applicationServerKey;
  if (!own) return false;
  const bytes = new Uint8Array(own);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

async function register(subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  await api.put("/me/push/subscription", { endpoint, keys });
}

// Подписка этого браузера с ключом сервера. Ключ сменился — подписка заново
async function ensureSubscription(): Promise<PushSubscription> {
  const registration = await navigator.serviceWorker.ready;
  const { publicKey } = await api.get<{ publicKey: string }>("/me/push/key");
  const key = keyBytes(publicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameKey(subscription, key)) {
    await subscription.unsubscribe().catch(() => undefined);
    subscription = null;
  }
  return subscription ?? registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

// Включить на этом устройстве: разрешение браузера, подписка, адрес — серверу
export async function enablePush(userId: number): Promise<PushState> {
  if (!pushSupported()) return pushState();
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  await register(await ensureSubscription());
  localStorage.setItem(PUSH_USER, String(userId));
  return "on";
}

export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const subscription = await currentSubscription();
  localStorage.removeItem(PUSH_USER);
  if (!subscription) return;
  await api.delete("/me/push/subscription", { endpoint: subscription.endpoint }).catch(() => undefined);
  await subscription.unsubscribe().catch(() => undefined);
}

// После входа: подписка устройства привязывается к новой сессии. Чужая — снимается
export async function resumePush(userId: number): Promise<void> {
  if (!pushSupported() || Notification.permission !== "granted") return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  if (localStorage.getItem(PUSH_USER) !== String(userId)) {
    localStorage.removeItem(PUSH_USER);
    await subscription.unsubscribe().catch(() => undefined);
    return;
  }
  await register(await ensureSubscription());
}

export const testPush = () => api.post<{ sent: number; failed: number }>("/me/push/test");
