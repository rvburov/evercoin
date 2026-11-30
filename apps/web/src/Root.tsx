// Что показать: демо на данных браузера, экран входа или приложение на сервере.
// Макет (сборка mockup, mockup/index.html) — всегда демо, без сервера.
import { useCallback, useEffect, useState } from "react";
import App from "./App";
import Auth from "./Auth";
import { auth, type ApiUser } from "./api";
import { DEMO_TODAY, localDate, setToday } from "./data";
import { ServerStore } from "./server";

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

  const open = useCallback(async (user: ApiUser) => {
    setPhase({ kind: "loading" });
    try {
      setToday(localDate());
      const store = await ServerStore.open(user);
      setPhase({ kind: "app", store });
    } catch (error) {
      setPhase({
        kind: "auth",
        notice: error instanceof Error ? error.message : "Не удалось открыть учет",
      });
    }
  }, []);

  useEffect(() => {
    if (phase.kind !== "loading") return;
    let alive = true;
    auth.session().then(
      ({ user }) => {
        if (!alive) return;
        if (user) void open(user);
        else setPhase({ kind: "auth" });
      },
      (error: unknown) => {
        if (alive)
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
  }, [phase.kind]);

  if (phase.kind === "loading")
    return (
      <div className="boot" role="status">
        Загрузка…
      </div>
    );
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
      onSignedOut={(notice) => setPhase({ kind: "auth", notice })}
    />
  );
}
