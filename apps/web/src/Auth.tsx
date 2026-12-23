// Вход на сервере: логин и пароль, код из приложения у администратора,
// регистрация по коду приглашения, сброс пароля кодом, «Доступ закрыт».
// Вид — как в макете (Settings.tsx), под формой — кнопка «Посмотреть демо».
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { LockKeyhole } from "lucide-react";
import { ApiError, api, auth, type ApiUser } from "./api";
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
import { language, t } from "./i18n";
import { useToast } from "./ui";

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
  error instanceof Error ? error.message : t("auth.genericError");

export default function Auth({
  notice,
  onSignedIn,
  onDemo,
}: {
  notice?: string;
  onSignedIn: (user: ApiUser) => void;
  onDemo?: () => void;
}) {
  const [step, setStep] = useState<Step>({ kind: "login" });
  const [login, setLogin] = useState("");
  const [secret, setSecret] = useState("");
  const [secret2, setSecret2] = useState("");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");
  const [busy, setBusy] = useState(false);
  // Ошибки и сообщения — общим сообщением снизу, как в приложении
  const { toast, show } = useToast();
  const setError = (text: string) => show(text, { alert: true });
  const setInfo = (text: string) => show(text);
  useEffect(() => {
    if (notice) show(notice);
  }, [notice, show]);

  // Переход между шагами очищает пароли и коды
  function go(next: Step, note = "") {
    setSecret("");
    setSecret2("");
    setCode("");
    setOtp("");
    setInfo(note);
    setStep(next);
  }
  async function attempt(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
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
  const status = toast;
  const demo = onDemo && (
    <div className="au-demo">
      <button type="button" className="au-demo-button" onClick={onDemo}>
        {t("auth.viewDemo")}
      </button>
      <small>{t("auth.demoHint")}</small>
    </div>
  );
  const shell = (children: ReactNode) => <AuthShell downloads={!onDemo}>{children}</AuthShell>;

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
        <p className="au-eyebrow">{t("auth.closedAccess")}</p>
        <h1 className="au-title">{t("auth.title")}</h1>
        <p className="au-sub">
          {onDemo ? t("auth.loginHint") : t("downloads.login")}
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field label={t("auth.login")} autoComplete="username" value={login} onChange={setLogin} />
          <Field
            label={t("auth.password")}
            type="password"
            autoComplete="current-password"
            value={secret}
            onChange={setSecret}
          />
          <button type="button" className="au-link au-forgot" onClick={() => go({ kind: "reset" })}>
            {t("auth.forgot")}
          </button>
          {status}
          <button type="submit" className="st-primary" disabled={busy || !login.trim() || !secret}>
            {busy ? t("auth.signingIn") : t("auth.signIn")}
          </button>
        </form>
        <p className="au-alt">
          {t("auth.haveInvite")}
          <button type="button" className="au-link" onClick={() => go({ kind: "register" })}>
            {t("auth.register")}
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
        <p className="au-eyebrow">{setup ? t("auth.adminRequired") : t("auth.step2")}</p>
        <h1 className="au-title">
          {setup ? t("auth.connectTotp") : t("auth.totpCode")}
        </h1>
        <p className="au-sub">
          {setup
            ? t("auth.totpWhy")
            : t("auth.totpHint")}
        </p>
        <form className="au-form" onSubmit={submit}>
          {step.kind === "setup" && (
            <>
              <p className="au-step">
                <b>1</b>
                {t("auth.scanQr")}
              </p>
              <img
                className="au-qr"
                src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(step.qrSvg)}`}
                alt={t("auth.qrAlt")}
              />
              <p className="au-key">
                <small>{t("auth.manualKey")}</small>
                <code>{step.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
                <button
                  type="button"
                  className="au-link"
                  onClick={() => void copyText(step.secret, setInfo, t("auth.keyCopied"))}
                >
                  {t("common.copy")}
                </button>
              </p>
              <p className="au-step">
                <b>2</b>
                {t("auth.enterSix")}
              </p>
            </>
          )}
          <OtpInput value={otp} onChange={setOtp} />
          {status}
          <button type="submit" className="st-primary" disabled={busy || otp.length < 6}>
            {setup ? t("auth.enableAndSignIn") : t("auth.confirmAndSignIn")}
          </button>
        </form>
        <p className="au-note">
          {setup ? t("auth.totpLostSetup") : t("auth.totpLost")}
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
        // Новый аккаунт — на языке, на котором прошла регистрация
        if (onDemo && language() !== "ru")
          await api.patch("/me/settings", { language: language() }).catch(() => undefined);
        onSignedIn(result.user);
      });
    };
    return shell(
      <>
        <p className="au-eyebrow">{t("auth.closedAccess")}</p>
        <h1 className="au-title">{t("auth.registerTitle")}</h1>
        <p className="au-sub">
          {t("auth.registerHint")}
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field
            label={t("auth.inviteCode")}
            autoComplete="off"
            placeholder="EVC-XXXX-XXXX"
            mono
            value={code}
            onChange={(value) => setCode(formatCode("EVC", value))}
            hint={t("auth.inviteValid")}
          />
          <Field
            label={t("auth.login")}
            autoComplete="username"
            value={login}
            onChange={setLogin}
            hint={t("auth.loginFromAdmin")}
          />
          <PasswordFields value={secret} repeat={secret2} onChange={setSecret} onRepeat={setSecret2} />
          {status}
          <button
            type="submit"
            className="st-primary"
            disabled={busy || code.length !== 13 || !LOGIN_RE.test(name) || !newPasswordOk}
          >
            {t("auth.createAccount")}
          </button>
        </form>
        <p className="au-alt">
          {t("auth.haveAccount")}
          <button type="button" className="au-link" onClick={() => go({ kind: "login" })}>
            {t("auth.signIn")}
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
        go({ kind: "login" }, t("auth.passwordChanged"));
      });
    };
    return shell(
      <>
        <p className="au-eyebrow">{t("auth.recovery")}</p>
        <h1 className="au-title">{t("auth.resetTitle")}</h1>
        <p className="au-sub">
          <b>{t("auth.writeAdmin")}</b> {t("auth.resetHint")}
        </p>
        <form className="au-form" onSubmit={submit}>
          <Field label={t("auth.login")} autoComplete="username" value={login} onChange={setLogin} />
          <Field
            label={t("auth.resetCode")}
            autoComplete="off"
            placeholder="RST-XXXX-XXXX"
            mono
            value={code}
            onChange={(value) => setCode(formatCode("RST", value))}
          />
          <PasswordFields
            label={t("auth.newPassword")}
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
            {t("auth.changePassword")}
          </button>
        </form>
        <p className="au-note">
          {t("auth.resetNote")}
        </p>
        <button type="button" className="au-text" onClick={() => go({ kind: "login" })}>
          {t("auth.backToSignIn")}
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
      <h1 className="au-title">{t("auth.closedTitle")}</h1>
      <p className="au-sub">
        {t("auth.closedHint")}
      </p>
      <button type="button" className="st-primary" onClick={() => go({ kind: "login" })}>
        {t("auth.otherLogin")}
      </button>
    </>,
  );
}
