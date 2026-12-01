// Экран блокировки: 4 цифры код-пароля или Face ID / отпечаток.
// Вид как у «Новый код-пароль» в настройках: точки и цифры во всю ширину.
import { useCallback, useEffect, useRef, useState } from "react";
import { Delete, ScanFace } from "lucide-react";
import { checkPin, pauseLeft, unlockBiometric } from "./lock";
import { AppIcon } from "./ui";
import "./lock.css";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "bio", "0", "back"];
const triesWord = (count: number) =>
  count === 1 ? "попытка" : count >= 2 && count <= 4 ? "попытки" : "попыток";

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
  onForgot: () => void;
}) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState("");
  const [wrong, setWrong] = useState(0);
  const [pause, setPause] = useState(() => pauseLeft(scope));
  const busy = useRef(false);
  // Окно Face ID ждет отдельно: цифры в это время работают
  const faceBusy = useRef(false);

  // Пауза после неверных кодов: обратный отсчет
  useEffect(() => {
    if (pause <= 0) return;
    const timer = setInterval(() => setPause(pauseLeft(scope)), 1000);
    return () => clearInterval(timer);
  }, [pause, scope]);

  const face = useCallback(async () => {
    if (faceBusy.current) return;
    faceBusy.current = true;
    const ok = await unlockBiometric(scope);
    faceBusy.current = false;
    if (ok) onUnlock();
  }, [scope, onUnlock]);

  // Face ID сразу при открытии; если браузер ждет нажатия — есть кнопка
  useEffect(() => {
    if (biometric) void face();
  }, [biometric, face]);

  async function press(key: string) {
    if (busy.current || pause > 0) return;
    if (key === "bio") return void face();
    if (key === "back") return setCode((value) => value.slice(0, -1));
    const next = code + key;
    setMessage("");
    if (next.length < 4) return setCode(next);
    setCode(next);
    busy.current = true;
    const result = await checkPin(scope, next);
    busy.current = false;
    if (result.ok) return onUnlock();
    setCode("");
    setWrong((value) => value + 1);
    if (result.pause) {
      setPause(result.pause);
      setMessage("");
    } else setMessage(`Неверный код. Еще ${result.left} ${triesWord(result.left)} до паузы`);
  }

  // Цифры с клавиатуры компьютера
  const pressRef = useRef(press);
  pressRef.current = press;
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (/^\d$/.test(event.key)) pressRef.current(event.key);
      else if (event.key === "Backspace") pressRef.current("back");
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const seconds = Math.ceil(pause / 1000);
  return (
    <section className="settings-screen st st-pin lock-screen" aria-label="Код-пароль">
      <div className="st-pin-body">
        <AppIcon size={56} />
        <strong>{name ? `${name}, введите код` : "Введите код-пароль"}</strong>
        <small>Evercoin закрыт на этом устройстве</small>
        <div
          key={wrong}
          className={`st-dots ${wrong ? "is-wrong" : ""}`}
          role="status"
          aria-label={`Введено ${code.length} из 4`}
        >
          {[0, 1, 2, 3].map((index) => (
            <i key={index} className={index < code.length ? "is-on" : ""} />
          ))}
        </div>
        <p className="lock-message" role="alert">
          {pause > 0 ? `Слишком много попыток. Подождите ${seconds} с` : message}
        </p>
      </div>
      <div className="op-keys st-keys">
        {KEYS.map((key) =>
          key === "bio" ? (
            biometric ? (
              <button
                type="button"
                key={key}
                aria-label="Открыть по Face ID или отпечатку"
                onClick={() => void face()}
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
              aria-label={key === "back" ? "Стереть" : key}
              onClick={() => void press(key)}
            >
              {key === "back" ? <Delete aria-hidden="true" /> : key}
            </button>
          ),
        )}
      </div>
      <button type="button" className="lock-forgot" onClick={onForgot}>
        Забыли код? {forgotLabel}
      </button>
    </section>
  );
}
