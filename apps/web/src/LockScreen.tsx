// Экран блокировки: 4 цифры код-пароля или Face ID / отпечаток.
// Вид как у «Новый код-пароль» в настройках: точки и цифры во всю ширину.
import { useCallback, useEffect, useRef, useState } from "react";
import { Delete, ScanFace } from "lucide-react";
import { checkPin, pauseLeft, takeKeys, unlockBiometric } from "./lock";
import { AppIcon, Toast, useToast } from "./ui";
import "./lock.css";
import { t } from "./i18n";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "bio", "0", "back"];

export default function LockScreen({
  scope,
  name,
  biometric,
  forgotLabel,
  onUnlock,
  onForgot,
}: {
  scope: string;
  name: string;
  biometric: boolean;
  // Демо: «Сбросить код», в приложении — «Выйти из аккаунта»
  forgotLabel: string;
  onUnlock: () => void;
  onForgot: () => void | Promise<void>;
}) {
  const [code, setCode] = useState("");
  // Неверный код и пауза — общим сообщением снизу, как в приложении
  const { toast, show } = useToast();
  const [wrong, setWrong] = useState(0);
  const [pause, setPause] = useState(() => pauseLeft(scope));
  const busy = useRef(false);
  // Запрос Face ID ждет отдельно: цифры в это время работают
  const faceAsk = useRef<AbortController | null>(null);

  // Пауза после неверных кодов: обратный отсчет
  useEffect(() => {
    if (pause <= 0) return;
    const timer = setInterval(() => setPause(pauseLeft(scope)), 1000);
    return () => clearInterval(timer);
  }, [pause, scope]);

  // replace — новый запрос вместо прежнего (нажатие на кнопку, возврат
  // в приложение): прежний мог зависнуть — iPhone не показал окно без
  // нажатия — и держал бы кнопку
  // onUnlock — новая функция на каждую отрисовку приложения: через ref,
  // иначе каждая отрисовка отменяла бы запрос Face ID
  const unlock = useRef(onUnlock);
  unlock.current = onUnlock;
  const face = useCallback(
    async (replace: boolean) => {
      if (faceAsk.current && !replace) return;
      faceAsk.current?.abort();
      const ask = new AbortController();
      faceAsk.current = ask;
      const ok = await unlockBiometric(scope, ask.signal);
      if (faceAsk.current === ask) faceAsk.current = null;
      if (ok && !ask.signal.aborted) unlock.current();
    },
    [scope],
  );

  // Face ID сам: когда экран кода уже нарисован и приложение на экране —
  // при открытии и при каждом возврате. Не вышло — есть кнопка и цифры
  useEffect(() => {
    if (!biometric) return;
    let timer = 0;
    const ask = (replace: boolean) => {
      if (document.visibilityState !== "visible") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => requestAnimationFrame(() => void face(replace)), 50);
    };
    const onVisible = () => ask(true);
    ask(false);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      faceAsk.current?.abort();
      faceAsk.current = null;
    };
  }, [biometric, face]);

  async function press(key: string) {
    if (busy.current || pause > 0) return;
    if (key === "bio") return void face(true);
    if (key === "back") return setCode((value) => value.slice(0, -1));
    const next = code + key;
    if (next.length < 4) return setCode(next);
    setCode(next);
    busy.current = true;
    const result = await checkPin(scope, next);
    busy.current = false;
    if (result.ok) return unlock.current();
    setCode("");
    setWrong((value) => value + 1);
    if (result.pause) {
      setPause(result.pause);
      show("");
    } else show(t("lock.wrong", { count: result.left }), { alert: true });
  }

  // Цифры с клавиатуры компьютера. Клавиши — только экрану кода:
  // приложение под ним (например, окно операции) их не получает
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(
    () =>
      takeKeys((event) => {
        if (/^\d$/.test(event.key)) pressRef.current(event.key);
        else if (event.key === "Backspace") pressRef.current("back");
        else return;
        event.preventDefault();
      }),
    [],
  );

  const seconds = Math.ceil(pause / 1000);
  return (
    <section className="settings-screen st st-pin lock-screen" aria-label={t("settings.passcode.title")}>
      <div className="st-pin-body">
        <AppIcon size={56} />
        <strong>{name ? t("lock.enterNamed", { name }) : t("lock.enter")}</strong>
        <small>{t("lock.closed")}</small>
        <div
          key={wrong}
          className={`st-dots ${wrong ? "is-wrong" : ""}`}
          role="status"
          aria-label={t("lock.entered", { count: code.length })}
        >
          {[0, 1, 2, 3].map((index) => (
            <i key={index} className={index < code.length ? "is-on" : ""} />
          ))}
        </div>
      </div>
      <div className="op-keys st-keys">
        {KEYS.map((key) =>
          key === "bio" ? (
            biometric ? (
              <button
                type="button"
                key={key}
                aria-label={t("lock.faceId")}
                onClick={() => void face(true)}
              >
                <ScanFace aria-hidden="true" />
              </button>
            ) : (
              <span key={key} />
            )
          ) : (
            <button
              type="button"
              key={key}
              disabled={pause > 0}
              aria-label={key === "back" ? t("common.erase") : key}
              onClick={() => void press(key)}
            >
              {key === "back" ? <Delete aria-hidden="true" /> : key}
            </button>
          ),
        )}
      </div>
      <button
        type="button"
        className="lock-forgot"
        onClick={async () => {
          try {
            await onForgot();
          } catch (error) {
            show(error instanceof Error ? error.message : t("app.noServer"), { alert: true });
          }
        }}
      >
        {t("lock.forgot")} {forgotLabel}
      </button>
      {pause > 0 ? <Toast text={t("lock.pause", { seconds })} alert /> : toast}
    </section>
  );
}
