// Что показать: демо на данных браузера, экран входа или приложение на сервере.
// Без связи — копия книги с устройства, только для просмотра.
// Макет (сборка mockup, mockup/index.html) — всегда демо, без сервера.
import { useCallback, useEffect, useRef, useState } from "react";
import App from "./App";
import Auth from "./Auth";
import { auth, bindAccountSession, isOffline, type ApiUser } from "./api";
import { chatKeys } from "./chat";
import { DEMO_TODAY, localDate, setToday } from "./data";
import { SESSION_KEY, clearBook, loadBook, offlineUser, setOfflineUser, type SavedBook } from "./offline";
import { resumePush } from "./pwa";
import { ServerStore } from "./server";
import { t } from "./i18n";
import { hideBoot, showBoot } from "./boot";

const MOCKUP = import.meta.env.MODE === "mockup";
const DEMO_KEY = "evercoin-demo";
// Ссылки ?demo=… открывают демо-состояния макета
const demoLink = new URLSearchParams(location.search).has("demo");

function demoChosen() {
  try {
    return sessionStorage.getItem(DEMO_KEY) === "1";
  } catch {
    return false;
  }
}

type Phase =
  | { kind: "loading" }
  | { kind: "auth"; notice?: string }
  | { kind: "demo" }
  | { kind: "app"; store: ServerStore };

interface Opening {
  user: ApiUser;
  store?: ServerStore;
}

function clearChat(userId: number) {
  try {
    for (const key of chatKeys(userId)) localStorage.removeItem(key);
  } catch {
    // Хранилище недоступно.
  }
}

export default function Root() {
  const [phase, setPhase] = useState<Phase>(() =>
    MOCKUP || demoLink || demoChosen() ? { kind: "demo" } : { kind: "loading" },
  );
  const account = useRef<Opening | null>(null);
  const savedBook = useRef<Promise<SavedBook | null> | null>(null);

  const endSession = useCallback((notice?: string, announce = true) => {
    const active = account.current;
    if (!active) return;
    account.current = null;
    active.store?.close();
    bindAccountSession(null);
    savedBook.current = null;
    const owner = offlineUser();
    if (announce && (owner === undefined || owner === active.user.id)) setOfflineUser(null);
    void clearBook(active.user.id);
    clearChat(active.user.id);
    setPhase({ kind: "auth", notice });
  }, []);

  const startSession = useCallback((user: ApiUser) => {
    const active: Opening = { user };
    account.current = active;
    bindAccountSession({
      userId: user.id,
      active: () => {
        const owner = offlineUser();
        return owner === undefined || owner === user.id;
      },
      ended: () => {
        if (account.current === active) endSession(t("app.sessionEnded"));
      },
    });
    return active;
  }, [endSession]);

  // Копия с устройства, если сервер недоступен. userId — только копия этого человека
  const openSaved = useCallback(async (error: unknown, opening?: Opening) => {
    const saved = isOffline(error) ? await loadBook() : null;
    const owner = offlineUser();
    if (!saved || (owner !== undefined && owner !== saved.user.id)) return false;
    if (opening && (account.current !== opening || opening.user.id !== saved.user.id)) return false;
    const active = opening ?? startSession(saved.user);
    active.store = ServerStore.fromSaved(saved);
    setToday(localDate());
    setPhase({ kind: "app", store: active.store });
    return true;
  }, [startSession]);

  // Копия книги на устройстве — читается, пока идет проверка сессии
  const open = useCallback(
    async (user: ApiUser) => {
      const active = startSession(user);
      const previousOwner = offlineUser();
      if (previousOwner && previousOwner !== user.id) clearChat(previousOwner);
      setOfflineUser(user.id);
      setPhase({ kind: "loading" });
      try {
        setToday(localDate());
        // Есть копия этого человека — открываем с нее, изменения догрузит
        // App (store.refresh). Нет — книга целиком с сервера
        const saved = await (savedBook.current ?? loadBook());
        if (account.current !== active) return;
        savedBook.current = null;
        const store =
          saved && saved.user.id === user.id ? ServerStore.resume(user, saved) : await ServerStore.open(user);
        if (account.current !== active) return store.close();
        active.store = store;
        setPhase({ kind: "app", store });
        void resumePush(user.id).catch(() => undefined);
      } catch (error) {
        if (account.current !== active || (await openSaved(error, active))) return;
        if (account.current !== active) return;
        account.current = null;
        bindAccountSession(null);
        setPhase({
          kind: "auth",
          notice: error instanceof Error ? error.message : t("root.openFailed"),
        });
      }
    },
    [openSaved, startSession],
  );

  useEffect(() => {
    function onSessionChange(event: StorageEvent) {
      if (event.key !== SESSION_KEY && event.key !== null) return;
      const active = account.current;
      if (active && offlineUser() !== active.user.id) endSession(t("app.sessionEnded"), false);
    }
    window.addEventListener("storage", onSessionChange);
    return () => window.removeEventListener("storage", onSessionChange);
  }, [endSession]);

  useEffect(() => {
    if (phase.kind !== "loading") return;
    let alive = true;
    savedBook.current = loadBook();
    function verify() {
      const previousOwner = offlineUser();
      void auth.session().then(
        ({ user }) => {
          if (!alive) return;
          if (previousOwner !== offlineUser()) return verify();
          if (user) return void open(user);
          // Сессии нет — копия книги на устройстве больше не нужна
          if (previousOwner) clearChat(previousOwner);
          setOfflineUser(null);
          savedBook.current = null;
          void clearBook();
          setPhase({ kind: "auth" });
        },
        async (error: unknown) => {
          if (!alive || (await openSaved(error))) return;
          setPhase({
            kind: "auth",
            notice: error instanceof Error ? error.message : undefined,
          });
        },
      );
    }
    verify();
    return () => {
      alive = false;
    };
    // Проверка сессии — только при первом показе
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase.kind === "demo") setToday(DEMO_TODAY);
    // Экран загрузки из index.html: пока грузим — виден, дальше гаснет
    if (phase.kind === "loading") showBoot(t("root.loading"));
    else hideBoot();
  }, [phase.kind]);

  if (phase.kind === "loading") return null;
  if (phase.kind === "auth")
    return (
      <Auth
        notice={phase.notice}
        onSignedIn={(user) => void open(user)}
        onDemo={() => {
          try {
            sessionStorage.setItem(DEMO_KEY, "1");
          } catch {
            // Без sessionStorage демо продержится до перезагрузки
          }
          setToday(DEMO_TODAY);
          setPhase({ kind: "demo" });
        }}
      />
    );
  if (phase.kind === "demo")
    return (
      <App
        key="demo"
        onExitDemo={
          MOCKUP
            ? undefined
            : () => {
                try {
                  sessionStorage.removeItem(DEMO_KEY);
                } catch {
                  // Нечего очищать
                }
                if (demoLink) history.replaceState(null, "", location.pathname);
                setPhase({ kind: "auth" });
              }
        }
      />
    );
  return (
    <App
      key={phase.store.user.id}
      store={phase.store}
      onSignedOut={endSession}
    />
  );
}
