// Настройки: профиль и установка приложения, помощник и шаблоны,
// повторные операции, основное, отчетный период, оформление и поддержка.
// Вход по логину и паролю, аккаунт — по коду приглашения от администратора,
// как в AI Capper. Страницы входа здесь же.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Archive,
  Bell,
  Bookmark,
  CalendarCheck2,
  CalendarDays,
  CalendarRange,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  ClipboardPaste,
  RefreshCw,
  Clock3,
  Copy,
  Cloud,
  Cpu,
  Coins,
  Delete,
  Download,
  Fingerprint,
  Globe,
  Hourglass,
  KeyRound,
  Hash,
  LayoutTemplate,
  LockKeyhole,
  LockKeyholeOpen,
  Link2,
  MessageSquareText,
  Mic,
  AudioLines,
  BadgeCheck,
  MonitorSmartphone,
  Send,
  Smartphone,
  Palette,
  PanelBottom,
  Pencil,
  PencilLine,
  Plug,
  Plus,
  Repeat2,
  RotateCcw,
  ScrollText,
  Share,
  ShieldCheck,
  SquarePlus,
  Timer,
  TriangleAlert,
  UserPen,
  UserPlus,
  Users,
  Volume2,
  ArrowDownToLine,
  LogOut,
} from "lucide-react";
import {
  CONFIRM_KEYS,
  CURRENCIES,
  currencyName,
  monthName,
  money,
  currencyOf,
  altMoney,
  today,
  type AlertKey,
  type FinanceItem,
  type FinanceState,
  type Memory,
  type Plan,
  type Preferences,
} from "./data";
import { AppIcon, BottomSheet, Icon, ScreenHeader } from "./ui";
import { DateSheet, dayMonth, rub } from "./OperationSheets";
import { planSummary } from "./RepeatSheet";
import { interestName, planItem, planName } from "./PlanSheets";
import { planRows, plannedTotals, type InterestPlan } from "./plans";
import { capital, monthRange, shiftMonth, spanFor, spanTitle } from "./period";
import {
  biometricAvailable,
  clearPin,
  disableBiometric,
  enableBiometric,
  hasBiometric,
  hasPin,
  savePin,
} from "./lock";
import {
  admin,
  ai,
  smsImport,
  type AiPerson,
  type AiProvider,
  type AiStatus,
  type ApiInvite,
  type ApiUser,
  type SmsKey,
} from "./api";
import {
  disablePush,
  enablePush,
  isIos,
  isStandalone,
  promptInstall,
  pushState,
  testPush,
  useCanInstall,
  type PushState,
} from "./pwa";
import "./settings.css";
import { language, locale, t, textOf } from "./i18n";
import { Markdown } from "./Markdown";
import { archivedOf } from "./Archive";
import { TagsPage, tagCounts } from "./Tags";
import { MemoryPage } from "./Memory";
import { liveMemories } from "./memory";

export type Page =
  | "main"
  | "recurring"
  | "notify"
  | "password"
  | "pin"
  | "profile"
  | "access"
  | "login"
  | "totp"
  | "totp-setup"
  | "register"
  | "reset"
  | "closed"
  | "assistant"
  | "connect"
  | "sms"
  | "sms-ios"
  | "sms-android"
  | "templates"
  | "tags"
  | "memory";
type Sheet =
  | ""
  | "currency"
  | "lang"
  | "period"
  | "start"
  | "time"
  | "summaryTime"
  | "remindTime"
  | "install"
  | "install-ios"
  | "invite"
  | "code"
  | "member"
  | "password"
  | "delete-account"
  | "delete-member"
  | "rename"
  | "member-rename"
  | "person"
  | "template";

// В каком месяце: «Доходы в декабре».

// Дата в этом году — «10 декабря», в другом — цифрами, как на кнопке «Дата».
function nextText(date: string) {
  if (date.slice(0, 4) === today.slice(0, 4)) return dayMonth(date);
  const [year, month, day] = date.split("-");
  return `${day}.${month}.${year}`;
}

const LANGUAGES = [
  { id: "ru", name: "Русский", hint: "Russian" },
  { id: "en", name: "English", hint: "English" },
];
const periods = () =>
  (["week", "month", "year"] as const).map((id) => ({
    id,
    name: t(`period.step.${id}`),
    hint: spanTitle(spanFor(id)),
  }));
const pad = (value: number) => String(value).padStart(2, "0");

// Демо: участники и приглашения. Аккаунт создается только по коду
// приглашения от администратора, вход — по логину и паролю. Администратор
// заводится командой на сервере и входит еще с кодом из приложения.
type Tone = "accent" | "s1" | "s2" | "s7" | "brown";
export interface Person {
  id: string;
  name: string;
  login: string;
  tone: Tone;
  admin?: boolean;
  // Приглашение еще не принято: до какого числа действует код.
  invited?: string;
  // Администратор закрыл доступ.
  blocked?: boolean;
  since?: string;
  // Имя в родительном падеже: «помощник Дмитрия».
  gen?: string;
}
// Демо-участники на языке интерфейса
const demoMe = (): Person => ({
  id: "me",
  name: t("people.alexey"),
  login: "alexey",
  tone: "accent",
  admin: true,
  since: dayMonth("2026-11-01"),
});
const demoMembers = (): Person[] => [
  demoMe(),
  {
    id: "maria",
    name: t("people.maria"),
    login: "maria",
    tone: "s7",
    gen: t("people.mariaGen"),
    since: dayMonth("2026-11-12"),
  },
  {
    id: "dmitry",
    name: t("people.dmitry"),
    login: "dmitry",
    tone: "brown",
    gen: t("people.dmitryGen"),
    since: dayMonth("2026-11-20"),
  },
  {
    id: "olga",
    name: t("people.olga"),
    login: "olga",
    tone: "s2",
    invited: t("people.until", { date: dayMonth("2026-12-05") }),
  },
];

// Люди с сервера: участник или администратор и еще не принятое приглашение.
const TONES: Tone[] = ["s1", "s7", "brown", "s2"];
export function personOf(user: ApiUser): Person {
  return {
    id: `user-${user.id}`,
    name: user.name,
    login: user.login,
    tone: user.role === "admin" ? "accent" : TONES[user.id % TONES.length],
    admin: user.role === "admin",
    blocked: user.status === "blocked",
    since: dayMonth(user.createdAt.slice(0, 10)),
  };
}
const untilText = (iso: string) => dayMonth(iso.slice(0, 10));
function inviteePerson(invite: ApiInvite): Person {
  return {
    id: `invite-${invite.id}`,
    name: invite.name,
    login: invite.login,
    tone: "s1",
    invited: t("people.until", { date: untilText(invite.expiresAt) }),
  };
}
const apiId = (person: Person) => Number(person.id.replace(/^\D+/, ""));

// Аккаунт на сервере. Без него настройки показывают демоданные.
export interface Account {
  userId: number;
  person: Person;
  totp: boolean;
  syncLabel: string;
  onSync: () => void;
  onLogout: () => void;
  changePassword: (current: string, next: string) => Promise<void>;
  // Свои имя и логин; логин — с текущим паролем
  updateProfile: (values: { name?: string; login?: string; currentPassword?: string }) => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  // Помощник: чьим ключом работает, расход; refreshAi — перечитать после изменений
  ai: AiStatus | null;
  refreshAi: () => void;
  // Настройки изменил сервер — перечитать
  reloadSettings: () => void;
}

// Логин: латиница, цифры, точка, дефис и подчеркивание, 3–32 знака.
export const LOGIN_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
// Пароль: от 12 знаков, буквы и цифры. Пароли из утечек сервер отклонит.
const PASSWORD_MIN = 12;
export const passwordOk = (value: string) =>
  value.length >= PASSWORD_MIN && /\p{L}/u.test(value) && /\d/.test(value);
// Коды от администратора: приставка и 8 знаков без похожих 0/O и 1/I/L.
const CODE_CHARS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
function randomCode(prefix: string) {
  const pick = () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  const part = () => Array.from({ length: 4 }, pick).join("");
  return `${prefix}-${part()}-${part()}`;
}
// Ввод кода: заглавные буквы, приставка и дефисы появляются сами.
export function formatCode(prefix: string, raw: string) {
  let body = raw.toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (body.startsWith(prefix)) body = body.slice(prefix.length);
  body = body.slice(0, 8);
  if (!body) return "";
  return `${prefix}-${body.slice(0, 4)}${body.length > 4 ? `-${body.slice(4)}` : ""}`;
}

export function Avatar({ person, large }: { person: Person; large?: boolean }) {
  return (
    <span
      className={`st-ava is-${person.tone} ${large ? "is-large" : ""} ${person.invited ? "is-invited" : ""} ${person.blocked ? "is-blocked" : ""}`}
      aria-hidden="true"
    >
      {person.invited ? <Hourglass /> : person.name.charAt(0)}
    </span>
  );
}

// Значок приложения на входе и в окне установки. На зеленом — с белой каймой
function BrandIcon({ inverse }: { inverse?: boolean }) {
  return <AppIcon size={inverse ? 46 : 52} className={`st-appicon ${inverse ? "is-inverse" : ""}`} />;
}

function Row({
  icon,
  label,
  sub,
  value,
  badge,
  action,
  chevron,
  toggle,
  danger,
  center,
  accent,
  trailing,
  ariaLabel,
  disabled,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  sub?: string;
  value?: string;
  badge?: string;
  action?: string;
  chevron?: boolean;
  toggle?: boolean;
  danger?: boolean;
  center?: boolean;
  accent?: boolean;
  // Значок справа, например «копировать»
  trailing?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const isToggle = typeof toggle === "boolean";
  return (
    <button
      type="button"
      className={`st-row ${danger ? "is-danger" : ""} ${center ? "is-center" : ""} ${accent ? "is-accent" : ""}`}
      role={isToggle ? "switch" : undefined}
      aria-checked={isToggle ? toggle : undefined}
      disabled={disabled}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {icon && (
        <span className="st-icon" aria-hidden="true">
          {icon}
        </span>
      )}
      <span className="st-text">
        <span className="st-label">{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      {value && <span className="st-value">{value}</span>}
      {badge && <span className="st-badge">{badge}</span>}
      {action && <span className="st-pill">{action}</span>}
      {isToggle && (
        <span
          className={`settings-toggle ${toggle ? "is-on" : ""}`}
          aria-hidden="true"
        >
          <i />
        </span>
      )}
      {trailing && (
        <span className="st-trail" aria-hidden="true">
          {trailing}
        </span>
      )}
      {chevron && <ChevronRight className="st-chev" aria-hidden="true" />}
    </button>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return <h2 className="st-cap">{children}</h2>;
}

// Макет (mockup/index.html) показывает установку и уведомления без браузерных окон
const MOCKUP = import.meta.env.MODE === "mockup";

// Уведомления на этом устройстве: разрешение браузера и подписка на сервере
function DevicePush({
  userId,
  notify,
  onInstall,
}: {
  userId: number;
  notify: (message: string) => void;
  onInstall: () => void;
}) {
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void pushState().then((value) => alive && setState(value));
    return () => {
      alive = false;
    };
  }, []);
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      setBusy(false);
    }
  }
  if (state === null) return null;
  const device =
    state === "on" || state === "off" ? (
      <Row
        icon={<Smartphone />}
        label={t("push.thisDevice")}
        sub={state === "on" ? t("push.comesHere") : t("push.turnOnHere")}
        toggle={state === "on"}
        onClick={() =>
          void act(async () => {
            if (state === "on") {
              await disablePush();
              setState("off");
              return notify(t("push.offHere"));
            }
            const next = await enablePush(userId);
            setState(next);
            notify(
              next === "on"
                ? t("push.onHere")
                : next === "denied"
                  ? t("push.browserDenied")
                  : t("push.notEnabled"),
            );
          })
        }
      />
    ) : state === "install" ? (
      <Row
        icon={<Smartphone />}
        label={t("push.thisDevice")}
        sub={t("push.iphoneOnly")}
        action={t("settings.install")}
        onClick={onInstall}
      />
    ) : (
      <Row
        icon={<Smartphone />}
        label={t("push.thisDevice")}
        sub={
          state === "denied"
            ? t("push.deniedInBrowser")
            : t("push.unsupported")
        }
        value={state === "denied" ? t("push.denied") : t("common.no")}
        onClick={() =>
          notify(
            state === "denied"
              ? t("push.allowHint")
              : t("push.otherBrowser"),
          )
        }
      />
    );
  return (
    <>
      <Caption>{t("push.where")}</Caption>
      <div className="st-group">
        {device}
        {state === "on" && (
          <Row
            icon={<Send />}
            label={t("push.test")}
            sub={t("push.testHint")}
            action={busy ? t("push.sending") : t("nav.send")}
            onClick={() =>
              void act(async () => {
                const { sent, failed } = await testPush();
                notify(
                  sent > 0
                    ? t("push.sent", { count: sent })
                    : t("push.failed", { count: failed }),
                );
              })
            }
          />
        )}
      </div>
    </>
  );
}

function Choice({
  title,
  options,
  value,
  note,
  onPick,
  onClose,
}: {
  title: string;
  options: { id: string; name: string; hint: string; sign?: string }[];
  value: string;
  note?: string;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={title} className="st-sheet" onClose={onClose}>
      <div className="period-steps" role="radiogroup" aria-label={title}>
        {options.map((option) => (
          <button
            type="button"
            key={option.id}
            role="radio"
            aria-checked={option.id === value}
            className={option.id === value ? "is-on" : ""}
            onClick={() => onPick(option.id)}
          >
            <span className="period-step-radio" />
            <span>
              <strong>{option.name}</strong>
              <small>{option.hint}</small>
            </span>
            {option.sign && <b className="st-cur">{option.sign}</b>}
          </button>
        ))}
      </div>
      {note && <p className="st-sheet-note">{note}</p>}
    </BottomSheet>
  );
}

