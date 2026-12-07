// Что показать: демо на данных браузера, экран входа или приложение на сервере.
// Без связи — копия книги с устройства, только для просмотра.
// Макет (сборка mockup, mockup/index.html) — всегда демо, без сервера.
import { useCallback, useEffect, useRef, useState } from "react";
import App from "./App";
import Auth from "./Auth";
import { auth, isOffline, type ApiUser } from "./api";
import { DEMO_TODAY, localDate, setToday } from "./data";
import { clearBook, loadBook, type SavedBook } from "./offline";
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

export default function Root() {
  const [phase, setPhase] = useState<Phase>(() =>
    MOCKUP || demoLink || demoChosen() ? { kind: "demo" } : { kind: "loading" },
  );

  // Копия с устройства, если сервер недоступен. userId — только копия этого человека
  const openSaved = useCallback(async (error: unknown, userId?: number) => {
    const saved = isOffline(error) ? await loadBook() : null;
    if (saved && (userId === undefined || saved.user.id === userId)) {
      setToday(localDate());
      setPhase({ kind: "app", store: ServerStore.fromSaved(saved) });
      return true;
    }
    return false;
  }, []);

  // Копия книги на устройстве — читается, пока идет проверка сессии
  const savedBook = useRef<Promise<SavedBook | null> | null>(null);
  const open = useCallback(
    async (user: ApiUser) => {
      setPhase({ kind: "loading" });
      try {
        setToday(localDate());
        // Есть копия этого человека — открываем с нее, изменения догрузит
        // App (store.refresh). Нет — книга целиком с сервера
        const saved = await (savedBook.current ?? loadBook());
        savedBook.current = null;
        const store =
          saved && saved.user.id === user.id ? ServerStore.resume(user, saved) : await ServerStore.open(user);
        setPhase({ kind: "app", store });
        void resumePush(user.id).catch(() => undefined);
      } catch (error) {
        if (await openSaved(error, user.id)) return;
        setPhase({
          kind: "auth",
          notice: error instanceof Error ? error.message : t("root.openFailed"),
        });
      }
    },
    [openSaved],
  );

  useEffect(() => {
    if (phase.kind !== "loading") return;
    let alive = true;
    savedBook.current = loadBook();
    auth.session().then(
      ({ user }) => {
        if (!alive) return;
        if (user) return void open(user);
        // Сессии нет — копия книги на устройстве больше не нужна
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
      onSignedOut={(notice) => {
        void clearBook();
        setPhase({ kind: "auth", notice });
      }}
    />
  );
}
