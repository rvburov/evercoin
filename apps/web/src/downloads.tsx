import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Download, LogOut, ShieldCheck, Users } from "lucide-react";
import "./fonts.css";
import "./tokens.css";
import "./style.css";
import Auth from "./Auth";
import { AuthShell, Field, LOGIN_RE } from "./Settings";
import { admin, api, auth, bindAccountSession, type ApiUser } from "./api";
import { t, language } from "./i18n";
import "./downloads.css";

const feed = "/me/updates/android/stable";
const message = (e: unknown) => e instanceof Error ? e.message : t("auth.genericError");
type Package = { version: string; file: string; sha256: string; size: number; rollout: number };

async function current() {
  const { manifest, ticket } = await api.get<{ manifest: string; ticket: string | null }>(feed);
  const item: Package = JSON.parse(atob(manifest));
  // Частичную раскатку определяет установленный клиент, не браузер.
  if (!ticket || item.rollout !== 100) throw new Error(t("downloads.paused"));
  return { item, ticket };
}

function Access() {
  const [people, setPeople] = useState<Awaited<ReturnType<typeof admin.people>>>();
  const [login, setLogin] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(action?: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setCode("");
    try {
      await action?.();
      setPeople(await admin.people());
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => { void change(); }, []);
  return <>
    <p className="au-sub">{t("downloads.shared")}</p>
    <form className="au-form" onSubmit={e => {
      e.preventDefault();
      void change(async () => {
        const result = await admin.invite(name.trim(), login.trim());
        setCode(result.invite.login + " · " + result.code);
        setLogin(""); setName("");
      });
    }}>
      <Field label={t("downloads.name")} value={name} onChange={setName} />
      <Field label={t("auth.login")} value={login} onChange={setLogin} hint={t("downloads.loginFormat")} />
      <button className="st-primary" disabled={busy || !name.trim() || !LOGIN_RE.test(login.trim())}>
        {t("downloads.invite")}
      </button>
    </form>
    {code && <div role="status" className="dl-code"><strong>{code}</strong>
      <small>{t("downloads.saveCode")}</small>
      <button className="au-link" onClick={() => setCode("")}>{t("downloads.hide")}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {people?.invites.map(invite => <div className="dl-row" key={invite.id}>
      <strong>{invite.name} · {invite.login}</strong>
      <small>{t("downloads.until")} {new Date(invite.expiresAt).toLocaleDateString(language())}</small>
      <div className="dl-actions">
        <button className="au-link" disabled={busy} onClick={() => void change(async () => {
          setCode(invite.login + " · " + (await admin.renew(invite.id)).code);
        })}>{t("downloads.renew")}</button>
        <button className="au-link" disabled={busy} onClick={() => {
          if (confirm(t("downloads.confirmRevoke", { login: invite.login }))) void change(() => admin.revoke(invite.id));
        }}>{t("downloads.revoke")}</button>
      </div>
    </div>)}
    {people?.members.filter(u => u.role === "member").map(u => <div className="dl-row" key={u.id}>
      <strong>{u.name} · {u.login}</strong>
      <div className="dl-actions">
        <button className="au-link" disabled={busy} onClick={() => {
          const block = u.status === "active";
          if (confirm(t(block ? "downloads.confirmBlock" : "downloads.confirmAllow", { login: u.login })))
            void change(async () => { await admin.block(u.id, block); });
        }}>{t(u.status === "blocked" ? "downloads.allow" : "downloads.block")}</button>
        {u.status === "active" && <button className="au-link" disabled={busy} onClick={() => void change(async () => {
          setCode(u.login + " · " + (await admin.resetCode(u.id)).code);
        })}>{t("downloads.reset")}</button>}
      </div>
    </div>)}
  </>;
}

function Cabinet({ user, end }: { user: ApiUser; end: () => void }) {
  const [access, setAccess] = useState(false);
  const [item, setItem] = useState<Package>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void current().then(({ item }) => setItem(item)).catch(e => setError(message(e)));
  }, []);
  async function download() {
    setBusy(true); setError("");
    try {
      const { item: pkg, ticket } = await current();
      setItem(pkg);
      const response = await fetch("/api/v1" + feed + "/package", {
        cache: "no-store", redirect: "error", headers: { "x-evercoin-ticket": ticket, "x-evercoin-user": String(user.id) },
      });
      if (response.status === 401) return end();
      if (!response.ok) throw new Error(t("downloads.failed"));
      const data = await response.arrayBuffer();
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
      if (data.byteLength !== pkg.size || Array.from(hash, x => x.toString(16).padStart(2, "0")).join("") !== pkg.sha256)
        throw new Error(t("downloads.failed"));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([data], { type: "application/vnd.android.package-archive" }));
      link.download = pkg.file;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  return <AuthShell downloads>
    <div className="dl-actions">
      <span className="au-eyebrow">{user.name} · {user.login}</span>
      <button className="au-link" disabled={busy} onClick={() => void auth.logout().then(end).catch(e => setError(message(e)))}>
        <LogOut size={16} />{t("downloads.out")}
      </button>
    </div>
    <h1 className="au-title">{access ? t("downloads.access") : t("downloads.title")}</h1>
    {error && <p role="alert">{error}</p>}
    {access ? <Access /> : <>
      {item && <p className="au-sub">v{item.version} · APK · {(item.size / 1048576).toFixed(1)} {t("downloads.mb")} · Android 8.0+</p>}
      <button className="st-primary" disabled={busy || (!item && !error)} onClick={() => void download()}>
        <Download size={19} /> {t(busy ? "downloads.check" : "downloads.get")}
      </button>
      <div className="dl-row">
        <strong><ShieldCheck size={19} />{t("downloads.setup")}</strong>
        <p className="au-sub">{t("downloads.steps")}</p>
        {item && <details><summary>SHA-256</summary><code>{item.sha256}</code></details>}
      </div>
    </>}
    {user.role === "admin" && <button className="au-link" onClick={() => setAccess(!access)}>
      <Users size={17} />{t(access ? "downloads.back" : "downloads.access")}
    </button>}
  </AuthShell>;
}

function Downloads() {
  const [user, setUser] = useState<ApiUser | null>();
  const [notice, setNotice] = useState("");
  function end() { bindAccountSession(null); setUser(null); }
  function signedIn(next: ApiUser) {
    bindAccountSession({ userId: next.id, active: () => true, ended: () => {
      setNotice(t("app.sessionEnded")); end();
    } });
    setNotice(""); setUser(next);
  }
  useEffect(() => {
    void auth.session().then(({ user }) => user ? signedIn(user) : end())
      .catch(e => { setNotice(message(e)); end(); });
  }, []);
  useEffect(() => {
    if (!user) return;
    const recheck = () => {
      if (document.hidden) return;
      void auth.session().then(result => { if (result.user?.id !== user.id) end(); }).catch(() => {});
    };
    const timer = setInterval(recheck, 60000);
    document.addEventListener("visibilitychange", recheck);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", recheck); };
  }, [user]);
  if (user === undefined) return <AuthShell downloads><p role="status">{t("downloads.loading")}</p></AuthShell>;
  return user ? <Cabinet user={user} end={end} /> : <Auth notice={notice} onSignedIn={signedIn} />;
}

document.documentElement.lang = language();
createRoot(document.getElementById("root")!).render(<Downloads />);