// Колесо часов или минут: листается по кругу, выбранное — на зеленой
// полосе посередине. Числа идут тремя копиями; когда колесо остановилось
// не в средней копии, оно незаметно возвращается в нее.
const WHEEL_ROW = 44;
function Wheel({
  label,
  count,
  value,
  onChange,
}: {
  label: string;
  count: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const settle = useRef(0);
  const [at, setAt] = useState(count + value);
  useLayoutEffect(() => {
    // Только при открытии окна: дальше колесо крутит человек.
    if (ref.current) ref.current.scrollTop = (count + value) * WHEEL_ROW;
  }, []);
  const go = (next: number) =>
    ref.current?.scrollTo({ top: next * WHEEL_ROW, behavior: "smooth" });
  return (
    <div className="st-wheel-col">
      <p className="st-wheel-cap">{label}</p>
      <div className="st-wheel-box">
        <div
          ref={ref}
          className="st-wheel"
          data-scroll
          role="listbox"
          aria-label={label}
          tabIndex={0}
          onScroll={(event) => {
            const box = event.currentTarget;
            const next = Math.round(box.scrollTop / WHEEL_ROW);
            if (next !== at) {
              setAt(next);
              onChange(next % count);
            }
            window.clearTimeout(settle.current);
            settle.current = window.setTimeout(() => {
              if (next < count || next >= count * 2)
                box.scrollTop = (count + (next % count)) * WHEEL_ROW;
            }, 160);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              go(at + (event.key === "ArrowDown" ? 1 : -1));
            }
          }}
        >
          {Array.from({ length: count * 3 }, (_, index) => (
            <div
              key={index}
              role="option"
              aria-selected={index === at}
              aria-hidden={index < count || index >= count * 2 ? true : undefined}
              className={index === at ? "is-on" : ""}
              onClick={() => go(index)}
            >
              {pad(index % count)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Экраны входа: шапка как у AI Capper на телефоне, под ней карточка шага.
export function AuthShell({ children, downloads }: { children: ReactNode; downloads?: boolean }) {
  return (
    <section className="au">
      <header className="au-hero">
        <div className="au-brand">
          <BrandIcon inverse />
          <span>
            <strong>Evercoin</strong>
            <small>{downloads ? t("downloads.title") : t("about.tagline")}</small>
          </span>
        </div>
        <p>
          {downloads ? t("downloads.subtitle") : t("about.text")}
        </p>
      </header>
      <main className="au-card">{children}</main>
      <footer className="au-foot">
        <span>{t("about.copyright")}</span>
        <span>{t("about.https")}</span>
      </footer>
    </section>
  );
}

// Под чьим логином идет вход — на шаге кода и на «Доступ закрыт».
export function AuthAccount({ person, onNotYou }: { person: Person; onNotYou: () => void }) {
  return (
    <div className="au-acct">
      <Avatar person={person} />
      <span className="au-acct-text">
        <small>{t("auth.signedInAs")}</small>
        <b>{person.login}</b>
      </span>
      <button type="button" className="au-link" onClick={onNotYou}>
        {t("auth.notYou")}
      </button>
    </div>
  );
}

// Поле формы: подпись сверху, подсказка или ошибка снизу.
export function Field({
  label,
  value,
  onChange,
  type = "text",
  autoComplete,
  placeholder,
  hint,
  error,
  mono,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "password";
  autoComplete?: string;
  placeholder?: string;
  hint?: string;
  error?: string;
  mono?: boolean;
}) {
  const id = useId();
  const note = error || hint;
  return (
    <div className={`st-field au-field ${mono ? "is-mono" : ""}`}>
      <label className="rp-cap" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {note && (
        <small id={`${id}-note`} className={error ? "is-error" : ""}>
          {note}
        </small>
      )}
    </div>
  );
}

// Новый пароль дважды: требования под первым полем, совпадение — под вторым.
export function PasswordFields({
  label = t("auth.password"),
  value,
  repeat,
  onChange,
  onRepeat,
}: {
  label?: string;
  value: string;
  repeat: string;
  onChange: (value: string) => void;
  onRepeat: (value: string) => void;
}) {
  const weak = value.length >= PASSWORD_MIN && !passwordOk(value);
  return (
    <>
      <Field
        label={label}
        type="password"
        autoComplete="new-password"
        value={value}
        onChange={onChange}
        hint={t("password.hint", { min: PASSWORD_MIN })}
        error={weak ? t("password.weak") : undefined}
      />
      <Field
        label={t("password.repeat")}
        type="password"
        autoComplete="new-password"
        value={repeat}
        onChange={onRepeat}
        error={repeat && repeat !== value ? t("password.mismatch") : undefined}
      />
    </>
  );
}

// 6 цифр из приложения-аутентификатора. Одно поле поверх шести клеток:
// работают вставка и автоподстановка кода.
export function OtpInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="au-otp">
      <span className="sr-only">{t("auth.totpLabel")}</span>
      <input
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, "").slice(0, 6))}
      />
      {[0, 1, 2, 3, 4, 5].map((index) => (
        <i key={index} className={index === value.length ? "is-next" : ""} aria-hidden="true">
          {value[index] || ""}
        </i>
      ))}
    </label>
  );
}

// QR-код для приложения-аутентификатора. В макете — образец: настоящий
// с секретом выдаст сервер.
function QrSample() {
  const size = 25;
  const finder = (x: number, y: number) => {
    for (const [fx, fy] of [
      [0, 0],
      [size - 7, 0],
      [0, size - 7],
    ]) {
      const dx = x - fx;
      const dy = y - fy;
      if (dx >= -1 && dx <= 7 && dy >= -1 && dy <= 7) {
        if (dx < 0 || dy < 0 || dx > 6 || dy > 6) return 0;
        const ring = Math.min(dx, dy, 6 - dx, 6 - dy);
        return ring === 1 ? 0 : 1;
      }
    }
    return -1;
  };
  const cells: ReactNode[] = [];
  let seed = 7;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const fixed = finder(x, y);
      const on = fixed === -1 ? seed % 7 < 3 : fixed === 1;
      if (on) cells.push(<rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" />);
    }
  return (
    <svg className="au-qr" viewBox={`-2 -2 ${size + 4} ${size + 4}`} role="img" aria-label={t("auth.qrAlt")}>
      {cells}
    </svg>
  );
}

export async function copyText(text: string, notify: (message: string) => void, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify(done);
  } catch {
    notify(t("settings.copyFailed"));
  }
}

