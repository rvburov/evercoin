// Вход на сервере: логин и пароль, код из приложения у администратора,
// регистрация по коду приглашения, сброс пароля кодом, «Доступ закрыт».
// Вид — как в макете (Settings.tsx), под формой — кнопка «Посмотреть демо».
import { useState, type FormEvent, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { ApiError, auth, type ApiUser } from "./api";
import {
  AuthAccount,
  AuthShell,
  Field,
  LOGIN_RE,
  OtpInput,
  PasswordFields,
  copyText,
  formatCode,
  passwordOk,
  type Person,
} from "./Settings";

type Step =
  | { kind: "login" }
  | { kind: "totp"; token: string; login: string }
  | { kind: "setup"; token: string; login: string; secret: string; qrSvg: string }
  | { kind: "register" }
  | { kind: "reset" }
  | { kind: "closed"; login: string };

const personOf = (login: string): Person => ({
  id: login,
  name: login,
  login,
  tone: "accent",
});
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Что-то пошло не так, повторите";

export default function Auth({
  notice,
  onSignedIn,
  onDemo,
}: {
  notice?: string;
  onSignedIn: (user: ApiUser) => void;
  onDemo: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "login" });
  const [login, setLogin] = useState("");
  const [secret, setSecret] = useState("");
  const [secret2, setSecret2] = useState("");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState(notice || "");

  // Переход между шагами очищает пароли и коды
  function go(next: Step, note = "") {
    setSecret("");
    setSecret2("");
    setCode("");
    setOtp("");
    setError("");
    setInfo(note);
    setStep(next);
  }
  async function attempt(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setInfo("");
    try {
      await action();
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "auth.blocked")
        go({ kind: "closed", login: login.trim().toLowerCase() });
      else if (failure instanceof ApiError && failure.code === "auth.login_token_invalid")
        go({ kind: "login" }, message(failure));
      else setError(message(failure));
    } finally {
      setBusy(false);
    }
  }
  const newPasswordOk = passwordOk(secret) && secret === secret2;
  const status = (
    <>
      {error && (
        <p className="au-error" role="alert">
          {error}
        </p>
      )}
      {info && !error && (
        <p className="au-info" role="status">
          {info}
        </p>
      )}
    </>
  );
  const demo = (
    <div className="au-demo">
      <button type="button" className="au-demo-button" onClick={onDemo}>
        Посмотреть демо
      </button>
      <small>Пример с готовыми операциями, без входа. Ничего не сохраняется на сервере.</small>
    </div>
  );
  const shell = (children: ReactNode) => <AuthShell>{children}</AuthShell>;

  if (step.kind === "login") {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      void attempt(async () => {
        const result = await auth.login(login.trim(), secret);
        const name = login.trim().toLowerCase();
        if (result.status === "ok") return onSignedIn(result.user);
        if (result.status === "totp_required")
          return go({ kind: "totp", token: result.loginToken, login: name });
        const setup = await auth.totpSetup(result.loginToken);
        go({ kind: "setup", token: result.loginToken, login: name, ...setup });
      });
    };
    return shell(
      <>
        <p className="au-eyebrow">Закрытый доступ</p>
        <h1 className="au-title">Вход в Evercoin</h1>
        <p className="au-sub">
          По логину и паролю. Аккаунт создается только по приглашению
          администратора.
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field label="Логин" autoComplete="username" value={login} onChange={setLogin} />
          <Field
            label="Пароль"
            type="password"
            autoComplete="current-password"
            value={secret}
            onChange={setSecret}
          />
          <button type="button" className="au-link au-forgot" onClick={() => go({ kind: "reset" })}>
            Забыли пароль?
          </button>
          {status}
          <button type="submit" className="st-primary" disabled={busy || !login.trim() || !secret}>
            {busy ? "Входим…" : "Войти"}
          </button>
        </form>
        <p className="au-alt">
          Есть код приглашения?
          <button type="button" className="au-link" onClick={() => go({ kind: "register" })}>
            Регистрация
          </button>
        </p>
        {demo}
      </>,
    );
  }

  if (step.kind === "totp" || step.kind === "setup") {
    const setup = step.kind === "setup";
    const submit = (event: FormEvent) => {
      event.preventDefault();
      void attempt(async () => {
        const result = setup
          ? await auth.totpEnable(step.token, otp)
          : await auth.totp(step.token, otp);
        onSignedIn(result.user);
      });
    };
    return shell(
      <>
        <AuthAccount person={personOf(step.login)} onNotYou={() => go({ kind: "login" })} />
        <p className="au-eyebrow">{setup ? "Обязательно для администратора" : "Шаг 2 из 2"}</p>
        <h1 className="au-title">
          {setup ? "Подключите приложение-аутентификатор" : "Код из приложения"}
        </h1>
        <p className="au-sub">
          {setup
            ? "Даже если пароль узнают, без кода с вашего телефона в аккаунт администратора не войти."
            : "Откройте приложение-аутентификатор — там 6 цифр для Evercoin. Код меняется каждые 30 секунд."}
        </p>
        <form className="au-form" onSubmit={submit}>
          {step.kind === "setup" && (
            <>
              <p className="au-step">
                <b>1</b>
                Отсканируйте QR-код в Google Authenticator, Microsoft
                Authenticator или 1Password
              </p>
              <img
                className="au-qr"
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(step.qrSvg)}`}
                alt="QR-код для приложения-аутентификатора"
              />
              <p className="au-key">
                <small>Не сканируется? Ключ вручную:</small>
                <code>{step.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
                <button
                  type="button"
                  className="au-link"
                  onClick={() => void copyText(step.secret, setInfo, "Ключ скопирован")}
                >
                  Копировать
                </button>
              </p>
              <p className="au-step">
                <b>2</b>
                Введите 6 цифр из приложения
              </p>
            </>
          )}
          <OtpInput value={otp} onChange={setOtp} />
          {status}
          <button type="submit" className="st-primary" disabled={busy || otp.length < 6}>
            {setup ? "Включить и войти" : "Подтвердить и войти"}
          </button>
        </form>
        <p className="au-note">
          {setup
            ? "Потеряете телефон — код сбрасывается только командой на сервере:"
            : "Нет телефона? Код сбрасывается только командой на сервере:"}
          <code>reset-2fa --login {step.login}</code>
        </p>
      </>,
    );
  }

  if (step.kind === "register") {
    const name = login.trim().toLowerCase();
    const submit = (event: FormEvent) => {
      event.preventDefault();
      void attempt(async () => {
        const result = await auth.register(code, name, secret);
        onSignedIn(result.user);
      });
    };
    return shell(
      <>
        <p className="au-eyebrow">Закрытый доступ</p>
        <h1 className="au-title">Регистрация по приглашению</h1>
        <p className="au-sub">
          Открытой регистрации нет: код приглашения и логин выдает
          администратор. Пароль вы задаете сами.
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field
            label="Код приглашения"
            autoComplete="off"
            placeholder="EVC-XXXX-XXXX"
            mono
            value={code}
            onChange={(value) => setCode(formatCode("EVC", value))}
            hint="Действует 7 дней"
          />
          <Field
            label="Логин"
            autoComplete="username"
            value={login}
            onChange={setLogin}
            hint="Тот, что назвал администратор"
          />
          <PasswordFields value={secret} repeat={secret2} onChange={setSecret} onRepeat={setSecret2} />
          {status}
          <button
            type="submit"
            className="st-primary"
            disabled={busy || code.length !== 13 || !LOGIN_RE.test(name) || !newPasswordOk}
          >
            Создать аккаунт
          </button>
        </form>
        <p className="au-alt">
          Уже есть аккаунт?
          <button type="button" className="au-link" onClick={() => go({ kind: "login" })}>
            Войти
          </button>
        </p>
      </>,
    );
  }

  if (step.kind === "reset") {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      void attempt(async () => {
        await auth.reset(login.trim().toLowerCase(), code, secret);
        go({ kind: "login" }, "Пароль изменен. Войдите с новым паролем");
      });
    };
    return shell(
      <>
        <p className="au-eyebrow">Восстановление доступа</p>
        <h1 className="au-title">Сброс пароля</h1>
        <p className="au-sub">
          <b>Напишите администратору</b> — он выдаст одноразовый код сброса
          на 24 часа. Введите его вместе с новым паролем.
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field label="Логин" autoComplete="username" value={login} onChange={setLogin} />
          <Field
            label="Код сброса"
            autoComplete="off"
            placeholder="RST-XXXX-XXXX"
            mono
            value={code}
            onChange={(value) => setCode(formatCode("RST", value))}
          />
          <PasswordFields
            label="Новый пароль"
            value={secret}
            repeat={secret2}
            onChange={setSecret}
            onRepeat={setSecret2}
          />
          {status}
          <button
            type="submit"
            className="st-primary"
            disabled={busy || !login.trim() || code.length !== 13 || !newPasswordOk}
          >
            Сменить пароль
          </button>
        </form>
        <p className="au-note">
          Все ваши сеансы завершатся. Пароль администратора меняется только
          командой на сервере.
        </p>
        <button type="button" className="au-text" onClick={() => go({ kind: "login" })}>
          Вернуться ко входу
        </button>
      </>,
    );
  }

  return shell(
    <>
      <AuthAccount person={personOf(step.login)} onNotYou={() => go({ kind: "login" })} />
      <span className="au-state is-closed" aria-hidden="true">
        <LockKeyhole />
      </span>
      <h1 className="au-title">Доступ закрыт</h1>
      <p className="au-sub">
        Администратор закрыл вход этому аккаунту. Операции сохранены. Если
        это ошибка, напишите ему.
      </p>
      <button type="button" className="st-primary" onClick={() => go({ kind: "login" })}>
        Войти с другим логином
      </button>
    </>,
  );
}