// Код от администратора: показывается один раз, на сервере остается
// только его хеш.
interface IssuedCode {
  kind: "invite" | "reset";
  person: Person;
  code: string;
  // До какого числа действует приглашение — из ответа сервера
  until?: string;
}
function CodeSheet({
  issued,
  onClose,
  notify,
}: {
  issued: IssuedCode;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const invite = issued.kind === "invite";
  const message = invite
    ? t("access.inviteMessage", { login: issued.person.login, code: issued.code })
    : t("access.resetMessage", { login: issued.person.login, code: issued.code });
  return (
    <BottomSheet
      title={invite ? t("auth.inviteCode") : t("access.resetCode")}
      className="st-sheet"
      onClose={onClose}
    >
      <div className="st-code">
        <small>
          {issued.person.name} · {t("access.loginWord")} <b>{issued.person.login}</b>
        </small>
        <strong>{issued.code}</strong>
        <span>
          {invite ? t("access.valid7Until", { date: issued.until || dayMonth("2026-12-07") }) : t("access.valid24")}
        </span>
      </div>
      <button
        type="button"
        className="st-copy"
        onClick={() => void copyText(message, notify, t("access.copied"))}
      >
        <Copy aria-hidden="true" />
        {t("access.copy")}
      </button>
      <p className="st-sheet-note">
        {invite
          ? t("access.passInvite")
          : t("access.passReset")}{" "}
        {t("access.once")}
      </p>
      <div className="op-sheet-actions is-single">
        <button type="button" className="op-add" onClick={onClose}>
          {t("common.done")}
        </button>
      </div>
    </BottomSheet>
  );
}

// ---------- Помощник: кнопка в центре меню, ИИ по ключу API, расход ----------

// Кнопка в центре меню: помощник или «Добавить» — окно новой операции.
export type Center = "assistant" | "add";

// Сервисы ИИ — вместо логотипов буквы. «Другой» — любой сервис с API как
// у OpenAI. Модели для примера: настоящий список приходит от сервиса после
// проверки ключа.
export type ProviderId = "openai" | "anthropic" | "deepseek" | "google" | "other";
interface Provider {
  id: ProviderId;
  name: string;
  company: string;
  mark: string;
  models: [string, string][];
}
const CHEAP = t("ai.cheap");
const SMART = t("ai.smart");
const PROVIDERS: Provider[] = [
  {
    id: "openai",
    name: "ChatGPT",
    company: "OpenAI",
    mark: "O",
    models: [
      ["gpt-5-mini", CHEAP],
      ["gpt-5", SMART],
    ],
  },
  {
    id: "anthropic",
    name: "Claude",
    company: "Anthropic",
    mark: "A",
    models: [
      ["claude-haiku-5-5", CHEAP],
      ["claude-sonnet-5-5", SMART],
    ],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    company: "DeepSeek",
    mark: "D",
    models: [
      ["deepseek-chat", CHEAP],
      ["deepseek-reasoner", t("ai.reasoner")],
    ],
  },
  {
    id: "google",
    name: "Gemini",
    company: "Google",
    mark: "G",
    models: [
      ["gemini-3.5-flash-lite", CHEAP],
      ["gemini-3.8-flash", SMART],
    ],
  },
  {
    id: "other",
    name: t("ai.other"),
    company: t("ai.otherCompany"),
    mark: "",
    models: [],
  },
];
const providerOf = (id: string) =>
  PROVIDERS.find((entry) => entry.id === id) || PROVIDERS[0];

function ProviderMark({ id }: { id: ProviderId }) {
  const mark = providerOf(id).mark;
  return (
    <span className={`st-ai is-${id}`} aria-hidden="true">
      {mark || <Plug />}
    </span>
  );
}

// Ключи администратора: от ключа видны только последние 4 знака.
export interface Connection {
  provider: ProviderId;
  model: string;
  tail: string;
}
const MY_KEYS: Connection[] = [
  { provider: "openai", model: "gpt-5-mini", tail: "4F2a" },
  { provider: "anthropic", model: "claude-haiku-5-5", tail: "9QxT" },
];

// Расход за ноябрь на ключах администратора, суммы в центах. Считаем
// по токенам из ответа сервиса и его ценам. Лимит 0 — без лимита.
export interface Spend {
  id: string;
  cost: number;
  tokens: number;
  requests: number;
  limit: number;
  open: boolean;
  october?: [number, number];
}
const SPEND: Spend[] = [
  {
    id: "me",
    cost: 92,
    tokens: 305000,
    requests: 212,
    limit: 0,
    open: true,
    october: [118, 392000],
  },
  {
    id: "maria",
    cost: 71,
    tokens: 236000,
    requests: 168,
    limit: 200,
    open: true,
    october: [112, 371000],
  },
  {
    id: "dmitry",
    cost: 100,
    tokens: 331000,
    requests: 240,
    limit: 100,
    open: true,
    october: [64, 212000],
  },
  { id: "olga", cost: 0, tokens: 0, requests: 0, limit: 100, open: false },
];
// Участники, приглашения, ключи ИИ и расход живут в App: не сбрасываются,
// когда уходишь с настроек. В приложении это данные сервера.
export interface Team {
  members: Person[];
  spend: Spend[];
  keys: Connection[];
  // Чьим ключом пользуется участник: администратора или своим.
  keySource: "admin" | "own";
}
export const initialTeam = (): Team => ({
  members: demoMembers(),
  spend: SPEND,
  keys: MY_KEYS,
  keySource: "admin",
});

const LIMITS = [100, 200, 500, 1000, 0];
// Рубли — для подсказки; в приложении по курсу ЦБ на сегодня.
const USD_RUB = 91;
// Микродоллары сервера (1 $ = 1 000 000) — в центы экрана
export const centsOf = (micro: number) => Math.round(micro / 10_000);
export function usd(cents: number, short = false) {
  const digits = short && cents % 100 === 0 ? 0 : 2;
  const value = (cents / 100).toLocaleString(locale(), {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return language() === "en" ? `$${value}` : `${value} $`;
}
function tokensText(count: number) {
  return count >= 1000
    ? t("ai.thousandTokens", { count: Math.round(count / 1000) })
    : t("ai.tokensCount", { count });
}
const callsText = (count: number) =>
  t("ai.requestsCount", { count });

// Строка выбора: значок, название и пояснение, радио справа.
function Option({
  mark,
  label,
  sub,
  on,
  onClick,
}: {
  mark?: ReactNode;
  label: string;
  sub?: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      className={`st-row st-opt ${on ? "is-on" : ""} ${mark ? "" : "is-bare"}`}
      onClick={onClick}
    >
      {mark}
      <span className="st-text">
        <span className="st-label">{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      <span className="period-step-radio" aria-hidden="true" />
    </button>
  );
}

// Участник в расходе: сколько потратил и токенов, лимит полосой.
// Полоса желтая с 80 %, красная и с подписью — когда лимит кончился.
function SpendRow({
  person,
  spend,
  onOpen,
}: {
  person: Person;
  spend: Spend;
  onOpen?: () => void;
}) {
  const full = spend.open && spend.limit > 0 && spend.cost >= spend.limit;
  const share = spend.limit ? Math.min(1, spend.cost / spend.limit) : 0;
  const status = !spend.open
    ? person.invited
      ? t("ai.invitedClosed")
      : t("ai.keysClosed")
    : `${tokensText(spend.tokens)} · ${spend.limit ? t("ai.limitValue", { sum: usd(spend.limit, true) }) : t("ai.noLimitLower")}`;
  const body = (
    <>
      <Avatar person={person} />
      <span className="st-spend-body">
        <strong>
          {person.name}
          {!onOpen && <span className="st-chip">{t("ai.you")}</span>}
        </strong>
        <b className={spend.open ? "" : "is-none"}>
          {spend.open ? usd(spend.cost) : "—"}
        </b>
        <small>{status}</small>
        {spend.open && spend.limit > 0 && (
          <span
            className={`st-meter ${full ? "is-full" : share >= 0.8 ? "is-near" : ""}`}
            aria-hidden="true"
          >
            <i style={{ width: `${Math.round(share * 100)}%` }} />
          </span>
        )}
        {full && (
          <small className="is-full">
            <CircleAlert aria-hidden="true" />
            {t("ai.limitReached")}
          </small>
        )}
      </span>
    </>
  );
  return onOpen ? (
    <button type="button" className="st-person st-member st-spend" onClick={onOpen}>
      {body}
      <ChevronRight className="st-chev" aria-hidden="true" />
    </button>
  ) : (
    <div className="st-person st-member st-spend">
      {body}
      <span className="st-chev-gap" aria-hidden="true" />
    </div>
  );
}

// Окно участника: открыть или закрыть ключи администратора, лимит в месяц
// и расход за ноябрь.
// Месяцы в окне участника: «Декабрь», «Ноябрь», «1 января»
interface Months {
  now: string;
  prev: string;
  next: string;
}
const demoMonths = (): Months => ({
  now: capital(monthName("2026-11")),
  prev: capital(monthName("2026-10")),
  next: dayMonth("2026-12-01"),
});
// Месяц внутри фразы: по-русски со строчной, по-английски с заглавной
const inPhrase = (month: string) => (language() === "en" ? month : month.toLowerCase());
function currentMonths(date = new Date()): Months {
  const name = (value: Date) => capital(new Intl.DateTimeFormat(locale(), { month: "long" }).format(value));
  const next = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  return {
    now: name(date),
    prev: name(new Date(date.getFullYear(), date.getMonth() - 1, 1)),
    next: new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long" }).format(next),
  };
}
// «за декабрь»
const monthLower = () => inPhrase(new Intl.DateTimeFormat(locale(), { month: "long" }).format(new Date()));

// ---------- Помощник с учетом на сервере: ключи ИИ, расход и лимиты ----------

const SERVER_PROVIDERS: { id: AiProvider; name: string; company: string; where: string }[] = [
  { id: "deepseek", name: "DeepSeek", company: "DeepSeek", where: t("ai.whereDeepseek") },
  { id: "openai", name: "ChatGPT", company: "OpenAI", where: t("ai.whereOpenai") },
  { id: "anthropic", name: "Claude", company: "Anthropic", where: t("ai.whereAnthropic") },
  { id: "google", name: "Gemini", company: "Google", where: t("ai.whereGoogle") },
];

// Расход человека для строки и окна: сервер считает в микродолларах, экран — в центах
function spendOf(person: AiPerson): Spend {
  return {
    id: `user-${person.userId}`,
    cost: centsOf(person.month.costMicro),
    tokens: person.month.tokens,
    requests: person.month.requests,
    limit: centsOf(person.limitMicro),
    open: person.open,
    october: [centsOf(person.previous.costMicro), person.previous.tokens],
  };
}

function AccountAi({
  account,
  center,
  onProvider,
  onPage,
  notify,
}: {
  account: Account;
  center: Preferences["center"];
  onProvider: (provider: AiProvider) => void;
  onPage: (page: Page) => void;
  notify: (message: string) => void;
}) {
  const status = account.ai;
  const isAdmin = Boolean(account.person.admin);
  const [team, setTeam] = useState<AiPerson[] | null>(null);
  const [sheet, setSheet] = useState<"" | "key" | "model" | "person">("");
  const [picked, setPicked] = useState<AiProvider | null>(null);
  const [models, setModels] = useState<string[] | null>(null);
  const [who, setWho] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const months = currentMonths();

  const loadTeam = useCallback(() => {
    if (isAdmin) ai.team().then((data) => setTeam(data.people), () => setTeam([]));
  }, [isAdmin]);
  useEffect(() => {
    account.refreshAi();
    loadTeam();
    // Один раз при открытии экрана
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!status) return <p className="st-hint">{t("ai.loading")}</p>;
  const key = status.keys.find((entry) => entry.provider === picked);
  const person = team?.find((entry) => entry.userId === who);
  const total = (team ?? []).reduce(
    (sum, entry) => ({
      cost: sum.cost + entry.month.costMicro,
      tokens: sum.tokens + entry.month.tokens,
      requests: sum.requests + entry.month.requests,
    }),
    { cost: 0, tokens: 0, requests: 0 },
  );
  const shared = status.admin;
  const off = center === "add" ? "is-off" : "";

  return (
    <>
      <Caption>{isAdmin ? t("ai.forAssistant") : t("ai.yourKeys")}</Caption>
      <div className={`st-group ${off}`} role="radiogroup" aria-label={t("ai.forAssistant")}>
        {status.keys.map((entry) => (
          <Option
            key={entry.provider}
            mark={<ProviderMark id={entry.provider} />}
            label={entry.name}
            sub={t("ai.modelKey", { model: entry.model, tail: entry.tail })}
            on={status.source === "own" && status.active?.provider === entry.provider}
            onClick={() => {
              if (status.active?.provider === entry.provider) {
                setPicked(entry.provider);
                setSheet("key");
              } else onProvider(entry.provider);
            }}
          />
        ))}
        <Row icon={<Plus />} label={status.keys.length ? t("ai.connectService") : t("ai.connectKey")} accent onClick={() => onPage("connect")} />
      </div>
      {!isAdmin && shared && (
        <>
          <Caption>{t("ai.adminKeys")}</Caption>
          <div className="st-group">
            <div className="st-total">
              <small>
                {shared.open
                  ? shared.available
                    ? t("ai.openMonth", { month: inPhrase(months.now) })
                    : t("ai.openNoAi")
                  : t("ai.closedOwnOnly")}
              </small>
              {shared.open && (
                <>
                  <b>
                    {usd(centsOf(shared.spent.costMicro))}{" "}
                    <span>{shared.limitMicro ? t("stats.ofPlan", { plan: usd(centsOf(shared.limitMicro), true) }) : t("ai.noLimitLower")}</span>
                  </b>
                  {shared.limitMicro > 0 && (
                    <span className="st-meter" aria-hidden="true">
                      <i style={{ width: `${Math.min(100, Math.round((shared.spent.costMicro / shared.limitMicro) * 100))}%` }} />
                    </span>
                  )}
                  <span>
                    {tokensText(shared.spent.tokens)} · {callsText(shared.spent.requests)}
                  </span>
                </>
              )}
            </div>
          </div>
          <p className="st-hint">
            {t("ai.ownKeyFirst", { date: months.next })}
          </p>
        </>
      )}
      {isAdmin && (
        <>
          <Caption>{t("ai.spendOnYourKeys")}</Caption>
          <div className="st-group">
            <div className="st-total">
              <small>{t("ai.allMembers", { month: months.now })}</small>
              <b>{usd(centsOf(total.cost))}</b>
              <span>
                {tokensText(total.tokens)} · {callsText(total.requests)}
              </span>
            </div>
            {(team ?? []).map((entry) => (
              <SpendRow
                key={entry.userId}
                person={{ ...personOfAi(entry) }}
                spend={spendOf(entry)}
                onOpen={
                  entry.admin
                    ? undefined
                    : () => {
                        setWho(entry.userId);
                        setSheet("person");
                      }
                }
              />
            ))}
          </div>
          <p className="st-hint">
            {t("ai.priceNote")}
          </p>
        </>
      )}
      {status.keys.length > 0 && !status.voice && (
        <p className="st-hint">{t("ai.voiceBrowser")}</p>
      )}
      {sheet === "key" && key && (
        <BottomSheet title={key.name} className="st-sheet" onClose={() => setSheet("")}>
          <div className="st-group">
            <Row icon={<KeyRound />} label={t("ai.keyTail", { tail: key.tail })} />
            <Row
              icon={<Cpu />}
              label={t("ai.changeModel")}
              sub={key.model}
              chevron
              onClick={() => {
                setModels(null);
                setSheet("model");
                ai.models(key.provider)
                  .then((data) => setModels(data.models))
                  .catch((error: unknown) => {
                    setSheet("key");
                    notify(error instanceof Error ? error.message : t("common.failed"));
                  });
              }}
            />
            <Row
              icon={<RefreshCw />}
              label={t("ai.changeKey")}
              chevron
              onClick={() => {
                setSheet("");
                onPage("connect");
              }}
            />
            <Row
              label={t("ai.disconnect", { name: key.name })}
              danger
              center
              onClick={() => {
                if (busy) return;
                setBusy(true);
                ai.remove(key.provider)
                  .then(() => {
                    setSheet("");
                    account.refreshAi();
                    notify(t("ai.disconnected", { name: key.name }));
                  })
                  .catch((error: unknown) => notify(error instanceof Error ? error.message : t("common.failed")))
                  .finally(() => setBusy(false));
              }}
            />
          </div>
        </BottomSheet>
      )}
      {sheet === "model" && key && (
        <BottomSheet title={t("ai.model")} className="st-sheet st-tpl-sheet" onClose={() => setSheet("")}>
          <p className="op-date-lead">{t("ai.modelLead", { name: key.name })}</p>
          {models ? (
            <div className="st-tpl-body" data-scroll>
              <div className="st-group" role="radiogroup" aria-label={t("ai.model")}>
                {models.map((id) => (
                  <Option
                    key={id}
                    label={id}
                    on={key.model === id}
                    onClick={() => {
                      if (busy) return;
                      if (id === key.model) return setSheet("");
                      setBusy(true);
                      ai.model(key.provider, id)
                        .then(() => {
                          setSheet("");
                          account.refreshAi();
                          notify(t("ai.modelSaved", { model: id }));
                        })
                        .catch((error: unknown) => notify(error instanceof Error ? error.message : t("common.failed")))
                        .finally(() => setBusy(false));
                    }}
                  />
                ))}
              </div>
            </div>
          ) : (
            <p className="st-hint">{t("ai.modelsLoading")}</p>
          )}
        </BottomSheet>
      )}
      {sheet === "person" && person && (
        <PersonSheet
          person={personOfAi(person)}
          spend={spendOf(person)}
          months={months}
          onClose={() => setSheet("")}
          onSave={(next) => {
            ai.access(person.userId, next.open, next.limit * 10_000)
              .then(() => {
                setSheet("");
                loadTeam();
                notify(next.open ? t("common.saved") : t("ai.closedFor", { name: person.name }));
              })
              .catch((error: unknown) => notify(error instanceof Error ? error.message : t("common.failed")));
          }}
        />
      )}
    </>
  );
}

function personOfAi(entry: AiPerson): Person {
  return {
    id: `user-${entry.userId}`,
    name: entry.name,
    login: entry.login,
    tone: entry.admin ? "accent" : TONES[entry.userId % TONES.length],
    admin: entry.admin,
  };
}

// Подключить сервис: ключ → проверка у сервиса → модель из его списка → сохранить
function AccountConnect({
  account,
  onProvider,
  onDone,
  notify,
}: {
  account: Account;
  onProvider: (provider: AiProvider) => void;
  onDone: () => void;
  notify: (message: string) => void;
}) {
  const [provider, setProvider] = useState<AiProvider>("deepseek");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const info = SERVER_PROVIDERS.find((entry) => entry.id === provider)!;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      setBusy(false);
    }
  }
  const reset = () => {
    setModels(null);
    setModel("");
  };

  return (
    <>
      <Caption>{t("ai.service")}</Caption>
      <div className="st-group" role="radiogroup" aria-label={t("ai.service")}>
        {SERVER_PROVIDERS.map((entry) => (
          <Option
            key={entry.id}
            mark={<ProviderMark id={entry.id} />}
            label={entry.name}
            sub={entry.company === entry.name ? undefined : entry.company}
            on={provider === entry.id}
            onClick={() => {
              setProvider(entry.id);
              reset();
            }}
          />
        ))}
      </div>
      <Caption>{t("ai.apiKey")}</Caption>
      <div className="st-field st-key-field">
        <input
          type="password"
          autoComplete="off"
          aria-label={t("ai.apiKey")}
          placeholder={t("ai.pasteKey")}
          value={key}
          onChange={(event) => {
            setKey(event.target.value);
            reset();
          }}
        />
        <button
          type="button"
          className="st-paste"
          onClick={() => {
            navigator.clipboard
              ?.readText()
              .then((text) => {
                setKey(text.trim());
                reset();
              })
              .catch(() => notify(t("ai.clipboardDenied")));
          }}
        >
          <ClipboardPaste aria-hidden="true" />
          {t("ai.paste")}
        </button>
      </div>
      <p className="st-field-hint">{t("ai.where", { where: info.where })}</p>
      {models && (
        <>
          <Caption>{t("ai.model")}</Caption>
          <div className="st-group" role="radiogroup" aria-label={t("ai.model")}>
            {models.map((id) => (
              <Option key={id} label={id} on={model === id} onClick={() => setModel(id)} />
            ))}
          </div>
        </>
      )}
      <button
        type="button"
        className="st-primary st-submit"
        disabled={busy || key.trim().length < 8 || (models !== null && !model)}
        onClick={() =>
          void run(async () => {
            if (!models) {
              const found = await ai.check(provider, key.trim());
              if (!found.models.length) return notify(t("ai.noModels"));
              setModels(found.models);
              setModel(found.suggested ?? found.models[0]!);
              return;
            }
            await ai.save(provider, key.trim(), model);
            onProvider(provider);
            setKey("");
            account.refreshAi();
            notify(t("ai.works", { name: info.name }));
            onDone();
          })
        }
      >
        {busy ? t("ai.checking") : models ? t("ai.connect") : t("ai.checkKey")}
      </button>
      <p className="st-hint">
        {t("ai.checkNote")}
      </p>
    </>
  );
}

// Импорт из SMS: ключ импорта, адрес и строки на памятки для iPhone
// и Android. Памятка — шаги из sms.ios / sms.droid: у шага заголовок
// и текст в Markdown, адрес подставляется в {{url}}
const SMS_STEPS = { ios: 8, droid: 4 } as const;
const smsUrl = () => `${location.origin}/api/v1/import/sms`;

function SmsGuide({ kind }: { kind: keyof typeof SMS_STEPS }) {
  const values = { url: smsUrl() };
  return (
    <>
      <ol className="st-guide">
        {Array.from({ length: SMS_STEPS[kind] }, (_, index) => {
          const key = `sms.${kind}.steps.${index + 1}`;
          return (
            <li key={key} className="st-group">
              <h3>
                <span className="st-guide-num">{index + 1}</span>
                {textOf(`${key}.title`)}
              </h3>
              <Markdown text={textOf(`${key}.text`, values)} />
            </li>
          );
        })}
      </ol>
      {/* Что делать, если не работает, — пока только у «Команд» */}
      {kind === "ios" && (
        <>
          <Caption>{t("sms.ios.troubleTitle")}</Caption>
          <div className="st-group st-guide-trouble">
            <Markdown text={t("sms.ios.trouble")} />
          </div>
        </>
      )}
    </>
  );
}

// Копирование без Clipboard API: старый Safari и страница не в фокусе
function copyByHand(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  field.remove();
  return ok;
}

function SmsImport({
  notify,
  onPage,
  onCreated,
}: {
  notify: (message: string) => void;
  onPage: (page: Page) => void;
  // Первый ключ включает на сервере раздел «Для помощника» в карточках
  onCreated?: () => void;
}) {
  const [key, setKey] = useState<SmsKey | null | undefined>(undefined);
  // Ключ целиком — только сразу после создания
  const [fresh, setFresh] = useState("");
  const [busy, setBusy] = useState(false);
  const url = smsUrl();

  const load = useCallback(() => {
    // SMS, которые не записались, — в переписке помощника; здесь их
    // не перечисляем: их могут быть сотни
    smsImport.key().then((data) => setKey(data.key), () => setKey(null));
  }, []);
  useEffect(load, [load]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      setBusy(false);
    }
  }
  const create = () =>
    void run(async () => {
      const made = await smsImport.newKey();
      setFresh(made.key);
      setKey(made);
      onCreated?.();
    });
  // Что скопировано только что: у строки на миг галочка вместо значка
  const [copied, setCopied] = useState("");
  const copy = (what: string, text: string) => {
    const done = () => {
      notify(t("sms.copied"));
      setCopied(what);
      window.setTimeout(() => setCopied((current) => (current === what ? "" : current)), 1500);
    };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => (copyByHand(text) ? done() : notify(t("sms.copyFailed"))));
    else if (copyByHand(text)) done();
    else notify(t("sms.copyFailed"));
  };
  const copyIcon = (what: string) => (copied === what ? <Check className="is-done" /> : <Copy />);
  const when = (iso: string) =>
    new Intl.DateTimeFormat(locale(), { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));

  return (
    <>
      <p className="st-hint">{t("sms.lead")}</p>
      <Caption>{t("sms.keyCaption")}</Caption>
      <div className="st-group">
        {key ? (
          <>
            <Row
              icon={<KeyRound />}
              label={t("ai.keyTail", { tail: key.tail })}
              sub={key.usedAt ? t("sms.usedAt", { when: when(key.usedAt) }) : t("sms.notUsed")}
            />
            <Row icon={<RefreshCw />} label={t("sms.newKey")} onClick={create} />
            <Row
              label={t("sms.revoke")}
              danger
              center
              onClick={() =>
                void run(async () => {
                  await smsImport.dropKey();
                  setKey(null);
                  setFresh("");
                  notify(t("sms.revoked"));
                })
              }
            />
          </>
        ) : (
          <Row icon={<Plus />} label={t("sms.createKey")} accent onClick={create} />
        )}
      </div>
      {key && (
        <>
          <Caption>{t("sms.forPhone")}</Caption>
          <div className="st-group">
            <Row
              icon={<Link2 />}
              label={t("sms.address")}
              sub={url}
              trailing={copyIcon("url")}
              ariaLabel={t("sms.copyAria", { what: `${t("sms.address")} ${url}` })}
              onClick={() => copy("url", url)}
            />
            {/* Ключ — значение заголовка X-Evercoin-Key, без «Bearer»:
                так в памятке «Команд» */}
            {fresh ? (
              <Row
                icon={<KeyRound />}
                label="X-Evercoin-Key"
                sub={fresh}
                trailing={copyIcon("key")}
                ariaLabel={t("sms.copyAria", { what: `X-Evercoin-Key ${fresh}` })}
                onClick={() => copy("key", fresh)}
              />
            ) : (
              <Row icon={<KeyRound />} label="X-Evercoin-Key" sub={`evk_…${key.tail}`} />
            )}
          </div>
          <p className="st-hint">{fresh ? t("sms.onceNote") : t("sms.lostNote")}</p>
        </>
      )}
      <Caption>{t("sms.setupCaption")}</Caption>
      <div className="st-group">
        <Row icon={<Smartphone />} label={t("sms.ios.title")} sub={t("sms.ios.hint")} chevron onClick={() => onPage("sms-ios")} />
        <Row icon={<Smartphone />} label={t("sms.droid.title")} sub={t("sms.droid.hint")} chevron onClick={() => onPage("sms-android")} />
      </div>
      <p className="st-hint">{t("sms.privacy")}</p>
    </>
  );
}

function PersonSheet({
  person,
  spend,
  onSave,
  onClose,
  months = demoMonths(),
}: {
  person: Person;
  spend: Spend;
  onSave: (next: Spend) => void;
  onClose: () => void;
  months?: Months;
}) {
  const [open, setOpen] = useState(spend.open);
  const [limit, setLimit] = useState(spend.limit);
  const full = open && limit > 0 && spend.cost >= limit;
  const whose = person.gen ? t("ai.whose", { gen: person.gen }) : t("ai.theAssistant");
  const note = !open
    ? t("ai.noteClosed", { whose })
    : full
      ? t("ai.noteFull", { whose, date: months.next })
      : limit
        ? t("ai.noteLimit", { whose, date: months.next })
        : t("ai.noLimitHint");
  return (
    <BottomSheet
      title={person.name}
      className="st-sheet"
      onClose={onClose}
    >
      <div className="st-group">
        <Row
          icon={<KeyRound />}
          label={t("ai.yourKeys")}
          sub={open ? t("ai.onYourKeys") : t("ai.closed")}
          toggle={open}
          onClick={() => setOpen(!open)}
        />
      </div>
      <p className="rp-cap st-field-cap">{t("ai.monthlyLimit")}</p>
      <div
        className={`st-limits ${open ? "" : "is-off"}`}
        role="radiogroup"
        aria-label={t("ai.monthlyLimit")}
      >
        {LIMITS.map((value) => (
          <button
            type="button"
            key={value}
            role="radio"
            aria-checked={value === limit}
            className={value === limit ? "is-on" : ""}
            disabled={!open}
            onClick={() => setLimit(value)}
          >
            {value ? usd(value, true) : t("ai.noLimit")}
          </button>
        ))}
      </div>
      <p className="rp-cap st-field-cap">{months.now}</p>
      <dl className="st-stats">
        <div>
          <dt>{t("fact.spent")}</dt>
          <dd className={full ? "is-full" : ""}>
            {usd(spend.cost)}
            {limit ? " " + t("stats.ofPlan", { plan: usd(limit, true) }) : ""}
          </dd>
        </div>
        <div>
          <dt>{t("ai.tokens")}</dt>
          <dd>{tokensText(spend.tokens)}</dd>
        </div>
        <div>
          <dt>{t("ai.requests")}</dt>
          <dd>{spend.requests}</dd>
        </div>
        {spend.october && (
          <div>
            <dt>{months.prev}</dt>
            <dd>
              {usd(spend.october[0])} · {tokensText(spend.october[1])}
            </dd>
          </div>
        )}
      </dl>
      <p className="st-sheet-note">{note}</p>
      <div className="op-sheet-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="op-add"
          onClick={() => onSave({ ...spend, open, limit })}
        >
          {t("common.save")}
        </button>
      </div>
    </BottomSheet>
  );
}

// ---------- Шаблоны: готовые доходы, счета и расходы для главной ----------

// Новым участникам ставится «Базовый» — по несколько штук каждого вида.
type TemplateItem = [string, string];
export interface Template {
  id: string;
  name: string;
  hint: string;
  income: TemplateItem[];
  account: TemplateItem[];
  expense: TemplateItem[];
}
// Наборы шаблонов: названия — ключи текстов (templates.item.*), на языке интерфейса
const TEMPLATE_DATA: Omit<Template, "name" | "hint">[] = [
  {
    id: "base",
    income: [
      ["salary", "money"],
      ["otherIncome", "coins"],
    ],
    account: [
      ["card", "card"],
      ["cash", "wallet"],
    ],
    expense: [
      ["groceries", "cart"],
      ["cafe", "cafe"],
      ["transport", "transit"],
      ["homeBills", "home"],
      ["phone", "phone"],
      ["other", "star"],
    ],
  },
  {
    id: "family",
    income: [
      ["salary", "money"],
      ["secondSalary", "work"],
      ["benefits", "baby"],
    ],
    account: [
      ["sharedCard", "card"],
      ["ownCard", "card"],
      ["cash", "wallet"],
      ["savings", "piggy"],
    ],
    expense: [
      ["groceries", "cart"],
      ["kids", "baby"],
      ["utilities", "home"],
      ["car", "car"],
      ["health", "health"],
      ["clothes", "shirt"],
      ["cafe", "cafe"],
      ["gifts", "gift"],
      ["vacation", "plane"],
      ["phone", "phone"],
      ["loan", "calculator"],
      ["other", "star"],
    ],
  },
  {
    id: "student",
    income: [
      ["scholarship", "study"],
      ["sideJob", "work"],
      ["parents", "heart"],
    ],
    account: [
      ["card", "card"],
      ["cash", "wallet"],
    ],
    expense: [
      ["food", "food"],
      ["transport", "transit"],
      ["study", "book"],
      ["phone", "phone"],
      ["entertainment", "game"],
      ["clothes", "shirt"],
      ["subscriptions", "monitor"],
    ],
  },
  {
    id: "business",
    income: [
      ["orders", "work"],
      ["interest", "percent"],
      ["otherIncome", "coins"],
    ],
    account: [
      ["card", "card"],
      ["businessAccount", "bank"],
      ["cash", "wallet"],
      ["taxSavings", "piggy"],
    ],
    expense: [
      ["taxes", "percent"],
      ["services", "monitor"],
      ["electronics", "speaker"],
      ["ads", "presentation"],
      ["coworking", "building"],
      ["groceries", "cart"],
      ["transport", "transit"],
      ["cafe", "cafe"],
      ["health", "health"],
      ["other", "star"],
    ],
  },
  {
    id: "full",
    income: [
      ["salary", "money"],
      ["bonus", "money"],
      ["sideJob", "work"],
      ["interest", "percent"],
    ],
    account: [
      ["mainCard", "card"],
      ["creditCard", "card"],
      ["cash", "wallet"],
      ["savings", "piggy"],
      ["debts", "person"],
    ],
    expense: [
      ["groceries", "cart"],
      ["cafes", "cafe"],
      ["phone", "radio"],
      ["utilities", "home"],
      ["fuel", "fuel"],
      ["service", "car"],
      ["transport", "transit"],
      ["entertainment", "film"],
      ["travel", "globe"],
      ["education", "study"],
      ["software", "monitor"],
      ["household", "hammer"],
      ["electronics", "speaker"],
      ["clothes", "shirt"],
      ["health", "health"],
      ["gifts", "gift"],
    ],
  },
];
const templates = (): Template[] =>
  TEMPLATE_DATA.map((template) => {
    const names = (list: TemplateItem[]): TemplateItem[] =>
      list.map(([slug, icon]) => [textOf(`templates.item.${slug}`), icon]);
    return {
      ...template,
      name: textOf(`templates.${template.id}.name`),
      hint: textOf(`templates.${template.id}.hint`),
      income: names(template.income),
      account: names(template.account),
      expense: names(template.expense),
    };
  });
const KINDS = ["income", "account", "expense"] as const;
type TemplateKind = (typeof KINDS)[number];
const kindTitle = (kind: TemplateKind) =>
  kind === "income" ? t("home.incomes") : kind === "account" ? t("home.accounts") : t("home.expenses");
function countsText(template: Template) {
  return KINDS.map((kind) => t(`templates.count.${kind}`, { count: template[kind].length })).join(" · ");
}

// Карточка шаблона: для примера два дохода, два счета и четыре расхода,
// остальное — числом.
function TemplateCard({
  template,
  onOpen,
}: {
  template: Template;
  onOpen: () => void;
}) {
  const shown: [TemplateKind, string][] = [
    ...template.income.slice(0, 2).map(([, icon]) => ["income", icon] as [TemplateKind, string]),
    ...template.account.slice(0, 2).map(([, icon]) => ["account", icon] as [TemplateKind, string]),
    ...template.expense.slice(0, 4).map(([, icon]) => ["expense", icon] as [TemplateKind, string]),
  ];
  const total =
    template.income.length + template.account.length + template.expense.length;
  return (
    <button type="button" className="st-tpl" onClick={onOpen}>
      <span className="st-tpl-head">
        <strong>{template.name}</strong>
        {template.id === "base" && (
          <span className="st-chip is-accent">{t("templates.default")}</span>
        )}
        <ChevronRight className="st-chev" aria-hidden="true" />
      </span>
      <small>{template.hint}</small>
      <span className="st-tpl-icons" aria-hidden="true">
        {shown.map(([kind, icon], index) => (
          <i key={index} className={`is-${kind}`}>
            <Icon name={icon} size={16} />
          </i>
        ))}
        {total > shown.length && <b>+{total - shown.length}</b>}
      </span>
      <span className="st-tpl-counts">{countsText(template)}</span>
    </button>
  );
}

function TemplateSheet({
  template,
  onApply,
  onClose,
}: {
  template: Template;
  onApply: () => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet
      title={t("templates.sheetTitle", { name: template.name })}
      className="st-sheet st-tpl-sheet"
      onClose={onClose}
    >
      <p className="op-date-lead">{template.hint}</p>
      <div className="st-tpl-body" data-scroll>
      {KINDS.map((kind) => (
        <section key={kind}>
          <p className="rp-cap st-tpl-cap">
            {kindTitle(kind)} · {template[kind].length}
          </p>
          <div className="st-tpl-items">
            {template[kind].map(([name, icon]) => (
              <span key={name} className="st-tpl-item">
                <i className={`is-${kind}`} aria-hidden="true">
                  <Icon name={icon} size={14} />
                </i>
                {name}
              </span>
            ))}
          </div>
        </section>
      ))}
      </div>
      <p className="st-sheet-note">
        {t("templates.applyNote")}
      </p>
      <div className="op-sheet-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
        <button type="button" className="op-add" onClick={onApply}>
          {t("templates.apply")}
        </button>
      </div>
    </BottomSheet>
  );
}

interface Props {
  state: FinanceState;
  page: Page;
  team: Team;
  // Демо: настройки глазами участника, а не администратора.
  member: boolean;
  onPage: (page: Page) => void;
  onPreferences: (preferences: Preferences) => void;
  onTeam: (team: Team) => void;
  onBack: () => void;
  onSignIn: () => void;
  onEditHome: () => void;
  onTemplate: (template: Template) => void;
  onHelp: () => void;
  onExport: () => void;
  // «Архив» — экран App: туда ведут и главная, и помощник
  onArchive: () => void;
  // Только демо: вернуть демоданные и выйти к экрану входа
  onReset?: () => void;
  onExitDemo?: () => void;
  // Вкладка «Запланировано»: нажатие на строку, новая строка
  planTab: Plan["mode"];
  onPlanTab: (tab: Plan["mode"]) => void;
  onEditPlan: (plan: Plan) => void;
  onEditAccount: (account: FinanceItem) => void;
  onAddPlan: (mode: Plan["mode"]) => void;
  // Только что сохраненная строка — подсветить в списке
  freshPlan?: string;
  // Метки: false — новое имя не подошло
  onRenameTag: (from: string, to: string) => boolean;
  onBindTag: (name: string, itemId: string | null) => void;
  onDeleteTag: (name: string) => void;
  // «Что запомнил» помощник: магазины, слова и карты
  onMemories: (change: (list: Memory[] | undefined) => Memory[]) => void;
  notify: (message: string, undo?: () => void) => void;
  account?: Account;
  // Чей код-пароль на этом устройстве: «demo» или «u<id>»
  lockScope?: string;
}

export default function Settings({
  state,
  page,
  team,
  member,
  onPage,
  onPreferences,
  onTeam,
  onBack,
  onSignIn,
  onEditHome,
  onTemplate,
  onHelp,
  onExport,
  onArchive,
  onReset,
  onExitDemo,
  planTab,
  onPlanTab,
  onEditPlan,
  onEditAccount,
  onAddPlan,
  freshPlan = "",
  onRenameTag,
  onBindTag,
  onDeleteTag,
  onMemories,
  notify,
  account,
  lockScope = "demo",
}: Props) {
  const preferences = state.preferences;
  const set = (values: Partial<Preferences>) =>
    onPreferences({ ...preferences, ...values });
  const setTeam = (values: Partial<Team>) => onTeam({ ...team, ...values });
  const { spend, keys, keySource } = team;
  // Участники и приглашения с сервера — для администратора, в профиле и «Доступ»
  const [people, setPeople] = useState<Person[] | null>(null);
  const [busy, setBusy] = useState(false);
  const serverAdmin = Boolean(account?.person.admin);
  async function loadPeople() {
    const { members: users, invites } = await admin.people();
    setPeople([...users.map(personOf), ...invites.map(inviteePerson)]);
  }
  useEffect(() => {
    if (serverAdmin && (page === "access" || page === "profile"))
      loadPeople().catch((error: unknown) =>
        notify(error instanceof Error ? error.message : t("access.loadFailed")),
      );
    // Список обновляется при входе на страницу
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, serverAdmin]);
  const members = account ? people ?? [account.person] : team.members;
  // Запрос к серверу из настроек: ошибка — сообщением, повторное нажатие не уходит
  async function remote(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      notify(error instanceof Error ? error.message : t("common.tryAgain"));
    } finally {
      setBusy(false);
    }
  }
  const [sheet, setSheet] = useState<Sheet>("");
  // Браузер готов показать свое окно установки
  const canInstall = useCanInstall();
  const installed = !MOCKUP && isStandalone();
  const [installHelp, setInstallHelp] = useState(false);
  const openInstall = () => {
    setInstallHelp(false);
    setSheet(isIos() ? "install-ios" : "install");
  };
  // Формы входа, регистрации и сброса пароля.
  const [login, setLogin] = useState("");
  const [secret, setSecret] = useState("");
  const [secret2, setSecret2] = useState("");
  const [code, setCode] = useState("");
  const [otp, setOtp] = useState("");
  // Имя и логин: свои в профиле, участника — в «Доступ»
  const [editName, setEditName] = useState("");
  const [editLogin, setEditLogin] = useState("");
  // Приглашение и выданный код.
  const [inviteName, setInviteName] = useState("");
  const [inviteLogin, setInviteLogin] = useState("");
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [memberId, setMemberId] = useState("");
  const [who, setWho] = useState("dmitry");
  const [aiPick, setAiPick] = useState<ProviderId>("deepseek");
  const [model, setModel] = useState(providerOf("deepseek").models[0]?.[0] || "");
  const [aiKey, setAiKey] = useState("");
  const [tpl, setTpl] = useState("base");
  // Новый код-пароль: сколько цифр уже набрано и первый ввод для сверки.
  const [pin, setPin] = useState("");
  const [pinFirst, setPinFirst] = useState("");
  const [bioReady, setBioReady] = useState(false);
  useEffect(() => {
    void biometricAvailable().then(setBioReady);
  }, []);
  const center = preferences.center;
  const active = providerOf(preferences.aiProvider).id;
  // Код включен, только если его хеш есть на этом устройстве
  const password = hasPin(lockScope);
  const bioOn = password && preferences.biometric && hasBiometric(lockScope);
  const alerts = preferences.alerts;
  const time = preferences.repeatTime;
  const summaryTime = preferences.summaryTime;
  const remindTime = preferences.remindTime;
  // Колеса времени: время повторов, итогов или напоминания
  const timeKey = sheet === "summaryTime" || sheet === "remindTime" ? sheet : "repeatTime";
  const [hour, minute] = preferences[timeKey].split(":").map(Number);
  const setTime = (nextHour: number, nextMinute: number) =>
    set({ [timeKey]: `${pad(nextHour)}:${pad(nextMinute)}` });
  const totalCost = spend.reduce((sum, entry) => sum + entry.cost, 0);
  const item = (id: string) => state.items.find((entry) => entry.id === id);
  const flip = (key: AlertKey) =>
    set({ alerts: { ...alerts, [key]: !alerts[key] } });
  // Переход между страницами входа очищает поля.
  function authTo(next: Page) {
    setSecret("");
    setSecret2("");
    setCode("");
    setOtp("");
    onPage(next);
  }
  const newPasswordOk = passwordOk(secret) && secret === secret2;
  // Демо участника: свой профиль без раздела администратора.
  const self = account?.person ?? (member ? demoMembers()[1] : demoMe());
  function centerTo(next: Center) {
    if (next === center) return;
    set({ center: next });
    notify(
      next === "add" ? t("app.centerAdd") : t("settings.centerAssistant"),
    );
  }

  // Сколько меток — только для строки на главной странице настроек
  const tagCount = page === "main" ? tagCounts(state).length : 0;
  // «Запланировано»: ближайшие сверху, суммы операций — за следующий месяц
  const planCount = page === "main" ? planRows(state, "operation").length + planRows(state, "reminder").length : 0;
  const nextMonth = shiftMonth(today.slice(0, 7), 1);
  const inMonth = textOf("format.monthsIn").split(",")[Number(nextMonth.slice(5)) - 1];

  if (page === "login") {
    const submit = (event: FormEvent) => {
      event.preventDefault();
      // Демо: администратор входит еще с кодом из приложения, участник —
      // сразу. Заблокированный видит «Доступ закрыт».
      const person = members.find((entry) => entry.login === login.trim().toLowerCase());
      if (person?.blocked) return authTo("closed");
      if (!person || person.admin) return authTo("totp");
      setSecret("");
      onSignIn();
    };
    return (
      <AuthShell>
        <p className="au-eyebrow">{t("auth.closedAccess")}</p>
        <h1 className="au-title">{t("auth.title")}</h1>
        <p className="au-sub">
          {t("auth.loginHint")}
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
          <button type="button" className="au-link au-forgot" onClick={() => authTo("reset")}>
            {t("auth.forgot")}
          </button>
          <button
            type="submit"
            className="st-primary"
            disabled={!login.trim() || !secret}
          >
            {t("auth.signIn")}
          </button>
        </form>
        <p className="au-alt">
          {t("auth.haveInvite")}
          <button type="button" className="au-link" onClick={() => authTo("register")}>
            {t("auth.register")}
          </button>
        </p>
      </AuthShell>
    );
  }

  if (page === "totp" || page === "totp-setup") {
    const setup = page === "totp-setup";
    const submit = (event: FormEvent) => {
      event.preventDefault();
      setOtp("");
      setSecret("");
      onSignIn();
      if (setup) notify(t("auth.totpEnabled"));
    };
    return (
      <AuthShell>
        <AuthAccount person={demoMe()} onNotYou={() => authTo("login")} />
        <p className="au-eyebrow">
          {setup ? t("auth.adminRequired") : t("auth.step2")}
        </p>
        <h1 className="au-title">
          {setup ? t("auth.connectTotp") : t("auth.totpCode")}
        </h1>
        <p className="au-sub">
          {setup
            ? t("auth.totpWhy")
            : t("auth.totpHint")}
        </p>
        <form className="au-form" onSubmit={submit}>
          {setup && (
            <>
              <p className="au-step">
                <b>1</b>
                {t("auth.scanQr")}
              </p>
              <QrSample />
              <p className="au-key">
                <small>{t("auth.manualKey")}</small>
                <code>JBSW Y3DP EHPK 3PXP K4ZQ</code>
                <button
                  type="button"
                  className="au-link"
                  onClick={() =>
                    void copyText("JBSWY3DPEHPK3PXPK4ZQ", notify, t("auth.keyCopied"))
                  }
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
          <button type="submit" className="st-primary" disabled={otp.length < 6}>
            {setup ? t("auth.enableAndSignIn") : t("auth.confirmAndSignIn")}
          </button>
        </form>
        <p className="au-note">
          {setup
            ? t("auth.totpLostSetup")
            : t("auth.totpLost")}
          <code>reset-2fa --login roman</code>
        </p>
      </AuthShell>
    );
  }

  if (page === "register") {
    const codeOk = code.length === 13;
    const loginOk = LOGIN_RE.test(login.trim().toLowerCase());
    const submit = (event: FormEvent) => {
      event.preventDefault();
      authTo("main");
      onSignIn();
      notify(t("auth.accountCreated"));
    };
    return (
      <AuthShell>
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
          <PasswordFields
            value={secret}
            repeat={secret2}
            onChange={setSecret}
            onRepeat={setSecret2}
          />
          <button
            type="submit"
            className="st-primary"
            disabled={!codeOk || !loginOk || !newPasswordOk}
          >
            {t("auth.createAccount")}
          </button>
        </form>
        <p className="au-alt">
          {t("auth.haveAccount")}
          <button type="button" className="au-link" onClick={() => authTo("login")}>
            {t("auth.signIn")}
          </button>
        </p>
      </AuthShell>
    );
  }

  if (page === "reset") {
    const codeOk = code.length === 13;
    const submit = (event: FormEvent) => {
      event.preventDefault();
      authTo("login");
      notify(t("auth.passwordChanged"));
    };
    return (
      <AuthShell>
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
          <button
            type="submit"
            className="st-primary"
            disabled={!login.trim() || !codeOk || !newPasswordOk}
          >
            {t("auth.changePassword")}
          </button>
        </form>
        <p className="au-note">
          {t("auth.resetNote")}
        </p>
        <button type="button" className="au-text" onClick={() => authTo("login")}>
          {t("auth.backToSignIn")}
        </button>
      </AuthShell>
    );
  }

  if (page === "closed")
    return (
      <AuthShell>
        <AuthAccount person={demoMembers()[2]} onNotYou={() => authTo("login")} />
        <span className="au-state is-closed" aria-hidden="true">
          <LockKeyhole />
        </span>
        <h1 className="au-title">{t("auth.closedTitle")}</h1>
        <p className="au-sub">
          {t("auth.closedHint")}
        </p>
        <button type="button" className="st-primary" onClick={() => authTo("login")}>
          {t("auth.otherLogin")}
        </button>
      </AuthShell>
    );

  const joined = members.filter((entry) => !entry.invited).length;
  if (page === "profile")
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("profile.title")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          <div className="st-me">
            <Avatar person={self} large />
            <strong>{self.name}</strong>
            <small>{t("auth.login")} {self.login}</small>
            <span className="st-chips">
              {self.admin ? (
                <>
                  <span className="st-chip is-accent">{t("access.admin")}</span>
                  <span className="st-chip">
                    <ShieldCheck aria-hidden="true" />
                    {t("auth.totpCode")}
                  </span>
                </>
              ) : (
                <span className="st-chip">{t("profile.memberSince", { date: self.since })}</span>
              )}
            </span>
          </div>
          <Caption>{t("profile.signIn")}</Caption>
          <div className="st-group">
            <Row
              icon={<UserPen />}
              label={t("profile.nameLogin")}
              chevron
              onClick={() => {
                setEditName(self.name);
                setEditLogin(self.login);
                setCode("");
                setSheet("rename");
              }}
            />
            <Row
              icon={<KeyRound />}
              label={t("auth.changePassword")}
              chevron
              onClick={() => {
                setSecret("");
                setSecret2("");
                setCode("");
                setSheet("password");
              }}
            />
            {self.admin && (account?.totp ?? true) && (
              <Row
                icon={<ShieldCheck />}
                label={t("auth.totpCode")}
                sub={t("profile.newPhone")}
                value={t("common.onOne")}
              />
            )}
          </div>
          {self.admin && (
            <>
              <Caption>{t("access.admin")}</Caption>
              <div className="st-group">
                <Row
                  icon={<Users />}
                  label={t("access.title")}
                  sub={
                    account && !people
                      ? t("access.summary")
                      : t("access.summaryCount", { count: joined })
                  }
                  chevron
                  onClick={() => onPage("access")}
                />
              </div>
            </>
          )}
          <div className="st-group st-gap">
            <Row
              label={t("lock.signOut")}
              center
              onClick={() =>
                account ? account.onLogout() : onExitDemo ? onExitDemo() : authTo("login")
              }
            />
            {/* Администратора удаляет только команда на сервере: строки нет, сказано ниже */}
            {!self.admin && (
              <Row
                label={t("profile.delete")}
                danger
                onClick={() => {
                  setCode("");
                  setSheet("delete-account");
                }}
              />
            )}
          </div>
          <p className="st-hint">
            {self.admin
              ? t("profile.storedAdmin")
              : t("profile.storedMember")}
          </p>
        </div>
        {sheet === "delete-account" && (
          <BottomSheet title={t("profile.deleteQ")} className="st-sheet" onClose={() => setSheet("")}>
            <p className="op-del-text">
              {t("profile.deleteHint")}
            </p>
            {account && (
              <div className="au-form st-del-form">
                <Field
                  label={t("profile.confirmPassword")}
                  type="password"
                  autoComplete="current-password"
                  value={code}
                  onChange={setCode}
                />
              </div>
            )}
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="op-add op-danger"
                disabled={busy || (Boolean(account) && !code)}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    return notify(t("settings.demoNoDelete"));
                  }
                  void remote(() => account.deleteAccount(code));
                }}
              >
                {t("common.delete")}
              </button>
            </div>
          </BottomSheet>
        )}
        {sheet === "rename" && (() => {
          const name = editName.trim().replace(/\s+/g, " ");
          const login = editLogin.trim().toLowerCase();
          const loginChanged = login !== self.login;
          const nameOk = Boolean(name) && name.length <= 60;
          const loginOk = LOGIN_RE.test(login);
          return (
            <BottomSheet title={t("profile.nameLogin")} className="st-sheet" onClose={() => setSheet("")}>
              <div className="au-form">
                <Field label={t("access.name")} autoComplete="name" value={editName} onChange={setEditName} />
                <Field
                  label={t("auth.login")}
                  autoComplete="username"
                  value={editLogin}
                  onChange={setEditLogin}
                  hint={t("access.loginHint")}
                  error={editLogin && !loginOk ? t("access.loginHint") : undefined}
                />
                {loginChanged && (
                  <Field
                    label={t("profile.passwordForLogin")}
                    type="password"
                    autoComplete="current-password"
                    value={code}
                    onChange={setCode}
                  />
                )}
              </div>
              {loginChanged && <p className="st-sheet-note">{t("profile.loginNote")}</p>}
              <div className="op-sheet-actions">
                <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="op-add"
                  disabled={busy || !nameOk || !loginOk || (loginChanged && Boolean(account) && !code)}
                  onClick={() => {
                    if (!account) {
                      setSheet("");
                      return notify(t("profile.demoRename"));
                    }
                    void remote(async () => {
                      await account.updateProfile(
                        loginChanged ? { name, login, currentPassword: code } : { name },
                      );
                      setSheet("");
                      notify(loginChanged ? t("profile.loginChanged", { login }) : t("profile.saved"));
                    });
                  }}
                >
                  {t("common.save")}
                </button>
              </div>
            </BottomSheet>
          );
        })()}
        {sheet === "password" && (
          <BottomSheet
            title={t("auth.changePassword")}
            className="st-sheet"
            onClose={() => setSheet("")}
          >
            <div className="au-form">
              <Field
                label={t("profile.currentPassword")}
                type="password"
                autoComplete="current-password"
                value={code}
                onChange={setCode}
              />
              <PasswordFields
                label={t("auth.newPassword")}
                value={secret}
                repeat={secret2}
                onChange={setSecret}
                onRepeat={setSecret2}
              />
            </div>
            <p className="st-sheet-note">
              {t("profile.otherSessions")}
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="op-add"
                disabled={busy || !code || !newPasswordOk}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    notify(t("profile.passwordChanged"));
                    return;
                  }
                  void remote(async () => {
                    await account.changePassword(code, secret);
                    setSheet("");
                    notify(t("profile.passwordChangedOthers"));
                  });
                }}
              >
                {t("common.save")}
              </button>
            </div>
          </BottomSheet>
        )}
      </section>
    );

  if (page === "access") {
    const people = members.filter((entry) => !entry.invited);
    const invites = members.filter((entry) => entry.invited);
    const chosen = members.find((entry) => entry.id === memberId);
    const newLogin = inviteLogin.trim().toLowerCase();
    const taken = members.some((entry) => entry.login === newLogin);
    const issue = (kind: IssuedCode["kind"], person: Person) => {
      if (!account) {
        setIssued({ kind, person, code: randomCode(kind === "invite" ? "EVC" : "RST") });
        setSheet("code");
        return;
      }
      // Сервер: новый код приглашения или код сброса пароля
      void remote(async () => {
        if (kind === "invite") {
          const { invite, code: issuedCode } = await admin.renew(apiId(person));
          setIssued({ kind, person, code: issuedCode, until: untilText(invite.expiresAt) });
        } else {
          const { code: issuedCode } = await admin.resetCode(apiId(person));
          setIssued({ kind, person, code: issuedCode });
        }
        setSheet("code");
        await loadPeople();
      });
    };
    const update = (person: Person, values: Partial<Person>) =>
      setTeam({
        members: members.map((entry) =>
          entry.id === person.id ? { ...entry, ...values } : entry,
        ),
      });
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("access.title")} onBack={() => onPage("profile")} />
        <div className="st-scroll">
          <Caption>{t("access.members")}</Caption>
          <div className="st-group">
            {people.map((person) => (
              <button
                type="button"
                key={person.id}
                className="st-person st-member"
                onClick={() => {
                  // Свои имя, логин и пароль — в «Профиль»
                  if (person.id === self.id) return onPage("profile");
                  setMemberId(person.id);
                  setSheet("member");
                }}
              >
                <Avatar person={person} />
                <span className="st-person-text">
                  <strong>
                    {person.name}
                    {person.admin && <span className="st-chip is-accent">{t("access.admin")}</span>}
                  </strong>
                  <small className={person.blocked ? "is-blocked" : ""}>
                    {person.blocked ? t("access.loginClosed", { login: person.login }) : person.login}
                  </small>
                </span>
                {person.id !== self.id && (
                  <ChevronRight className="st-chev" aria-hidden="true" />
                )}
              </button>
            ))}
          </div>
          {invites.length > 0 && (
            <>
              <Caption>{t("access.invites")}</Caption>
              <div className="st-group">
                {invites.map((person) => (
                  <button
                    type="button"
                    key={person.id}
                    className="st-person st-member"
                    onClick={() => {
                      setMemberId(person.id);
                      setSheet("member");
                    }}
                  >
                    <Avatar person={person} />
                    <span className="st-person-text">
                      <strong>{person.name}</strong>
                      <small>
                        {t("access.loginCode", { login: person.login, until: person.invited })}
                      </small>
                    </span>
                    <ChevronRight className="st-chev" aria-hidden="true" />
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="st-group st-gap">
            <Row
              icon={<UserPlus />}
              label={t("access.invite")}
              accent
              onClick={() => {
                setInviteName("");
                setInviteLogin("");
                setSheet("invite");
              }}
            />
          </div>
          <p className="st-hint">
            {t("access.note")}
          </p>
        </div>
        {sheet === "invite" && (
          <BottomSheet title={t("access.invite")} className="st-sheet" onClose={() => setSheet("")}>
            <div className="au-form">
              <Field
                label={t("access.name")}
                autoComplete="off"
                placeholder={t("access.namePlaceholder")}
                value={inviteName}
                onChange={setInviteName}
              />
              <Field
                label={t("auth.login")}
                autoComplete="off"
                placeholder={t("access.loginPlaceholder")}
                value={inviteLogin}
                onChange={setInviteLogin}
                hint={t("access.loginHint")}
                error={taken ? t("errors.admin.login_taken") : undefined}
              />
            </div>
            <p className="st-sheet-note">
              {t("access.inviteNote")}
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="op-add"
                disabled={busy || !inviteName.trim() || !LOGIN_RE.test(newLogin) || taken}
                onClick={() => {
                  if (account)
                    return void remote(async () => {
                      const { invite, code: issuedCode } = await admin.invite(
                        inviteName.trim(),
                        newLogin,
                      );
                      setIssued({
                        kind: "invite",
                        person: inviteePerson(invite),
                        code: issuedCode,
                        until: untilText(invite.expiresAt),
                      });
                      setSheet("code");
                      await loadPeople();
                    });
                  const person: Person = {
                    id: `p-${newLogin}`,
                    name: inviteName.trim(),
                    login: newLogin,
                    tone: "s1",
                    invited: t("people.until", { date: dayMonth("2026-12-07") }),
                  };
                  setTeam({
                    members: [...members, person],
                    spend: [
                      ...spend,
                      { id: person.id, cost: 0, tokens: 0, requests: 0, limit: 100, open: false },
                    ],
                  });
                  issue("invite", person);
                }}
              >
                {t("access.createCode")}
              </button>
            </div>
          </BottomSheet>
        )}
        {sheet === "member" && chosen && (
          <BottomSheet title={chosen.name} className="st-sheet" onClose={() => setSheet("")}>
            <p className="st-member-meta">
              {t("auth.login")} <b>{chosen.login}</b> ·{" "}
              {chosen.invited
                ? t("access.invitation", { until: chosen.invited })
                : t("access.since", { date: chosen.since })}
            </p>
            <div className="st-group">
              {chosen.invited ? (
                <>
                  <Row
                    icon={<RotateCcw />}
                    label={t("access.newInviteCode")}
                    sub={t("access.oldStops")}
                    onClick={() => issue("invite", chosen)}
                  />
                  <Row
                    label={t("access.revoke")}
                    danger
                    onClick={() => {
                      if (account)
                        return void remote(async () => {
                          await admin.revoke(apiId(chosen));
                          await loadPeople();
                          setSheet("");
                          notify(t("access.revoked", { name: chosen.name }));
                        });
                      setTeam({
                        members: members.filter((entry) => entry.id !== chosen.id),
                        spend: spend.filter((entry) => entry.id !== chosen.id),
                      });
                      setSheet("");
                      notify(t("access.revoked", { name: chosen.name }));
                    }}
                  />
                </>
              ) : (
                <>
                  <Row
                    icon={<UserPen />}
                    label={t("access.rename")}
                    sub={t("access.renameHint")}
                    onClick={() => {
                      setEditName(chosen.name);
                      setEditLogin(chosen.login);
                      setSheet("member-rename");
                    }}
                  />
                  <Row
                    icon={<KeyRound />}
                    label={t("access.resetCode")}
                    sub={t("access.resetHint")}
                    onClick={() => issue("reset", chosen)}
                  />
                  <Row
                    icon={chosen.blocked ? <LockKeyholeOpen /> : <LockKeyhole />}
                    label={chosen.blocked ? t("access.open") : t("access.close")}
                    sub={
                      chosen.blocked
                        ? t("access.canSignIn")
                        : t("access.closeHint")
                    }
                    onClick={() => {
                      if (account)
                        return void remote(async () => {
                          await admin.block(apiId(chosen), !chosen.blocked);
                          await loadPeople();
                          setSheet("");
                          notify(
                            chosen.blocked
                              ? t("access.opened", { name: chosen.name })
                              : t("access.closed", { name: chosen.name }),
                          );
                        });
                      update(chosen, { blocked: !chosen.blocked });
                      setSheet("");
                      notify(
                        chosen.blocked
                          ? t("access.opened", { name: chosen.name })
                          : t("access.closed", { name: chosen.name }),
                      );
                    }}
                  />
                  <Row
                    label={t("access.deleteMember")}
                    danger
                    onClick={() => setSheet("delete-member")}
                  />
                </>
              )}
            </div>
          </BottomSheet>
        )}
        {sheet === "member-rename" && chosen && (() => {
          const name = editName.trim().replace(/\s+/g, " ");
          const login = editLogin.trim().toLowerCase();
          const loginChanged = login !== chosen.login;
          const busyLogin = loginChanged && members.some((entry) => entry.login === login);
          const ok = Boolean(name) && name.length <= 60 && LOGIN_RE.test(login) && !busyLogin;
          const done = () => {
            setSheet("");
            notify(
              loginChanged
                ? t("access.renamedLogin", { login })
                : t("access.renamed", { name }),
            );
          };
          return (
            <BottomSheet title={t("access.rename")} className="st-sheet" onClose={() => setSheet("member")}>
              <div className="au-form">
                <Field label={t("access.name")} autoComplete="off" value={editName} onChange={setEditName} />
                <Field
                  label={t("auth.login")}
                  autoComplete="off"
                  value={editLogin}
                  onChange={setEditLogin}
                  hint={t("access.loginHint")}
                  error={busyLogin ? t("errors.admin.login_taken") : undefined}
                />
              </div>
              <p className="st-sheet-note">{t("access.renameNote")}</p>
              <div className="op-sheet-actions">
                <button type="button" className="op-cancel" onClick={() => setSheet("member")}>
                  {t("common.cancel")}
                </button>
                <button
                  type="button"
                  className="op-add"
                  disabled={busy || !ok}
                  onClick={() => {
                    if (account)
                      return void remote(async () => {
                        await admin.rename(apiId(chosen), { name, login });
                        await loadPeople();
                        done();
                      });
                    update(chosen, { name, login });
                    done();
                  }}
                >
                  {t("common.save")}
                </button>
              </div>
            </BottomSheet>
          );
        })()}
        {sheet === "delete-member" && chosen && (
          <BottomSheet title={t("access.deleteQ", { name: chosen.name })} className="st-sheet" onClose={() => setSheet("")}>
            <p className="op-del-text">
              {t("access.deleteLead")} <b>{chosen.login}</b> {t("access.deleteRest")}
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="op-add op-danger"
                disabled={busy}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    return notify(t("settings.demoNoDelete"));
                  }
                  void remote(async () => {
                    await admin.remove(apiId(chosen));
                    await loadPeople();
                    setSheet("");
                    notify(t("access.deleted", { name: chosen.name }));
                  });
                }}
              >
                {t("common.delete")}
              </button>
            </div>
          </BottomSheet>
        )}
        {sheet === "code" && issued && (
          <CodeSheet issued={issued} notify={notify} onClose={() => setSheet("")} />
        )}
      </section>
    );
  }

  if (page === "assistant") {
    const mine = spend.find((entry) => entry.id === (member ? "maria" : "me"))!;
    const tokens = spend.reduce((sum, entry) => sum + entry.tokens, 0);
    const calls = spend.reduce((sum, entry) => sum + entry.requests, 0);
    const rubles = Math.round(((totalCost / 100) * USD_RUB) / 10) * 10;
    const person = members.find((entry) => entry.id === who);
    const personSpend = spend.find((entry) => entry.id === who);
    const remembered = liveMemories(state).length;
    const memory = (
      <>
        <Caption>{t("memory.caption")}</Caption>
        <div className="st-group">
          <Row
            icon={<PanelBottom />}
            label={t("memory.cards")}
            sub={t("memory.cardsHint")}
            toggle={preferences.memoryCards}
            onClick={() => set({ memoryCards: !preferences.memoryCards })}
          />
          <Row
            icon={<Bookmark />}
            label={t("memory.all")}
            sub={t("memory.allHint")}
            value={remembered ? remembered.toLocaleString(locale()) : undefined}
            chevron
            onClick={() => onPage("memory")}
          />
        </div>
        <p className="st-hint">{t("memory.note")}</p>
      </>
    );
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("nav.assistant")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          <Caption>{t("settings.centerButton")}</Caption>
          <div
            className="st-group"
            role="radiogroup"
            aria-label={t("settings.centerButton")}
          >
            <Option
              mark={
                <span className="st-icon" aria-hidden="true">
                  <Mic />
                </span>
              }
              label={t("nav.assistant")}
              sub={t("settings.centerAssistantHint")}
              on={center === "assistant"}
              onClick={() => centerTo("assistant")}
            />
            <Option
              mark={
                <span className="st-icon" aria-hidden="true">
                  <Plus />
                </span>
              }
              label={t("nav.add")}
              sub={t("settings.centerAddHint")}
              on={center === "add"}
              onClick={() => centerTo("add")}
            />
          </div>
          {center === "assistant" && (
            <div className="st-group">
              <Row
                icon={<AudioLines />}
                label={t("settings.voiceOnOpen")}
                sub={t(preferences.voiceOnOpen ? "settings.voiceOnOpenOn" : "settings.voiceOnOpenOff")}
                toggle={preferences.voiceOnOpen}
                onClick={() => set({ voiceOnOpen: !preferences.voiceOnOpen })}
              />
            </div>
          )}
          {/* Что помощник делает только после «Подтвердить»; у всех строк
              один значок — это один вид настройки */}
          <Caption>{t("settings.confirm.caption")}</Caption>
          <div className="st-group" role="group" aria-label={t("settings.confirm.caption")}>
            {CONFIRM_KEYS.map((key) => {
              const required = ["editOne", "editMany", "deleteOps", "itemDelete", "tagMerge", "template"].includes(key);
              return (
                <Row
                  key={key}
                  icon={<BadgeCheck />}
                  label={t(`settings.confirm.${key}`)}
                  sub={required ? t("settings.confirm.required") : key === "record" ? t("settings.confirm.recordHint") : undefined}
                  disabled={required}
                  toggle={required || preferences.confirm[key]}
                  onClick={() => set({ confirm: { ...preferences.confirm, [key]: !preferences.confirm[key] } })}
                />
              );
            })}
          </div>
          <p className="st-hint">{t("settings.confirm.hint")}</p>
          {account ? (
            <>
              <AccountAi
                account={account}
                center={center}
                onProvider={(provider) => set({ aiProvider: provider })}
                onPage={onPage}
                notify={notify}
              />
              {memory}
              <Caption>{t("sms.caption")}</Caption>
              <div className="st-group">
                <Row icon={<MessageSquareText />} label={t("sms.title")} sub={t("sms.rowHint")} chevron onClick={() => onPage("sms")} />
              </div>
            </>
          ) : (
          <>
          {memory}
          <Caption>{t("ai.forAssistant")}</Caption>
          <div
            className={`st-group ${center === "add" ? "is-off" : ""}`}
            role="radiogroup"
            aria-label={t("ai.forAssistant")}
          >
            {member ? (
              <>
                <Option
                  mark={<Avatar person={demoMe()} />}
                  label={t("ai.adminKey")}
                  sub={t("ai.openedBy", { name: demoMe().name })}
                  on={keySource === "admin"}
                  onClick={() => setTeam({ keySource: "admin" })}
                />
                <Option
                  mark={
                    <span className="st-icon" aria-hidden="true">
                      <KeyRound />
                    </span>
                  }
                  label={t("ai.ownKey")}
                  sub={t("ai.ownKeyHint")}
                  on={keySource === "own"}
                  onClick={() => onPage("connect")}
                />
              </>
            ) : (
              <>
                {keys.map((key) => (
                  <Option
                    key={key.provider}
                    mark={<ProviderMark id={key.provider} />}
                    label={providerOf(key.provider).name}
                    sub={t("ai.modelKey", { model: key.model, tail: key.tail })}
                    on={active === key.provider}
                    onClick={() => set({ aiProvider: key.provider })}
                  />
                ))}
                <Row
                  icon={<Plus />}
                  label={t("ai.connectService")}
                  accent
                  onClick={() => onPage("connect")}
                />
              </>
            )}
          </div>
          {member ? (
            <>
              <Caption>{t("ai.spendFor", { month: inPhrase(demoMonths().now) })}</Caption>
              <div className="st-group">
                <div className="st-total">
                  <small>{t("ai.onAdminKeys")}</small>
                  <b>
                    {usd(mine.cost)} <span>{t("stats.ofPlan", { plan: usd(mine.limit, true) })}</span>
                  </b>
                  <span className="st-meter" aria-hidden="true">
                    <i
                      style={{
                        width: `${Math.round((mine.cost / mine.limit) * 100)}%`,
                      }}
                    />
                  </span>
                  <span>
                    {tokensText(mine.tokens)} · {callsText(mine.requests)}
                  </span>
                </div>
              </div>
              <p className="st-hint">
                {t("ai.demoLimitNote")}
              </p>
            </>
          ) : (
            <>
              <Caption>{t("ai.spendOnYourKeys")}</Caption>
              <div className="st-group">
                <div className="st-total">
                  <small>{t("ai.allMembers", { month: demoMonths().now })}</small>
                  <b>
                    {usd(totalCost)} <span>{money(rubles * 100)}</span>
                  </b>
                  <span>
                    {tokensText(tokens)} · {callsText(calls)}
                  </span>
                </div>
                {spend.map((entry) => {
                  const owner = members.find((item) => item.id === entry.id);
                  if (!owner) return null;
                  return (
                    <SpendRow
                      key={entry.id}
                      person={owner}
                      spend={entry}
                      onOpen={
                        entry.id === "me"
                          ? undefined
                          : () => {
                              setWho(entry.id);
                              setSheet("person");
                            }
                      }
                    />
                  );
                })}
              </div>
              <p className="st-hint">
                {t("ai.priceNote")}
              </p>
            </>
          )}
          </>
          )}
        </div>
        {sheet === "person" && person && personSpend && (
          <PersonSheet
            person={person}
            spend={personSpend}
            onClose={() => setSheet("")}
            onSave={(next) => {
              setTeam({
                spend: spend.map((entry) => (entry.id === next.id ? next : entry)),
              });
              setSheet("");
              notify(
                next.open
                  ? t("common.saved")
                  : t("ai.closedFor", { name: person.name }),
              );
            }}
          />
        )}
      </section>
    );
  }

  if (page === "sms" && account) {
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("sms.title")} onBack={() => onPage("assistant")} />
        <div className="st-scroll">
          <SmsImport notify={notify} onPage={onPage} onCreated={account?.reloadSettings} />
        </div>
      </section>
    );
  }

  if ((page === "sms-ios" || page === "sms-android") && account) {
    const kind = page === "sms-ios" ? "ios" : "droid";
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t(`sms.${kind}.title`)} onBack={() => onPage("sms")} />
        <div className="st-scroll">
          <SmsGuide kind={kind} />
        </div>
      </section>
    );
  }

  if (page === "connect" && account) {
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("ai.connectTitle")} onBack={() => onPage("assistant")} />
        <div className="st-scroll">
          <AccountConnect
            account={account}
            onProvider={(provider) => set({ aiProvider: provider })}
            onDone={() => onPage("assistant")}
            notify={notify}
          />
        </div>
      </section>
    );
  }

  if (page === "connect") {
    const current = providerOf(aiPick);
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("ai.connectTitle")} onBack={() => onPage("assistant")} />
        <div className="st-scroll">
          <Caption>{t("ai.service")}</Caption>
          <div className="st-group" role="radiogroup" aria-label={t("ai.service")}>
            {PROVIDERS.map((entry) => (
              <Option
                key={entry.id}
                mark={<ProviderMark id={entry.id} />}
                label={entry.name}
                sub={entry.company === entry.name ? undefined : entry.company}
                on={aiPick === entry.id}
                onClick={() => {
                  setAiPick(entry.id);
                  setModel(entry.models[0]?.[0] || "");
                }}
              />
            ))}
          </div>
          {aiPick === "other" && (
            <>
              <Caption>{t("ai.apiUrl")}</Caption>
              <label className="st-field">
                <input
                  type="url"
                  inputMode="url"
                  aria-label={t("ai.apiUrl")}
                  placeholder="https://…/v1"
                />
              </label>
            </>
          )}
          <Caption>{t("ai.apiKey")}</Caption>
          <div className="st-field st-key-field">
            <input
              type="password"
              autoComplete="off"
              aria-label={t("ai.apiKey")}
              placeholder={t("ai.pasteKey")}
              value={aiKey}
              onChange={(event) => setAiKey(event.target.value)}
            />
            <button
              type="button"
              className="st-paste"
              onClick={() => setAiKey("sk-demo-demo-demo-3c9d")}
            >
              <ClipboardPaste aria-hidden="true" />
              {t("ai.paste")}
            </button>
          </div>
          <p className="st-field-hint">
            {aiPick === "other"
              ? t("ai.urlHint")
              : t("ai.whereCabinet", { name: current.name })}
          </p>
          <Caption>{t("ai.model")}</Caption>
          {current.models.length ? (
            <div className="st-group" role="radiogroup" aria-label={t("ai.model")}>
              {current.models.map(([id, hint]) => (
                <Option
                  key={id}
                  label={id}
                  sub={hint}
                  on={model === id}
                  onClick={() => setModel(id)}
                />
              ))}
            </div>
          ) : (
            <label className="st-field">
              <input aria-label={t("ai.model")} placeholder={t("ai.modelPlaceholder")} />
            </label>
          )}
          <button
            type="button"
            className="st-primary st-submit"
            disabled={!aiKey.trim()}
            onClick={() => {
              const connection: Connection = {
                provider: current.id,
                model: model || t("ai.customModel"),
                tail: aiKey.trim().slice(-4),
              };
              setTeam({
                keys: [
                  ...keys.filter((entry) => entry.provider !== current.id),
                  connection,
                ],
                keySource: member ? "own" : keySource,
              });
              set({ aiProvider: current.id });
              setAiKey("");
              onPage("assistant");
              notify(t("ai.works", { name: current.name }));
            }}
          >
            {t("ai.checkAndConnect")}
          </button>
          <p className="st-hint">
            {t("ai.checkShort")}
          </p>
        </div>
      </section>
    );
  }

  if (page === "tags")
    return (
      <TagsPage
        state={state}
        onBack={() => onPage("main")}
        onRename={onRenameTag}
        onBind={onBindTag}
        onDelete={onDeleteTag}
      />
    );

  if (page === "memory")
    return <MemoryPage state={state} onBack={() => onPage("assistant")} onChange={onMemories} notify={notify} />;

  if (page === "templates") {
    const list = templates();
    const chosen = list.find((entry) => entry.id === tpl) || list[0];
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("settings.templates")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          <p className="st-lead">
            {t("templates.intro")}
          </p>
          <div className="st-tpls">
            {list.map((entry) => (
              <TemplateCard
                key={entry.id}
                template={entry}
                onOpen={() => {
                  setTpl(entry.id);
                  setSheet("template");
                }}
              />
            ))}
          </div>
          <p className="st-hint">
            {t("templates.note")}
          </p>
        </div>
        {sheet === "template" && (
          <TemplateSheet
            template={chosen}
            onClose={() => setSheet("")}
            onApply={() => {
              setSheet("");
              onTemplate(chosen);
              notify(t("templates.applied", { name: chosen.name }));
            }}
          />
        )}
      </section>
    );
  }

  if (page === "recurring") {
    const rows = planRows(state, planTab);
    const reminder = planTab === "reminder";
    const ahead = plannedTotals(state, ...monthRange(nextMonth));
    return (
      <section className="settings-screen st st-has-float">
        <ScreenHeader title={t("settings.recurring")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          <div className="op-seg st-plan-seg" role="radiogroup" aria-label={t("settings.recurring")}>
            {(["operation", "reminder"] as const).map((tab) => (
              <button
                type="button"
                key={tab}
                role="radio"
                aria-checked={tab === planTab}
                className={tab === planTab ? "is-on" : ""}
                onClick={() => onPlanTab(tab)}
              >
                {t(`plans.tab.${tab}`)}
              </button>
            ))}
          </div>
          {!reminder && rows.length > 0 && (
            <div className="st-sum">
              <div>
                <small>{t("settings.incomeIn", { month: inMonth })}</small>
                <b className="is-plus">+{rub(Math.round(ahead.income / 100) * 100, state.preferences.currency)}</b>
              </div>
              <div>
                <small>{t("settings.expenseIn", { month: inMonth })}</small>
                <b className="is-minus">−{rub(Math.round(ahead.expense / 100) * 100, state.preferences.currency)}</b>
              </div>
            </div>
          )}
          {!reminder && (
            <div className="st-group st-plan-toggle">
              <Row
                icon={<CalendarCheck2 />}
                label={t("plans.inFeed")}
                sub={t("plans.inFeedHint")}
                toggle={preferences.plannedInFeed}
                onClick={() => set({ plannedInFeed: !preferences.plannedInFeed })}
              />
            </div>
          )}
          {rows.length > 0 && <Caption>{t("settings.upcoming")}</Caption>}
          {rows.length > 0 && (
            <div className="st-group">
              {rows.map((row) => {
                const view = row.plan ? planView(row.plan) : interestView(row.interest);
                const fresh = view.key === freshPlan;
                return (
                  <button
                    type="button"
                    key={view.key}
                    className={`st-rec ${fresh ? "is-fresh" : ""}`}
                    ref={fresh ? (element) => element?.scrollIntoView({ block: "nearest" }) : undefined}
                    onClick={view.open}
                  >
                    <span className={`st-rec-icon is-${view.item?.kind}`} aria-hidden="true">
                      <Icon name={view.item?.icon ?? "star"} size={20} />
                    </span>
                    <span className="st-rec-names">
                      <strong>{view.name}</strong>
                      <small>{view.sub}</small>
                    </span>
                    <span className="st-rec-values">
                      <b className={reminder ? "is-reminder" : view.tone}>{view.sum}</b>
                      {view.alt && <small>{view.alt}</small>}
                      <small>{nextText(row.date)}</small>
                    </span>
                    <ChevronRight className="st-chev" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          <p className="st-hint">
            {rows.length ? t(`plans.hint.${planTab}`, { time }) : t(`plans.empty.${planTab}`)}
          </p>
        </div>
        <footer className="st-float">
          <button type="button" className="st-primary" onClick={() => onAddPlan(planTab)}>
            {t(`plans.add.${planTab}`)}
          </button>
        </footer>
      </section>
    );
  }
  function planView(plan: Plan) {
    const source = item(plan.sourceId);
    const target = item(plan.targetId);
    const income = source?.kind === "income";
    const expense = target?.kind === "expense";
    // Сумма в валюте счета, ниже серым — в основной по последнему курсу
    const currency = currencyOf(income ? target : source);
    const signed = plan.mode === "operation";
    return {
      key: plan.id,
      item: planItem(state, plan),
      name: planName(state, plan),
      sub: planSummary(plan),
      sum: plan.amount ? (signed ? (income ? "+" : expense ? "−" : "") : "") + rub(plan.amount, currency) : t("plans.noAmount"),
      tone: income ? "is-plus" : expense ? "is-minus" : "",
      alt: plan.targetAmount === undefined && plan.amount ? altMoney(state, plan.amount, currency) : undefined,
      open: () => onEditPlan(plan),
    };
  }
  // Проценты и платеж из карточки счета: сумма примерная, нажатие открывает счет
  function interestView(row: InterestPlan) {
    const income = row.side === "asset";
    const sum = rub(row.payment ?? row.interest, currencyOf(row.account));
    return {
      key: row.account.id,
      item: row.side === "debt" ? row.account : (row.item ?? row.account),
      name: interestName(row),
      sub: t("plans.fromAccount", { name: row.account.name }),
      sum: `${row.mode === "reminder" ? "" : income ? "+" : "−"}${sum}`,
      tone: income ? "is-plus" : "is-minus",
      alt: undefined,
      open: () => onEditAccount(row.account),
    };
  }

  // Колеса времени: повторы — на главной настроек, итоги и напоминание — на «Уведомлениях»
  const timeSheet = (sheet === "time" || sheet === "summaryTime" || sheet === "remindTime") && (
        <BottomSheet
          title={
            sheet === "summaryTime"
              ? t("push.summarySheet")
              : sheet === "remindTime"
                ? t("push.remindSheet")
                : t("settings.repeatTime")
          }
          className="st-sheet"
          onClose={() => setSheet("")}
        >
          <div className="st-time">
            <Wheel
              label={t("settings.hours")}
              count={24}
              value={hour}
              onChange={(value) => setTime(value, minute)}
            />
            <span className="st-time-colon" aria-hidden="true">
              :
            </span>
            <Wheel
              label={t("settings.minutes")}
              count={60}
              value={minute}
              onChange={(value) => setTime(hour, value)}
            />
          </div>
          <p className="st-sheet-note">
            {sheet === "summaryTime"
              ? t("push.summaryAt", { time: summaryTime })
              : sheet === "remindTime"
                ? t("push.remindAt", { time: remindTime })
                : t("settings.repeatsAt", { time })}
          </p>
          <button
            type="button"
            className="period-sheet-primary"
            onClick={() => setSheet("")}
          >
            {t("common.done")}
          </button>
        </BottomSheet>
      );

  if (page === "notify")
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("settings.notifications")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          <div className="st-group">
            <Row
              icon={<Bell />}
              label={t("push.send")}
              sub={account ? t("push.allDevices") : undefined}
              toggle={alerts.all}
              onClick={() => flip("all")}
            />
          </div>
          {account && (
            <DevicePush userId={account.userId} notify={notify} onInstall={openInstall} />
          )}
          <Caption>{t("push.what")}</Caption>
          <div className={`st-group ${alerts.all ? "" : "is-off"}`}>
            <Row
              icon={<Repeat2 />}
              label={t("push.repeat")}
              sub={t("push.repeatHint", { time })}
              toggle={alerts.repeat}
              onClick={() => flip("repeat")}
            />
            <Row
              icon={<TriangleAlert />}
              label={t("push.over")}
              sub={t("push.overHint")}
              toggle={alerts.over}
              onClick={() => flip("over")}
            />
            <Row
              icon={<ScrollText />}
              label={t("push.day")}
              sub={t("push.dayHint", { time: summaryTime })}
              toggle={alerts.day}
              onClick={() => flip("day")}
            />
            <Row
              icon={<CalendarDays />}
              label={t("push.week")}
              sub={t("push.weekHint", { time: summaryTime })}
              toggle={alerts.week}
              onClick={() => flip("week")}
            />
            <Row
              icon={<CalendarRange />}
              label={t("push.month")}
              sub={t("push.monthHint", { time: summaryTime })}
              toggle={alerts.month}
              onClick={() => flip("month")}
            />
            <Row
              icon={<PencilLine />}
              label={t("push.remind")}
              sub={t("push.remindHint", { time: remindTime })}
              toggle={alerts.remind}
              onClick={() => flip("remind")}
            />
            {account && (
              <Row
                icon={<MessageSquareText />}
                label={t("push.sms")}
                sub={t("push.smsHint")}
                toggle={alerts.sms}
                onClick={() => flip("sms")}
              />
            )}
          </div>
          <Caption>{t("push.time")}</Caption>
          <div className="st-group">
            <Row
              icon={<Clock3 />}
              label={t("push.summaryTime")}
              sub={account ? t("push.timezone") : undefined}
              value={summaryTime}
              chevron
              onClick={() => setSheet("summaryTime")}
            />
            <Row
              icon={<Clock3 />}
              label={t("push.remindTime")}
              value={remindTime}
              chevron
              onClick={() => setSheet("remindTime")}
            />
          </div>
        </div>
        {timeSheet}
      </section>
    );

  if (page === "password")
    return (
      <section className="settings-screen st">
        <ScreenHeader title={t("settings.passcode.title")} onBack={() => onPage("main")} />
        <div className="st-scroll">
          {password ? (
            <>
              <div className="st-hero">
                <span className="st-hero-icon" aria-hidden="true">
                  <LockKeyhole />
                </span>
                <strong>{t("passcode.on")}</strong>
                <small>{t("passcode.onHint")}</small>
              </div>
              <div className="st-group">
                <Row
                  icon={<KeyRound />}
                  label={t("passcode.change")}
                  chevron
                  onClick={() => onPage("pin")}
                />
                <Row
                  icon={<Timer />}
                  label={t("passcode.grace")}
                  sub={t("passcode.graceHint")}
                  toggle={preferences.gracePeriod}
                  onClick={() => set({ gracePeriod: !preferences.gracePeriod })}
                />
                <Row
                  icon={<Fingerprint />}
                  label={t("passcode.bio")}
                  sub={bioReady ? t("passcode.bioHint") : t("passcode.bioUnavailable")}
                  toggle={bioOn}
                  onClick={() => {
                    if (bioOn) {
                      disableBiometric(lockScope);
                      set({ biometric: false });
                      return;
                    }
                    if (!bioReady)
                      return notify(t("passcode.bioDenied"));
                    enableBiometric(lockScope, account?.person.name ?? "")
                      .then(() => {
                        set({ biometric: true });
                        notify(t("passcode.bioOn"));
                      })
                      .catch(() => notify(t("passcode.bioFailed")));
                  }}
                />
              </div>
              <div className="st-group">
                <Row
                  label={t("passcode.off")}
                  danger
                  onClick={() => {
                    if (!clearPin(lockScope)) return notify(t("passcode.removeFailed"));
                    set({ password: false, biometric: false });
                    notify(t("passcode.turnedOff"));
                  }}
                />
              </div>
            </>
          ) : (
            <>
              <div className="st-hero">
                <span className="st-hero-icon is-off" aria-hidden="true">
                  <LockKeyholeOpen />
                </span>
                <strong>{t("passcode.notSetTitle")}</strong>
                <small>
                  {t("passcode.notSetHint")}
                </small>
              </div>
              <button
                type="button"
                className="st-primary"
                onClick={() => onPage("pin")}
              >
                {t("passcode.setButton")}
              </button>
            </>
          )}
        </div>
      </section>
    );

  if (page === "pin")
    return (
      <section className="settings-screen st st-pin">
        <ScreenHeader
          title={password ? t("passcode.change") : t("passcode.new")}
          onBack={() => {
            setPin("");
            setPinFirst("");
            onPage("password");
          }}
        />
        <div className="st-pin-body">
          <span className="st-hero-icon" aria-hidden="true">
            <LockKeyhole />
          </span>
          <strong>{pinFirst ? t("passcode.repeat") : t("passcode.create")}</strong>
          <small>{pinFirst ? t("passcode.repeatHint") : t("passcode.createHint")}</small>
          <div
            className="st-dots"
            role="status"
            aria-label={t("lock.entered", { count: pin.length })}
          >
            {[0, 1, 2, 3].map((index) => (
              <i key={index} className={index < pin.length ? "is-on" : ""} />
            ))}
          </div>
        </div>
        <div className="op-keys st-keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"].map(
            (key, index) =>
              key ? (
                <button
                  type="button"
                  key={key}
                  aria-label={key === "back" ? t("common.erase") : key}
                  onClick={() => {
                    if (key === "back") return setPin(pin.slice(0, -1));
                    const next = pin + key;
                    if (next.length < 4) return setPin(next);
                    setPin("");
                    if (!pinFirst) return setPinFirst(next);
                    setPinFirst("");
                    if (next !== pinFirst) return notify(t("passcode.mismatch"));
                    const changed = password;
                    void savePin(lockScope, next).then(() => {
                      set({ password: true });
                      onPage("password");
                      notify(changed ? t("passcode.changed") : t("passcode.set"));
                    }, () => notify(t("passcode.saveFailed")));
                  }}
                >
                  {key === "back" ? <Delete aria-hidden="true" /> : key}
                </button>
              ) : (
                <span key={"gap" + index} />
              ),
          )}
        </div>
      </section>
    );

  return (
    <section className="settings-screen st">
      <ScreenHeader title={t("nav.settings")} onBack={onBack} />
      <div className="st-scroll">
        <div className="st-group">
          <button
            type="button"
            className="st-profile"
            onClick={() => onPage("profile")}
          >
            <Avatar person={self} />
            <span className="st-profile-text">
              <strong>{self.name}</strong>
              <small>{t("auth.login")} {self.login}</small>
            </span>
            <ChevronRight className="st-chev" aria-hidden="true" />
          </button>
          <Row
            icon={<MonitorSmartphone />}
            label={t("settings.app")}
            sub={installed ? t("settings.appInstalledHint") : t("settings.appHint")}
            value={installed ? t("settings.installed") : undefined}
            action={installed ? undefined : t("settings.install")}
            onClick={installed ? undefined : openInstall}
          />
        </div>
        <div className="st-group">
          <Row
            icon={<Mic />}
            label={t("nav.assistant")}
            sub={
              center === "add"
                ? t("settings.assistantOff")
                : account
                  ? account.ai?.active
                    ? t("settings.aiSpend", { name: account.ai.active.name, sum: usd(centsOf(account.ai.usage.costMicro)), month: monthLower() })
                    : account.ai?.source === "admin"
                      ? t("assistant.limitThisMonth")
                      : t("settings.needKey")
                  : t("settings.aiSpend", { name: providerOf(active).name, sum: usd(totalCost), month: inPhrase(demoMonths().now) })
            }
            chevron
            onClick={() => onPage("assistant")}
          />
          <Row
            icon={<Pencil />}
            label={t("settings.editHome")}
            chevron
            onClick={onEditHome}
          />
          <Row
            icon={<LayoutTemplate />}
            label={t("settings.templates")}
            sub={t("settings.templatesHint")}
            chevron
            onClick={() => onPage("templates")}
          />
          <Row
            icon={<Hash />}
            label={t("settings.tags")}
            sub={t("settings.tagsHint")}
            value={String(tagCount)}
            chevron
            onClick={() => onPage("tags")}
          />
          <Row
            icon={<Archive />}
            label={t("archive.title")}
            sub={t("archive.settingsHint")}
            value={String(archivedOf(state).length)}
            chevron
            onClick={onArchive}
          />
        </div>
        <Caption>{t("settings.recurring")}</Caption>
        <div className="st-group">
          <Row
            icon={<Repeat2 />}
            label={t("plans.all")}
            value={String(planCount)}
            chevron
            onClick={() => onPage("recurring")}
          />
          <Row
            icon={<Clock3 />}
            label={t("settings.defaultTime")}
            value={time}
            chevron
            onClick={() => setSheet("time")}
          />
        </div>
        <Caption>{t("settings.main")}</Caption>
        <div className="st-group">
          <Row
            icon={<Coins />}
            label={t("settings.mainCurrency")}
            value={preferences.currency}
            chevron
            onClick={() => setSheet("currency")}
          />
          <Row
            icon={<Globe />}
            label={t("settings.language")}
            value={LANGUAGES.find((entry) => entry.id === preferences.language)!.name}
            chevron
            onClick={() => setSheet("lang")}
          />
          <Row
            icon={<Bell />}
            label={t("settings.notifications")}
            value={alerts.all ? t("common.onMany") : t("common.offMany")}
            chevron
            onClick={() => onPage("notify")}
          />
          <Row
            icon={<KeyRound />}
            label={t("settings.passcode.title")}
            value={password ? t("common.onOne") : t("passcode.notSet")}
            chevron
            onClick={() => onPage("password")}
          />
          <Row
            icon={<ArrowDownToLine />}
            label={t("app.export")}
            chevron
            onClick={onExport}
          />
        </div>
        <Caption>{t("settings.period")}</Caption>
        <div className="st-group">
          <Row
            icon={<CalendarDays />}
            label={t("plate.period")}
            value={periods().find((entry) => entry.id === preferences.period)!.name}
            chevron
            onClick={() => setSheet("period")}
          />
          <Row
            icon={<CalendarRange />}
            label={t("settings.start")}
            value={`${dayMonth(preferences.startDate)} ${preferences.startDate.slice(0, 4)}`}
            chevron
            onClick={() => setSheet("start")}
          />
        </div>
        <Caption>{t("settings.look")}</Caption>
        <div className="st-group">
          <Row
            icon={<Palette />}
            label={t("settings.colorOver")}
            sub={t("settings.colorOverHint")}
            toggle={preferences.colorOverspend}
            onClick={() => set({ colorOverspend: !preferences.colorOverspend })}
          />
          <Row
            icon={<Volume2 />}
            label={t("settings.sounds")}
            sub={t("settings.soundsHint")}
            toggle={preferences.sounds}
            onClick={() => set({ sounds: !preferences.sounds })}
          />
        </div>
        <Caption>{t("settings.support")}</Caption>
        <div className="st-group">
          <Row
            icon={<CircleHelp />}
            label={t("help.title")}
            value={t("settings.howTo")}
            chevron
            onClick={onHelp}
          />
          <Row
            icon={<Cloud />}
            label={t("settings.sync")}
            value={account ? account.syncLabel : t("format.todayDate", { date: "19:56" })}
            onClick={() =>
              account ? account.onSync() : notify(t("settings.demoSaved"))
            }
          />
        </div>
        {onReset && (
          <button type="button" className="settings-reset" onClick={onReset}>
            <RotateCcw size={15} />
            {t("settings.restoreDemo")}
          </button>
        )}
        {onExitDemo && (
          <button type="button" className="settings-reset" onClick={onExitDemo}>
            <LogOut size={15} />
            {t("settings.exitDemo")}
          </button>
        )}
      </div>
      {sheet === "currency" && (
        <Choice
          title={t("settings.mainCurrency")}
          value={preferences.currency}
          note={t("settings.currencyNote")}
          options={CURRENCIES.map((entry) => ({
            id: entry.id,
            name: currencyName(entry.id),
            hint: entry.id,
            sign: entry.sign,
          }))}
          onPick={(id) => {
            set({ currency: id as Preferences["currency"] });
            setSheet("");
            notify(t("settings.currencySet"));
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "lang" && (
        <Choice
          title={t("settings.language")}
          value={preferences.language}
          options={LANGUAGES}
          onPick={(id) => {
            set({ language: id as Preferences["language"] });
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "period" && (
        <Choice
          title={t("settings.period")}
          value={preferences.period}
          options={periods()}
          note={t("settings.periodNote")}
          onPick={(id) => {
            set({ period: id as Preferences["period"] });
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "start" && (
        <DateSheet
          title={t("settings.start")}
          value={preferences.startDate}
          caption={t("settings.startCaption")}
          hint={t("settings.startHint")}
          onPick={(date) => {
            set({ startDate: date });
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {timeSheet}
      {(sheet === "install" || sheet === "install-ios") && (
        <BottomSheet
          title={sheet === "install" ? t("install.title") : t("install.iphone")}
          className="st-sheet st-install"
          onClose={() => setSheet("")}
        >
          <div className="st-app">
            <BrandIcon />
            <span>
              <strong>Evercoin</strong>
              <small>{t("install.fromSite")}</small>
            </span>
          </div>
          {sheet === "install" ? (
            <>
              <ul className="st-pros">
                {[
                  t("install.point1"),
                  t("install.point2"),
                  t("install.point3"),
                ].map((text) => (
                  <li key={text}>
                    <Check aria-hidden="true" />
                    {text}
                  </li>
                ))}
              </ul>
              <p className="st-sheet-note">
                {installHelp
                  ? t("install.noPrompt")
                  : t("install.prompt")}
              </p>
              <div className="op-sheet-actions">
                <button
                  type="button"
                  className="op-cancel"
                  onClick={() => setSheet("")}
                >
                  {t("common.close")}
                </button>
                <button
                  type="button"
                  className="op-add st-with-icon"
                  onClick={() => {
                    if (MOCKUP) {
                      setSheet("");
                      return notify(t("install.done"));
                    }
                    if (!canInstall) return setInstallHelp(true);
                    void promptInstall().then((result) => {
                      if (result === "unavailable") return setInstallHelp(true);
                      setSheet("");
                      if (result === "accepted") notify(t("install.done"));
                    });
                  }}
                >
                  <Download aria-hidden="true" />
                  {t("settings.install")}
                </button>
              </div>
            </>
          ) : (
            <>
              <ol className="st-steps">
                <li>
                  {t("install.openIn")} <b>Safari</b>.
                </li>
                <li>
                  {t("install.tap")}{" "}
                  <span className="st-key">
                    <Share aria-hidden="true" />
                    {t("install.share")}
                  </span>{" "}
                  {t("install.bottom")}
                </li>
                <li>
                  {t("install.choose")}{" "}
                  <span className="st-key">
                    <SquarePlus aria-hidden="true" />
                    {t("install.homeScreen")}
                  </span>
                </li>
                <li>
                  {t("install.tap")} <span className="st-key">{t("nav.add")}</span> {t("install.topRight")}
                </li>
              </ol>
              <p className="st-sheet-note">
                {t("install.iosNote")}
              </p>
              <button
                type="button"
                className="period-sheet-primary"
                onClick={() => setSheet("")}
              >
                {t("install.ok")}
              </button>
            </>
          )}
        </BottomSheet>
      )}
    </section>
  );
}
