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
  Bell,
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
  Coins,
  Delete,
  Download,
  Fingerprint,
  Globe,
  Hourglass,
  KeyRound,
  LayoutTemplate,
  LockKeyhole,
  LockKeyholeOpen,
  Mic,
  MonitorSmartphone,
  Send,
  Smartphone,
  Palette,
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
  UserPlus,
  Users,
  Volume2,
  ArrowDownToLine,
  LogOut,
} from "lucide-react";
import {
  CURRENCIES,
  today,
  type AlertKey,
  type Entry,
  type FinanceState,
  type Preferences,
} from "./data";
import { AppIcon, BottomSheet, Icon, ScreenHeader } from "./ui";
import { DateSheet, dayMonth, plural, rub } from "./OperationSheets";
import { nextDates, repeatSummary } from "./RepeatSheet";
import { capital, monthRange, shiftDays, shiftMonth } from "./period";
import {
  biometricAvailable,
  clearPin,
  disableBiometric,
  enableBiometric,
  hasBiometric,
  hasPin,
  savePin,
} from "./lock";
import { admin, ai, type AiPerson, type AiProvider, type AiStatus, type ApiInvite, type ApiUser } from "./api";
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
  | "templates";
type Sheet =
  | ""
  | "currency"
  | "lang"
  | "period"
  | "start"
  | "time"
  | "install"
  | "install-ios"
  | "invite"
  | "code"
  | "member"
  | "password"
  | "delete-account"
  | "delete-member"
  | "person"
  | "template";

// В каком месяце: «Доходы в декабре».
const MONTHS_IN = [
  "январе",
  "феврале",
  "марте",
  "апреле",
  "мае",
  "июне",
  "июле",
  "августе",
  "сентябре",
  "октябре",
  "ноябре",
  "декабре",
];

// Дата в этом году — «10 декабря», в другом — цифрами, как на кнопке «Дата».
function nextText(date: string) {
  if (date.slice(0, 4) === today.slice(0, 4)) return dayMonth(date);
  const [year, month, day] = date.split("-");
  return `${day}.${month}.${year}`;
}

const LANGUAGES = [
  { id: "ru", name: "Русский", hint: "Russian" },
  { id: "en", name: "English", hint: "Английский" },
];
const PERIODS = [
  { id: "week", name: "Неделя", hint: "23 – 29 ноября" },
  { id: "month", name: "Месяц", hint: "Ноябрь 2026" },
  { id: "year", name: "Год", hint: "2026 год" },
];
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
const ME: Person = {
  id: "me",
  name: "Роман Буров",
  login: "roman",
  tone: "accent",
  admin: true,
  since: "1 ноября",
};
const MEMBERS: Person[] = [
  ME,
  {
    id: "maria",
    name: "Мария Соколова",
    login: "maria",
    tone: "s7",
    gen: "Марии",
    since: "12 ноября",
  },
  {
    id: "dmitry",
    name: "Дмитрий Орлов",
    login: "dmitry",
    tone: "brown",
    gen: "Дмитрия",
    since: "20 ноября",
  },
  {
    id: "olga",
    name: "Ольга Ковалева",
    login: "olga",
    tone: "s2",
    invited: "до 5 декабря",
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
    invited: `до ${untilText(invite.expiresAt)}`,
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
  deleteAccount: (password: string) => Promise<void>;
  // Помощник: чьим ключом работает, расход; refreshAi — перечитать после изменений
  ai: AiStatus | null;
  refreshAi: () => void;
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
  onClick?: () => void;
}) {
  const isToggle = typeof toggle === "boolean";
  return (
    <button
      type="button"
      className={`st-row ${danger ? "is-danger" : ""} ${center ? "is-center" : ""} ${accent ? "is-accent" : ""}`}
      role={isToggle ? "switch" : undefined}
      aria-checked={isToggle ? toggle : undefined}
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
      notify(error instanceof Error ? error.message : "Не получилось, повторите");
    } finally {
      setBusy(false);
    }
  }
  if (state === null) return null;
  const device =
    state === "on" || state === "off" ? (
      <Row
        icon={<Smartphone />}
        label="Это устройство"
        sub={state === "on" ? "Уведомления приходят сюда" : "Включите, чтобы получать уведомления здесь"}
        toggle={state === "on"}
        onClick={() =>
          void act(async () => {
            if (state === "on") {
              await disablePush();
              setState("off");
              return notify("На этом устройстве уведомления выключены");
            }
            const next = await enablePush(userId);
            setState(next);
            notify(
              next === "on"
                ? "Уведомления включены на этом устройстве"
                : next === "denied"
                  ? "Браузер запретил уведомления — разрешите их в настройках сайта"
                  : "Уведомления не включены",
            );
          })
        }
      />
    ) : state === "install" ? (
      <Row
        icon={<Smartphone />}
        label="Это устройство"
        sub="На iPhone уведомления приходят только в приложение на экране «Домой»"
        action="Установить"
        onClick={onInstall}
      />
    ) : (
      <Row
        icon={<Smartphone />}
        label="Это устройство"
        sub={
          state === "denied"
            ? "Уведомления запрещены в настройках браузера для этого сайта"
            : "Этот браузер не умеет присылать уведомления"
        }
        value={state === "denied" ? "Запрещено" : "Нет"}
        onClick={() =>
          notify(
            state === "denied"
              ? "Откройте настройки сайта в браузере и разрешите уведомления"
              : "Откройте сайт в Chrome, Safari, Edge или Firefox",
          )
        }
      />
    );
  return (
    <>
      <Caption>Где приходят</Caption>
      <div className="st-group">
        {device}
        {state === "on" && (
          <Row
            icon={<Send />}
            label="Проверить"
            sub="Пробное уведомление на все ваши устройства"
            action={busy ? "Отправляем…" : "Отправить"}
            onClick={() =>
              void act(async () => {
                const { sent, failed } = await testPush();
                notify(
                  sent > 0
                    ? `Отправлено на ${sent} ${plural(sent, ["устройство", "устройства", "устройств"])}`
                    : `Не дошло до ${failed} ${plural(failed, ["устройства", "устройств", "устройств"])}, повторите позже`,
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
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <section className="au">
      <header className="au-hero">
        <div className="au-brand">
          <BrandIcon inverse />
          <span>
            <strong>Evercoin</strong>
            <small>учет личных финансов</small>
          </span>
        </div>
        <p>
          Доходы, счета и расходы на одном экране. Операции можно записывать
          голосом.
        </p>
      </header>
      <main className="au-card">{children}</main>
      <footer className="au-foot">
        <span>© 2026 Evercoin · личный сервис</span>
        <span>Соединение только по HTTPS</span>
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
        <small>Входите как</small>
        <b>{person.login}</b>
      </span>
      <button type="button" className="au-link" onClick={onNotYou}>
        Не вы?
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
  label = "Пароль",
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
        hint={`Не короче ${PASSWORD_MIN} знаков, буквы и цифры. Пароль из утечек не подойдет.`}
        error={weak ? "Нужны и буквы, и цифры" : undefined}
      />
      <Field
        label="Повторите пароль"
        type="password"
        autoComplete="new-password"
        value={repeat}
        onChange={onRepeat}
        error={repeat && repeat !== value ? "Пароли не совпадают" : undefined}
      />
    </>
  );
}

// 6 цифр из приложения-аутентификатора. Одно поле поверх шести клеток:
// работают вставка и автоподстановка кода.
export function OtpInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="au-otp">
      <span className="sr-only">Код из приложения-аутентификатора</span>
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
    <svg className="au-qr" viewBox={`-2 -2 ${size + 4} ${size + 4}`} role="img" aria-label="QR-код для приложения-аутентификатора">
      {cells}
    </svg>
  );
}

export async function copyText(text: string, notify: (message: string) => void, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify(done);
  } catch {
    notify("Не удалось скопировать — выделите и скопируйте вручную");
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
    ? `Приглашение в Evercoin\nhttps://evercoin.duckdns.org → «Регистрация»\nЛогин: ${issued.person.login}\nКод: ${issued.code}\nКод действует 7 дней.`
    : `Сброс пароля в Evercoin\nhttps://evercoin.duckdns.org → «Забыли пароль?»\nЛогин: ${issued.person.login}\nКод: ${issued.code}\nКод действует 24 часа.`;
  return (
    <BottomSheet
      title={invite ? "Код приглашения" : "Код сброса пароля"}
      className="st-sheet"
      onClose={onClose}
    >
      <div className="st-code">
        <small>
          {issued.person.name} · логин <b>{issued.person.login}</b>
        </small>
        <strong>{issued.code}</strong>
        <span>
          {invite ? `Действует 7 дней, до ${issued.until || "7 декабря"}` : "Действует 24 часа"}
        </span>
      </div>
      <button
        type="button"
        className="st-copy"
        onClick={() => void copyText(message, notify, "Логин и код скопированы")}
      >
        <Copy aria-hidden="true" />
        Скопировать логин и код
      </button>
      <p className="st-sheet-note">
        {invite
          ? "Передайте код и логин человеку. Он откроет «Регистрация» на странице входа и сам задаст пароль."
          : "Передайте код человеку. Он откроет «Забыли пароль?» и задаст новый пароль. Все его сеансы завершатся."}{" "}
        Код показывается один раз и срабатывает один раз.
      </p>
      <div className="op-sheet-actions is-single">
        <button type="button" className="op-add" onClick={onClose}>
          Готово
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
const CHEAP = "Быстрая и дешевая — для записи хватает";
const SMART = "Умнее, дороже";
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
      ["deepseek-reasoner", "Думает дольше, дороже"],
    ],
  },
  {
    id: "google",
    name: "Gemini",
    company: "Google",
    mark: "G",
    models: [
      ["gemini-2.5-flash", CHEAP],
      ["gemini-2.5-pro", SMART],
    ],
  },
  {
    id: "other",
    name: "Другой сервис",
    company: "Любой с API как у OpenAI",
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
  members: MEMBERS,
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
  const value = (cents / 100).toLocaleString("ru-RU", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return `${value} $`;
}
function tokensText(count: number) {
  return count >= 1000
    ? `${Math.round(count / 1000)} тыс. токенов`
    : `${count} ${plural(count, ["токен", "токена", "токенов"])}`;
}
const callsText = (count: number) =>
  `${count} ${plural(count, ["запрос", "запроса", "запросов"])}`;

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
      ? "Приглашена, ключи закрыты"
      : "Ключи закрыты"
    : `${tokensText(spend.tokens)} · ${spend.limit ? `лимит ${usd(spend.limit, true)}` : "без лимита"}`;
  const body = (
    <>
      <Avatar person={person} />
      <span className="st-spend-body">
        <strong>
          {person.name}
          {!onOpen && <span className="st-chip">вы</span>}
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
            Лимит исчерпан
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
const DEMO_MONTHS: Months = { now: "Ноябрь", prev: "Октябрь", next: "1 декабря" };
function currentMonths(date = new Date()): Months {
  const name = (value: Date) => capital(new Intl.DateTimeFormat("ru-RU", { month: "long" }).format(value));
  const next = new Date(date.getFullYear(), date.getMonth() + 1, 1);
  return {
    now: name(date),
    prev: name(new Date(date.getFullYear(), date.getMonth() - 1, 1)),
    next: new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" }).format(next),
  };
}
// «за декабрь»
const monthLower = () => new Intl.DateTimeFormat("ru-RU", { month: "long" }).format(new Date());

// ---------- Помощник с учетом на сервере: ключи ИИ, расход и лимиты ----------

const SERVER_PROVIDERS: { id: AiProvider; name: string; company: string; where: string }[] = [
  { id: "deepseek", name: "DeepSeek", company: "DeepSeek", where: "platform.deepseek.com → API keys. Счет пополняется заранее." },
  { id: "openai", name: "ChatGPT", company: "OpenAI", where: "platform.openai.com → API keys. ChatGPT еще и распознает голос." },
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
  const [sheet, setSheet] = useState<"" | "key" | "person">("");
  const [picked, setPicked] = useState<AiProvider | null>(null);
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

  if (!status) return <p className="st-hint">Загружаю…</p>;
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
      <Caption>{isAdmin ? "ИИ для помощника" : "Ваши ключи ИИ"}</Caption>
      <div className={`st-group ${off}`} role="radiogroup" aria-label="ИИ для помощника">
        {status.keys.map((entry) => (
          <Option
            key={entry.provider}
            mark={<ProviderMark id={entry.provider} />}
            label={entry.name}
            sub={`${entry.model} · ключ …${entry.tail}`}
            on={status.source === "own" && status.active?.provider === entry.provider}
            onClick={() => {
              if (status.active?.provider === entry.provider) {
                setPicked(entry.provider);
                setSheet("key");
              } else onProvider(entry.provider);
            }}
          />
        ))}
        <Row icon={<Plus />} label={status.keys.length ? "Подключить сервис" : "Подключить ключ"} accent onClick={() => onPage("connect")} />
      </div>
      {!isAdmin && shared && (
        <>
          <Caption>Ключи администратора</Caption>
          <div className="st-group">
            <div className="st-total">
              <small>
                {shared.open
                  ? shared.available
                    ? `Открыты · ${months.now.toLowerCase()}`
                    : "Открыты, но администратор еще не подключил ИИ"
                  : "Закрыты — помощник работает только на вашем ключе"}
              </small>
              {shared.open && (
                <>
                  <b>
                    {usd(centsOf(shared.spent.costMicro))}{" "}
                    <span>{shared.limitMicro ? `из ${usd(centsOf(shared.limitMicro), true)}` : "без лимита"}</span>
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
            Свой ключ важнее: пока он подключен, помощник работает на нем. Лимит на ключах
            администратора задает администратор, после него помощник ждет {months.next}.
          </p>
        </>
      )}
      {isAdmin && (
        <>
          <Caption>Расход на ваших ключах</Caption>
          <div className="st-group">
            <div className="st-total">
              <small>{months.now}, все участники</small>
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
            Сумма — по ценам сервиса за токены, точный счет — в кабинете сервиса. Новым
            участникам ключи закрыты, пока вы их не откроете.
          </p>
        </>
      )}
      {status.keys.length > 0 && !status.voice && (
        <p className="st-hint">Голос сейчас распознает браузер. Точнее распознает ChatGPT — подключите и его ключ.</p>
      )}
      {sheet === "key" && key && (
        <BottomSheet title={key.name} className="st-sheet" onClose={() => setSheet("")}>
          <div className="st-group">
            <Row icon={<KeyRound />} label={`Ключ …${key.tail}`} sub={`Модель ${key.model}`} />
            <Row
              icon={<RefreshCw />}
              label="Сменить ключ или модель"
              chevron
              onClick={() => {
                setSheet("");
                onPage("connect");
              }}
            />
            <Row
              label={`Отключить ${key.name}`}
              danger
              center
              onClick={() => {
                if (busy) return;
                setBusy(true);
                ai.remove(key.provider)
                  .then(() => {
                    setSheet("");
                    account.refreshAi();
                    notify(`${key.name} отключен, ключ удален`);
                  })
                  .catch((error: unknown) => notify(error instanceof Error ? error.message : "Не получилось"))
                  .finally(() => setBusy(false));
              }}
            />
          </div>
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
                notify(next.open ? "Сохранено" : `Ключи закрыты: ${person.name}`);
              })
              .catch((error: unknown) => notify(error instanceof Error ? error.message : "Не получилось"));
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
      notify(error instanceof Error ? error.message : "Не получилось, повторите");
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
      <Caption>Сервис</Caption>
      <div className="st-group" role="radiogroup" aria-label="Сервис">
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
      <Caption>Ключ API</Caption>
      <div className="st-field st-key-field">
        <input
          type="password"
          autoComplete="off"
          aria-label="Ключ API"
          placeholder="Вставьте ключ"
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
              .catch(() => notify("Браузер не дал прочитать буфер — вставьте ключ долгим нажатием"));
          }}
        >
          <ClipboardPaste aria-hidden="true" />
          Вставить
        </button>
      </div>
      <p className="st-field-hint">Где взять: {info.where}</p>
      {models && (
        <>
          <Caption>Модель</Caption>
          <div className="st-group" role="radiogroup" aria-label="Модель">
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
              if (!found.models.length) return notify("У сервиса нет подходящих моделей для этого ключа");
              setModels(found.models);
              setModel(found.suggested ?? found.models[0]!);
              return;
            }
            await ai.save(provider, key.trim(), model);
            onProvider(provider);
            setKey("");
            account.refreshAi();
            notify(`${info.name}: ключ работает, сервис подключен`);
            onDone();
          })
        }
      >
        {busy ? "Проверяю…" : models ? "Подключить" : "Проверить ключ"}
      </button>
      <p className="st-hint">
        Проверим ключ у сервиса и покажем его модели. Ключ хранится на сервере зашифрованным,
        целиком его больше не покажем — только последние 4 знака. Фразы для разбора уходят
        в выбранный сервис: DeepSeek — в Китае, OpenAI — в США.
      </p>
    </>
  );
}

function PersonSheet({
  person,
  spend,
  onSave,
  onClose,
  months = DEMO_MONTHS,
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
  const whose = person.gen ? `помощник ${person.gen}` : "помощник";
  const note = !open
    ? `Ключи закрыты: ${whose} будет работать только на своем ключе.`
    : full
      ? `Лимит исчерпан: ${whose} стоит до ${months.next}. Поднимите лимит — заработает сразу.`
      : limit
        ? `Когда лимит кончится, ${whose} остановится до ${months.next}.`
        : "Без лимита: расход ничем не ограничен.";
  return (
    <BottomSheet
      title={person.name}
      className="st-sheet"
      onClose={onClose}
    >
      <div className="st-group">
        <Row
          icon={<KeyRound />}
          label="Ваши ключи ИИ"
          sub={open ? "Помощник на ваших ключах" : "Закрыты"}
          toggle={open}
          onClick={() => setOpen(!open)}
        />
      </div>
      <p className="rp-cap st-field-cap">Лимит в месяц</p>
      <div
        className={`st-limits ${open ? "" : "is-off"}`}
        role="radiogroup"
        aria-label="Лимит в месяц"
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
            {value ? usd(value, true) : "Без лимита"}
          </button>
        ))}
      </div>
      <p className="rp-cap st-field-cap">{months.now}</p>
      <dl className="st-stats">
        <div>
          <dt>Потрачено</dt>
          <dd className={full ? "is-full" : ""}>
            {usd(spend.cost)}
            {limit ? ` из ${usd(limit, true)}` : ""}
          </dd>
        </div>
        <div>
          <dt>Токены</dt>
          <dd>{tokensText(spend.tokens)}</dd>
        </div>
        <div>
          <dt>Запросы</dt>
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
          Отмена
        </button>
        <button
          type="button"
          className="op-add"
          onClick={() => onSave({ ...spend, open, limit })}
        >
          Сохранить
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
const TEMPLATES: Template[] = [
  {
    id: "base",
    name: "Базовый",
    hint: "Самое нужное, чтобы начать",
    income: [
      ["Зарплата", "money"],
      ["Другие доходы", "coins"],
    ],
    account: [
      ["Карта", "card"],
      ["Наличные", "wallet"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Кафе", "cafe"],
      ["Транспорт", "transit"],
      ["Дом и ЖКХ", "home"],
      ["Связь", "phone"],
      ["Другое", "star"],
    ],
  },
  {
    id: "family",
    name: "Семья",
    hint: "Дети, дом, машина и общие покупки",
    income: [
      ["Зарплата", "money"],
      ["Вторая зарплата", "work"],
      ["Пособия", "baby"],
    ],
    account: [
      ["Общая карта", "card"],
      ["Своя карта", "card"],
      ["Наличные", "wallet"],
      ["Накопления", "piggy"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Дети", "baby"],
      ["ЖКХ", "home"],
      ["Машина", "car"],
      ["Здоровье", "health"],
      ["Одежда", "shirt"],
      ["Кафе", "cafe"],
      ["Подарки", "gift"],
      ["Отдых", "plane"],
      ["Связь", "phone"],
      ["Кредит", "calculator"],
      ["Другое", "star"],
    ],
  },
  {
    id: "student",
    name: "Студент",
    hint: "Стипендия, подработка и учеба",
    income: [
      ["Стипендия", "study"],
      ["Подработка", "work"],
      ["От родителей", "heart"],
    ],
    account: [
      ["Карта", "card"],
      ["Наличные", "wallet"],
    ],
    expense: [
      ["Еда", "food"],
      ["Транспорт", "transit"],
      ["Учеба", "book"],
      ["Связь", "phone"],
      ["Развлечения", "game"],
      ["Одежда", "shirt"],
      ["Подписки", "monitor"],
    ],
  },
  {
    id: "business",
    name: "Свое дело",
    hint: "Заказы, налоги и рабочие траты",
    income: [
      ["Заказы", "work"],
      ["Проценты", "percent"],
      ["Другие доходы", "coins"],
    ],
    account: [
      ["Карта", "card"],
      ["Счет ИП", "bank"],
      ["Наличные", "wallet"],
      ["На налоги", "piggy"],
    ],
    expense: [
      ["Налоги", "percent"],
      ["Сервисы", "monitor"],
      ["Техника", "speaker"],
      ["Реклама", "presentation"],
      ["Коворкинг", "building"],
      ["Продукты", "cart"],
      ["Транспорт", "transit"],
      ["Кафе", "cafe"],
      ["Здоровье", "health"],
      ["Другое", "star"],
    ],
  },
  {
    id: "full",
    name: "Подробный",
    hint: "Все виды трат, как в демоданных",
    income: [
      ["Зарплата", "money"],
      ["Премия", "money"],
      ["Подработка", "work"],
      ["Проценты", "percent"],
    ],
    account: [
      ["Основная карта", "card"],
      ["Кредитка", "card"],
      ["Наличные", "wallet"],
      ["Накопления", "piggy"],
      ["Долги", "person"],
    ],
    expense: [
      ["Продукты", "cart"],
      ["Кафе и рестораны", "cafe"],
      ["Связь", "radio"],
      ["ЖКХ", "home"],
      ["Топливо", "fuel"],
      ["Обслуживание", "car"],
      ["Транспорт", "transit"],
      ["Развлечения", "film"],
      ["Путешествия", "globe"],
      ["Обучение", "study"],
      ["Программы", "monitor"],
      ["Дом. хозяйство", "hammer"],
      ["Техника", "speaker"],
      ["Одежда", "shirt"],
      ["Здоровье", "health"],
      ["Подарки", "gift"],
    ],
  },
];
const KINDS = ["income", "account", "expense"] as const;
type TemplateKind = (typeof KINDS)[number];
const KIND_TITLE: Record<TemplateKind, string> = {
  income: "Доходы",
  account: "Счета",
  expense: "Расходы",
};
const KIND_FORMS: Record<TemplateKind, [string, string, string]> = {
  income: ["доход", "дохода", "доходов"],
  account: ["счет", "счета", "счетов"],
  expense: ["расход", "расхода", "расходов"],
};
function countsText(template: Template) {
  return KINDS.map(
    (kind) =>
      `${template[kind].length} ${plural(template[kind].length, KIND_FORMS[kind])}`,
  ).join(" · ");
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
          <span className="st-chip is-accent">По умолчанию</span>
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
      title={`Шаблон «${template.name}»`}
      className="st-sheet st-tpl-sheet"
      onClose={onClose}
    >
      <p className="op-date-lead">{template.hint}</p>
      <div className="st-tpl-body" data-scroll>
      {KINDS.map((kind) => (
        <section key={kind}>
          <p className="rp-cap st-tpl-cap">
            {KIND_TITLE[kind]} · {template[kind].length}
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
        Операции и остатки не пропадут: доходы, счета и расходы
        с операциями или остатком останутся. Пустые заменятся шаблоном.
      </p>
      <div className="op-sheet-actions">
        <button type="button" className="op-cancel" onClick={onClose}>
          Отмена
        </button>
        <button type="button" className="op-add" onClick={onApply}>
          Применить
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
  // Только демо: вернуть демоданные и выйти к экрану входа
  onReset?: () => void;
  onExitDemo?: () => void;
  onEditRepeat: (entry: Entry) => void;
  notify: (message: string) => void;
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
  onReset,
  onExitDemo,
  onEditRepeat,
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
        notify(error instanceof Error ? error.message : "Не удалось загрузить участников"),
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
      notify(error instanceof Error ? error.message : "Не получилось, повторите");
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
  const password = preferences.password && hasPin(lockScope);
  const bioOn = password && preferences.biometric && hasBiometric(lockScope);
  const alerts = preferences.alerts;
  const time = preferences.repeatTime;
  const [hour, minute] = time.split(":").map(Number);
  const setTime = (nextHour: number, nextMinute: number) =>
    set({ repeatTime: `${pad(nextHour)}:${pad(nextMinute)}` });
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
  const self = account?.person ?? (member ? MEMBERS[1] : ME);
  function centerTo(next: Center) {
    if (next === center) return;
    set({ center: next });
    notify(
      next === "add" ? "В центре меню — «Добавить»" : "В центре меню — «Помощник»",
    );
  }

  // Повторные операции: ближайшие сверху. Суммы — за следующий месяц.
  const recurring = state.entries
    .filter((entry) => entry.repeat)
    .map((entry) => ({
      entry,
      next: nextDates(entry.date, entry.repeat!, 1, today)[0] || "",
    }))
    .filter((rec) => rec.next)
    .sort((left, right) => left.next.localeCompare(right.next));
  const nextMonth = shiftMonth(today.slice(0, 7), 1);
  const [monthStart, monthEnd] = monthRange(nextMonth);
  const ahead = { income: 0, expense: 0 };
  for (const { entry } of recurring) {
    const rule = entry.repeat!;
    const until = rule.until && rule.until < monthEnd ? rule.until : monthEnd;
    const count = nextDates(
      entry.date,
      { ...rule, until },
      100,
      shiftDays(monthStart, -1),
    ).length;
    if (item(entry.sourceId)?.kind === "income") ahead.income += count * entry.amount;
    else if (item(entry.targetId)?.kind === "expense")
      ahead.expense += count * entry.amount;
  }
  const inMonth = MONTHS_IN[Number(nextMonth.slice(5)) - 1];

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
          <button type="button" className="au-link au-forgot" onClick={() => authTo("reset")}>
            Забыли пароль?
          </button>
          <button
            type="submit"
            className="st-primary"
            disabled={!login.trim() || !secret}
          >
            Войти
          </button>
        </form>
        <p className="au-alt">
          Есть код приглашения?
          <button type="button" className="au-link" onClick={() => authTo("register")}>
            Регистрация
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
      if (setup) notify("Код из приложения включен");
    };
    return (
      <AuthShell>
        <AuthAccount person={ME} onNotYou={() => authTo("login")} />
        <p className="au-eyebrow">
          {setup ? "Обязательно для администратора" : "Шаг 2 из 2"}
        </p>
        <h1 className="au-title">
          {setup ? "Подключите приложение-аутентификатор" : "Код из приложения"}
        </h1>
        <p className="au-sub">
          {setup
            ? "Даже если пароль узнают, без кода с вашего телефона в аккаунт администратора не войти."
            : "Откройте приложение-аутентификатор — там 6 цифр для Evercoin. Код меняется каждые 30 секунд."}
        </p>
        <form className="au-form" onSubmit={submit}>
          {setup && (
            <>
              <p className="au-step">
                <b>1</b>
                Отсканируйте QR-код в Google Authenticator, Microsoft
                Authenticator или 1Password
              </p>
              <QrSample />
              <p className="au-key">
                <small>Не сканируется? Ключ вручную:</small>
                <code>JBSW Y3DP EHPK 3PXP K4ZQ</code>
                <button
                  type="button"
                  className="au-link"
                  onClick={() =>
                    void copyText("JBSWY3DPEHPK3PXPK4ZQ", notify, "Ключ скопирован")
                  }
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
          <button type="submit" className="st-primary" disabled={otp.length < 6}>
            {setup ? "Включить и войти" : "Подтвердить и войти"}
          </button>
        </form>
        <p className="au-note">
          {setup
            ? "Потеряете телефон — код сбрасывается только командой на сервере:"
            : "Нет телефона? Код сбрасывается только командой на сервере:"}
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
      notify("Аккаунт создан");
    };
    return (
      <AuthShell>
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
            Создать аккаунт
          </button>
        </form>
        <p className="au-alt">
          Уже есть аккаунт?
          <button type="button" className="au-link" onClick={() => authTo("login")}>
            Войти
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
      notify("Пароль изменен. Войдите с новым паролем");
    };
    return (
      <AuthShell>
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
          <button
            type="submit"
            className="st-primary"
            disabled={!login.trim() || !codeOk || !newPasswordOk}
          >
            Сменить пароль
          </button>
        </form>
        <p className="au-note">
          Все ваши сеансы завершатся. Пароль администратора меняется только
          командой на сервере.
        </p>
        <button type="button" className="au-text" onClick={() => authTo("login")}>
          Вернуться ко входу
        </button>
      </AuthShell>
    );
  }

  if (page === "closed")
    return (
      <AuthShell>
        <AuthAccount person={MEMBERS[2]} onNotYou={() => authTo("login")} />
        <span className="au-state is-closed" aria-hidden="true">
          <LockKeyhole />
        </span>
        <h1 className="au-title">Доступ закрыт</h1>
        <p className="au-sub">
          Администратор закрыл вход этому аккаунту. Операции сохранены. Если
          это ошибка, напишите ему.
        </p>
        <button type="button" className="st-primary" onClick={() => authTo("login")}>
          Войти с другим логином
        </button>
      </AuthShell>
    );

  const joined = members.filter((entry) => !entry.invited).length;
  if (page === "profile")
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Профиль" onBack={() => onPage("main")} />
        <div className="st-scroll">
          <div className="st-me">
            <Avatar person={self} large />
            <strong>{self.name}</strong>
            <small>Логин {self.login}</small>
            <span className="st-chips">
              {self.admin ? (
                <>
                  <span className="st-chip is-accent">Администратор</span>
                  <span className="st-chip">
                    <ShieldCheck aria-hidden="true" />
                    Код из приложения
                  </span>
                </>
              ) : (
                <span className="st-chip">Участник с {self.since}</span>
              )}
            </span>
          </div>
          <Caption>Вход</Caption>
          <div className="st-group">
            <Row
              icon={<KeyRound />}
              label="Сменить пароль"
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
                label="Код из приложения"
                sub="Спрашиваем при каждом входе"
                value="Включен"
                onClick={() =>
                  notify("Новый телефон — сбросьте код командой reset-2fa на сервере")
                }
              />
            )}
          </div>
          {self.admin && (
            <>
              <Caption>Администратор</Caption>
              <div className="st-group">
                <Row
                  icon={<Users />}
                  label="Доступ"
                  sub={
                    account && !people
                      ? "Участники, приглашения, коды"
                      : `${joined} ${plural(joined, ["участник", "участника", "участников"])}, приглашения, коды`
                  }
                  chevron
                  onClick={() => onPage("access")}
                />
              </div>
            </>
          )}
          <div className="st-group st-gap">
            <Row
              label="Выйти из аккаунта"
              center
              onClick={() =>
                account ? account.onLogout() : onExitDemo ? onExitDemo() : authTo("login")
              }
            />
            <Row
              label="Удалить аккаунт"
              danger
              onClick={() => {
                if (self.admin)
                  return notify("Аккаунт администратора удаляется командой на сервере");
                setCode("");
                setSheet("delete-account");
              }}
            />
          </div>
          <p className="st-hint">
            {self.admin
              ? "Операции хранятся на сервере и видны только вам."
              : "Логин меняет администратор, он же выдает код, если забудете пароль. Операции хранятся на сервере и видны только вам."}
          </p>
        </div>
        {sheet === "delete-account" && (
          <BottomSheet title="Удалить аккаунт?" className="st-sheet" onClose={() => setSheet("")}>
            <p className="op-del-text">
              Удалятся все операции, доходы, счета, расходы и настройки. Вернуть их не получится —
              сначала можно сохранить «Экспорт».
            </p>
            {account && (
              <div className="au-form st-del-form">
                <Field
                  label="Пароль для подтверждения"
                  type="password"
                  autoComplete="current-password"
                  value={code}
                  onChange={setCode}
                />
              </div>
            )}
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                Отмена
              </button>
              <button
                type="button"
                className="op-add op-danger"
                disabled={busy || (Boolean(account) && !code)}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    return notify("В демо ничего не удаляется");
                  }
                  void remote(() => account.deleteAccount(code));
                }}
              >
                Удалить
              </button>
            </div>
          </BottomSheet>
        )}
        {sheet === "password" && (
          <BottomSheet
            title="Сменить пароль"
            className="st-sheet"
            onClose={() => setSheet("")}
          >
            <div className="au-form">
              <Field
                label="Текущий пароль"
                type="password"
                autoComplete="current-password"
                value={code}
                onChange={setCode}
              />
              <PasswordFields
                label="Новый пароль"
                value={secret}
                repeat={secret2}
                onChange={setSecret}
                onRepeat={setSecret2}
              />
            </div>
            <p className="st-sheet-note">
              Другие ваши сеансы на телефонах и компьютерах завершатся.
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                Отмена
              </button>
              <button
                type="button"
                className="op-add"
                disabled={busy || !code || !newPasswordOk}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    notify("Пароль изменен");
                    return;
                  }
                  void remote(async () => {
                    await account.changePassword(code, secret);
                    setSheet("");
                    notify("Пароль изменен. Другие сеансы завершены");
                  });
                }}
              >
                Сохранить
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
        <ScreenHeader title="Доступ" onBack={() => onPage("profile")} />
        <div className="st-scroll">
          <Caption>Участники</Caption>
          <div className="st-group">
            {people.map((person) => (
              <button
                type="button"
                key={person.id}
                className="st-person st-member"
                onClick={() => {
                  if (person.id === self.id)
                    return notify("Свой пароль — в «Профиль» → «Сменить пароль»");
                  setMemberId(person.id);
                  setSheet("member");
                }}
              >
                <Avatar person={person} />
                <span className="st-person-text">
                  <strong>
                    {person.name}
                    {person.admin && <span className="st-chip is-accent">Администратор</span>}
                  </strong>
                  <small className={person.blocked ? "is-blocked" : ""}>
                    {person.blocked ? `${person.login} · доступ закрыт` : person.login}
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
              <Caption>Приглашения</Caption>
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
                        {person.login} · код {person.invited}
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
              label="Пригласить"
              accent
              onClick={() => {
                setInviteName("");
                setInviteLogin("");
                setSheet("invite");
              }}
            />
          </div>
          <p className="st-hint">
            Аккаунт создается только по коду приглашения. Забытый пароль
            восстанавливается кодом сброса — его выдаете вы. У каждого свой
            учет.
          </p>
        </div>
        {sheet === "invite" && (
          <BottomSheet title="Пригласить" className="st-sheet" onClose={() => setSheet("")}>
            <div className="au-form">
              <Field
                label="Имя"
                autoComplete="off"
                placeholder="Как подписать в списке"
                value={inviteName}
                onChange={setInviteName}
              />
              <Field
                label="Логин"
                autoComplete="off"
                placeholder="например, maria"
                value={inviteLogin}
                onChange={setInviteLogin}
                hint="Латиница, цифры, точка, дефис — от 3 знаков"
                error={taken ? "Такой логин уже есть" : undefined}
              />
            </div>
            <p className="st-sheet-note">
              Будет код на 7 дней. По нему человек зарегистрируется
              с этим логином и сам задаст пароль.
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                Отмена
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
                    invited: "до 7 декабря",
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
                Создать код
              </button>
            </div>
          </BottomSheet>
        )}
        {sheet === "member" && chosen && (
          <BottomSheet title={chosen.name} className="st-sheet" onClose={() => setSheet("")}>
            <p className="st-member-meta">
              Логин <b>{chosen.login}</b> ·{" "}
              {chosen.invited
                ? `приглашение ${chosen.invited}`
                : `с ${chosen.since}`}
            </p>
            <div className="st-group">
              {chosen.invited ? (
                <>
                  <Row
                    icon={<RotateCcw />}
                    label="Новый код приглашения"
                    sub="Прежний перестанет работать"
                    onClick={() => issue("invite", chosen)}
                  />
                  <Row
                    label="Отозвать приглашение"
                    danger
                    onClick={() => {
                      if (account)
                        return void remote(async () => {
                          await admin.revoke(apiId(chosen));
                          await loadPeople();
                          setSheet("");
                          notify(`Приглашение отозвано: ${chosen.name}`);
                        });
                      setTeam({
                        members: members.filter((entry) => entry.id !== chosen.id),
                        spend: spend.filter((entry) => entry.id !== chosen.id),
                      });
                      setSheet("");
                      notify(`Приглашение отозвано: ${chosen.name}`);
                    }}
                  />
                </>
              ) : (
                <>
                  <Row
                    icon={<KeyRound />}
                    label="Код сброса пароля"
                    sub="Если забыл пароль. Действует 24 часа"
                    onClick={() => issue("reset", chosen)}
                  />
                  <Row
                    icon={chosen.blocked ? <LockKeyholeOpen /> : <LockKeyhole />}
                    label={chosen.blocked ? "Открыть доступ" : "Закрыть доступ"}
                    sub={
                      chosen.blocked
                        ? "Снова сможет войти"
                        : "Сеансы завершатся, операции сохранятся"
                    }
                    onClick={() => {
                      if (account)
                        return void remote(async () => {
                          await admin.block(apiId(chosen), !chosen.blocked);
                          await loadPeople();
                          setSheet("");
                          notify(
                            chosen.blocked
                              ? `Доступ открыт: ${chosen.name}`
                              : `Доступ закрыт: ${chosen.name}`,
                          );
                        });
                      update(chosen, { blocked: !chosen.blocked });
                      setSheet("");
                      notify(
                        chosen.blocked
                          ? `Доступ открыт: ${chosen.name}`
                          : `Доступ закрыт: ${chosen.name}`,
                      );
                    }}
                  />
                  <Row
                    label="Удалить участника"
                    danger
                    onClick={() => setSheet("delete-member")}
                  />
                </>
              )}
            </div>
          </BottomSheet>
        )}
        {sheet === "delete-member" && chosen && (
          <BottomSheet title={`Удалить: ${chosen.name}?`} className="st-sheet" onClose={() => setSheet("")}>
            <p className="op-del-text">
              Удалятся аккаунт <b>{chosen.login}</b> и весь его учет: операции, счета и настройки.
              Вернуть не получится. Чтобы только запретить вход, есть «Закрыть доступ».
            </p>
            <div className="op-sheet-actions">
              <button type="button" className="op-cancel" onClick={() => setSheet("")}>
                Отмена
              </button>
              <button
                type="button"
                className="op-add op-danger"
                disabled={busy}
                onClick={() => {
                  if (!account) {
                    setSheet("");
                    return notify("В демо ничего не удаляется");
                  }
                  void remote(async () => {
                    await admin.remove(apiId(chosen));
                    await loadPeople();
                    setSheet("");
                    notify(`Удален: ${chosen.name}`);
                  });
                }}
              >
                Удалить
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
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Помощник" onBack={() => onPage("main")} />
        <div className="st-scroll">
          <Caption>Кнопка в центре меню</Caption>
          <div
            className="st-group"
            role="radiogroup"
            aria-label="Кнопка в центре меню"
          >
            <Option
              mark={
                <span className="st-icon" aria-hidden="true">
                  <Mic />
                </span>
              }
              label="Помощник"
              sub="Голос или текст — запишет ИИ"
              on={center === "assistant"}
              onClick={() => centerTo("assistant")}
            />
            <Option
              mark={
                <span className="st-icon" aria-hidden="true">
                  <Plus />
                </span>
              }
              label="Добавить"
              sub="Сразу окно новой операции, без ИИ"
              on={center === "add"}
              onClick={() => centerTo("add")}
            />
          </div>
          {account ? (
            <AccountAi
              account={account}
              center={center}
              onProvider={(provider) => set({ aiProvider: provider })}
              onPage={onPage}
              notify={notify}
            />
          ) : (
          <>
          <Caption>ИИ для помощника</Caption>
          <div
            className={`st-group ${center === "add" ? "is-off" : ""}`}
            role="radiogroup"
            aria-label="ИИ для помощника"
          >
            {member ? (
              <>
                <Option
                  mark={<Avatar person={ME} />}
                  label="Ключ администратора"
                  sub={`ChatGPT · открыл ${ME.name}`}
                  on={keySource === "admin"}
                  onClick={() => setTeam({ keySource: "admin" })}
                />
                <Option
                  mark={
                    <span className="st-icon" aria-hidden="true">
                      <KeyRound />
                    </span>
                  }
                  label="Свой ключ"
                  sub="ChatGPT, Claude, DeepSeek и другие"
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
                    sub={`${key.model} · ключ …${key.tail}`}
                    on={active === key.provider}
                    onClick={() => set({ aiProvider: key.provider })}
                  />
                ))}
                <Row
                  icon={<Plus />}
                  label="Подключить сервис"
                  accent
                  onClick={() => onPage("connect")}
                />
              </>
            )}
          </div>
          {member ? (
            <>
              <Caption>Расход за ноябрь</Caption>
              <div className="st-group">
                <div className="st-total">
                  <small>На ключах администратора</small>
                  <b>
                    {usd(mine.cost)} <span>из {usd(mine.limit, true)}</span>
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
                Лимит задает администратор. Когда он кончится, помощник
                остановится до 1 декабря — можно подключить свой ключ.
              </p>
            </>
          ) : (
            <>
              <Caption>Расход на ваших ключах</Caption>
              <div className="st-group">
                <div className="st-total">
                  <small>Ноябрь, все участники</small>
                  <b>
                    {usd(totalCost)} <span>≈ {rubles} ₽</span>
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
                        entry.id === ME.id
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
                Сумма — по ценам сервиса за токены, точный счет — в кабинете
                сервиса. Новым участникам ключи закрыты, пока вы их не
                откроете.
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
                  ? "Сохранено"
                  : `Ключи закрыты: ${person.name}`,
              );
            }}
          />
        )}
      </section>
    );
  }

  if (page === "connect" && account) {
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Подключить ИИ" onBack={() => onPage("assistant")} />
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
        <ScreenHeader title="Подключить ИИ" onBack={() => onPage("assistant")} />
        <div className="st-scroll">
          <Caption>Сервис</Caption>
          <div className="st-group" role="radiogroup" aria-label="Сервис">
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
              <Caption>Адрес API</Caption>
              <label className="st-field">
                <input
                  type="url"
                  inputMode="url"
                  aria-label="Адрес API"
                  placeholder="https://…/v1"
                />
              </label>
            </>
          )}
          <Caption>Ключ API</Caption>
          <div className="st-field st-key-field">
            <input
              type="password"
              autoComplete="off"
              aria-label="Ключ API"
              placeholder="Вставьте ключ"
              value={aiKey}
              onChange={(event) => setAiKey(event.target.value)}
            />
            <button
              type="button"
              className="st-paste"
              onClick={() => setAiKey("sk-demo-demo-demo-3c9d")}
            >
              <ClipboardPaste aria-hidden="true" />
              Вставить
            </button>
          </div>
          <p className="st-field-hint">
            {aiPick === "other"
              ? "Адрес и ключ — в кабинете сервиса."
              : `Где взять: кабинет ${current.name} → API keys.`}
          </p>
          <Caption>Модель</Caption>
          {current.models.length ? (
            <div className="st-group" role="radiogroup" aria-label="Модель">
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
              <input aria-label="Модель" placeholder="Название модели у сервиса" />
            </label>
          )}
          <button
            type="button"
            className="st-primary st-submit"
            disabled={!aiKey.trim()}
            onClick={() => {
              const connection: Connection = {
                provider: current.id,
                model: model || "своя модель",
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
              notify(`${current.name}: ключ работает, сервис подключен`);
            }}
          >
            Проверить и подключить
          </button>
          <p className="st-hint">
            Проверим ключ коротким запросом. Ключ хранится на сервере
            зашифрованным, целиком его больше не покажем — только последние
            4 знака.
          </p>
        </div>
      </section>
    );
  }

  if (page === "templates") {
    const chosen = TEMPLATES.find((entry) => entry.id === tpl) || TEMPLATES[0];
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Шаблоны" onBack={() => onPage("main")} />
        <div className="st-scroll">
          <p className="st-lead">
            Готовые наборы доходов, счетов и расходов для главной. Нажмите
            на шаблон — покажем, что внутри.
          </p>
          <div className="st-tpls">
            {TEMPLATES.map((entry) => (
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
            Новым участникам ставится «Базовый». Свои доходы, счета и расходы
            добавляются на главной — «Изменить главный экран».
          </p>
        </div>
        {sheet === "template" && (
          <TemplateSheet
            template={chosen}
            onClose={() => setSheet("")}
            onApply={() => {
              setSheet("");
              onTemplate(chosen);
              notify(`Шаблон «${chosen.name}» на главной`);
            }}
          />
        )}
      </section>
    );
  }

  if (page === "recurring")
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Повторные операции" onBack={() => onPage("main")} />
        <div className="st-scroll">
          {recurring.length > 0 && (
            <div className="st-sum">
              <div>
                <small>Доходы в {inMonth}</small>
                <b className="is-plus">+{rub(ahead.income)}</b>
              </div>
              <div>
                <small>Расходы в {inMonth}</small>
                <b className="is-minus">−{rub(ahead.expense)}</b>
              </div>
            </div>
          )}
          {recurring.length > 0 && <Caption>Ближайшие</Caption>}
          {recurring.length > 0 && (
            <div className="st-group">
              {recurring.map(({ entry, next }) => {
                const source = item(entry.sourceId);
                const target = item(entry.targetId);
                if (!source || !target) return null;
                const income = source.kind === "income";
                const transfer = target.kind === "account" && !income;
                const main = income ? source : target;
                return (
                  <button
                    type="button"
                    key={entry.id}
                    className="st-rec"
                    onClick={() => onEditRepeat(entry)}
                  >
                    <span className={`st-rec-icon is-${main.kind}`} aria-hidden="true">
                      <Icon name={main.icon} size={20} />
                    </span>
                    <span className="st-rec-names">
                      <strong>{main.name}</strong>
                      <small>{repeatSummary(entry.repeat!)}</small>
                    </span>
                    <span className="st-rec-values">
                      <b className={income ? "is-plus" : transfer ? "" : "is-minus"}>
                        {income ? "+" : transfer ? "" : "−"}
                        {rub(entry.amount)}
                      </b>
                      <small>{nextText(next)}</small>
                    </span>
                    <ChevronRight className="st-chev" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}
          <p className="st-hint">
            {recurring.length
              ? "Новый повтор задается кнопкой «Повтор» в окне операции."
              : "Повторов пока нет. Повтор задается кнопкой «Повтор» в окне операции."}
          </p>
        </div>
      </section>
    );

  if (page === "notify")
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Уведомления" onBack={() => onPage("main")} />
        <div className="st-scroll">
          <div className="st-group">
            <Row
              icon={<Bell />}
              label="Присылать уведомления"
              sub={account ? "На всех устройствах, где они включены" : undefined}
              toggle={alerts.all}
              onClick={() => flip("all")}
            />
          </div>
          {account && (
            <DevicePush userId={account.userId} notify={notify} onInstall={openInstall} />
          )}
          <Caption>Что и когда приходит</Caption>
          <div className={`st-group ${alerts.all ? "" : "is-off"}`}>
            <Row
              icon={<Repeat2 />}
              label="Повторные операции"
              sub={`В ${time}, в день операции`}
              toggle={alerts.repeat}
              onClick={() => flip("repeat")}
            />
            <Row
              icon={<TriangleAlert />}
              label="Перерасход"
              sub="Когда расход больше плана"
              toggle={alerts.over}
              onClick={() => flip("over")}
            />
            <Row
              icon={<ScrollText />}
              label="Итоги дня"
              sub="Каждый день в 21:00"
              toggle={alerts.day}
              onClick={() => flip("day")}
            />
            <Row
              icon={<CalendarDays />}
              label="Итоги недели"
              sub="В воскресенье в 21:00"
              toggle={alerts.week}
              onClick={() => flip("week")}
            />
            <Row
              icon={<CalendarRange />}
              label="Итоги месяца"
              sub="В последний день месяца в 21:00"
              toggle={alerts.month}
              onClick={() => flip("month")}
            />
            <Row
              icon={<PencilLine />}
              label="Напоминание"
              sub="В 21:00, если не было операций"
              toggle={alerts.remind}
              onClick={() => flip("remind")}
            />
          </div>
          <Caption>Время</Caption>
          <div className="st-group">
            <Row
              icon={<Clock3 />}
              label="Итоги и напоминание"
              sub={account ? "По времени вашего часового пояса" : undefined}
              value="21:00"
              chevron={!account}
              onClick={() =>
                notify(
                  account
                    ? "Итоги и напоминание приходят в 21:00"
                    : "Время выбирается так же, как время повторов",
                )
              }
            />
          </div>
        </div>
      </section>
    );

  if (page === "password")
    return (
      <section className="settings-screen st">
        <ScreenHeader title="Код-пароль" onBack={() => onPage("main")} />
        <div className="st-scroll">
          {password ? (
            <>
              <div className="st-hero">
                <span className="st-hero-icon" aria-hidden="true">
                  <LockKeyhole />
                </span>
                <strong>Код-пароль включен</strong>
                <small>Приложение спрашивает 4 цифры при открытии.</small>
              </div>
              <div className="st-group">
                <Row
                  icon={<KeyRound />}
                  label="Изменить код-пароль"
                  chevron
                  onClick={() => onPage("pin")}
                />
                <Row
                  icon={<Timer />}
                  label="3 минуты без кода"
                  sub="Если выйти ненадолго"
                  toggle={preferences.gracePeriod}
                  onClick={() => set({ gracePeriod: !preferences.gracePeriod })}
                />
                <Row
                  icon={<Fingerprint />}
                  label="Отпечаток или Face ID"
                  sub={bioReady ? "Вместо кода" : "Недоступно на этом устройстве"}
                  toggle={bioOn}
                  onClick={() => {
                    if (bioOn) {
                      disableBiometric(lockScope);
                      set({ biometric: false });
                      return;
                    }
                    if (!bioReady)
                      return notify("Браузер не дает сайту Face ID или отпечаток на этом устройстве");
                    enableBiometric(lockScope, account?.person.name ?? "")
                      .then(() => {
                        set({ biometric: true });
                        notify("Face ID или отпечаток подключен");
                      })
                      .catch(() => notify("Не получилось подключить — попробуйте еще раз"));
                  }}
                />
              </div>
              <div className="st-group">
                <Row
                  label="Выключить код-пароль"
                  danger
                  onClick={() => {
                    clearPin(lockScope);
                    set({ password: false, biometric: false });
                    notify("Код-пароль выключен");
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
                <strong>Код-пароль не задан</strong>
                <small>
                  4 цифры закроют ваши финансы от чужих глаз на этом
                  устройстве. Приложение спросит их при открытии.
                </small>
              </div>
              <button
                type="button"
                className="st-primary"
                onClick={() => onPage("pin")}
              >
                Задать код-пароль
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
          title={password ? "Изменить код-пароль" : "Новый код-пароль"}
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
          <strong>{pinFirst ? "Повторите код" : "Придумайте код"}</strong>
          <small>{pinFirst ? "Те же 4 цифры еще раз" : "4 цифры, их спросят при открытии"}</small>
          <div
            className="st-dots"
            role="status"
            aria-label={`Введено ${pin.length} ${plural(pin.length, ["цифра", "цифры", "цифр"])} из 4`}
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
                  aria-label={key === "back" ? "Стереть" : key}
                  onClick={() => {
                    if (key === "back") return setPin(pin.slice(0, -1));
                    const next = pin + key;
                    if (next.length < 4) return setPin(next);
                    setPin("");
                    if (!pinFirst) return setPinFirst(next);
                    setPinFirst("");
                    if (next !== pinFirst) return notify("Коды не совпали — придумайте заново");
                    const changed = password;
                    void savePin(lockScope, next).then(() => {
                      set({ password: true });
                      onPage("password");
                      notify(changed ? "Код-пароль изменен" : "Код-пароль задан");
                    });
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
      <ScreenHeader title="Настройки" onBack={onBack} />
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
              <small>Логин {self.login}</small>
            </span>
            <ChevronRight className="st-chev" aria-hidden="true" />
          </button>
          <Row
            icon={<MonitorSmartphone />}
            label="Приложение"
            sub={installed ? "Открыто с экрана устройства" : "Телефон или компьютер"}
            value={installed ? "Установлено" : undefined}
            action={installed ? undefined : "Установить"}
            onClick={() =>
              installed ? notify("Evercoin уже установлен на этом устройстве") : openInstall()
            }
          />
        </div>
        <div className="st-group">
          <Row
            icon={<Mic />}
            label="Помощник"
            sub={
              center === "add"
                ? "Выключен, в меню «Добавить»"
                : account
                  ? account.ai?.active
                    ? `${account.ai.active.name} · ${usd(centsOf(account.ai.usage.costMicro))} за ${monthLower()}`
                    : account.ai?.source === "admin"
                      ? "Лимит на этот месяц исчерпан"
                      : "Нужен ключ ИИ"
                  : `${providerOf(active).name} · ${usd(totalCost)} за ноябрь`
            }
            chevron
            onClick={() => onPage("assistant")}
          />
          <Row
            icon={<Pencil />}
            label="Изменить главный экран"
            chevron
            onClick={onEditHome}
          />
          <Row
            icon={<LayoutTemplate />}
            label="Шаблоны"
            sub="Готовые доходы, счета и расходы"
            chevron
            onClick={() => onPage("templates")}
          />
        </div>
        <Caption>Повторные операции</Caption>
        <div className="st-group">
          <Row
            icon={<Repeat2 />}
            label="Все повторы"
            value={String(recurring.length)}
            chevron
            onClick={() => onPage("recurring")}
          />
          <Row
            icon={<Clock3 />}
            label="Время по умолчанию"
            value={time}
            chevron
            onClick={() => setSheet("time")}
          />
        </div>
        <Caption>Основное</Caption>
        <div className="st-group">
          <Row
            icon={<Coins />}
            label="Основная валюта"
            value={preferences.currency}
            chevron
            onClick={() => setSheet("currency")}
          />
          <Row
            icon={<Globe />}
            label="Язык"
            value={LANGUAGES.find((entry) => entry.id === preferences.language)!.name}
            chevron
            onClick={() => setSheet("lang")}
          />
          <Row
            icon={<Bell />}
            label="Уведомления"
            value={alerts.all ? "Включены" : "Выключены"}
            chevron
            onClick={() => onPage("notify")}
          />
          <Row
            icon={<KeyRound />}
            label="Код-пароль"
            value={password ? "Включен" : "Не задан"}
            chevron
            onClick={() => onPage("password")}
          />
          <Row
            icon={<ArrowDownToLine />}
            label="Экспорт"
            chevron
            onClick={onExport}
          />
        </div>
        <Caption>Отчетный период</Caption>
        <div className="st-group">
          <Row
            icon={<CalendarDays />}
            label="Период"
            value={PERIODS.find((entry) => entry.id === preferences.period)!.name}
            chevron
            onClick={() => setSheet("period")}
          />
          <Row
            icon={<CalendarRange />}
            label="Начало учета"
            value={`${dayMonth(preferences.startDate)} ${preferences.startDate.slice(0, 4)}`}
            chevron
            onClick={() => setSheet("start")}
          />
        </div>
        <Caption>Оформление</Caption>
        <div className="st-group">
          <Row
            icon={<Palette />}
            label="Цветные перерасходы"
            sub="Красным, если больше плана"
            toggle={preferences.colorOverspend}
            onClick={() => set({ colorOverspend: !preferences.colorOverspend })}
          />
          <Row
            icon={<Volume2 />}
            label="Звуки"
            sub="При записи операции"
            toggle={preferences.sounds}
            onClick={() => set({ sounds: !preferences.sounds })}
          />
        </div>
        <Caption>Поддержка</Caption>
        <div className="st-group">
          <Row
            icon={<CircleHelp />}
            label="Помощь"
            value="Как пользоваться"
            chevron
            onClick={onHelp}
          />
          <Row
            icon={<Cloud />}
            label="Синхронизация"
            value={account ? account.syncLabel : "Сегодня, 19:56"}
            onClick={() =>
              account ? account.onSync() : notify("Демоданные сохранены в этом браузере")
            }
          />
        </div>
        {onReset && (
          <button type="button" className="settings-reset" onClick={onReset}>
            <RotateCcw size={15} />
            Восстановить демоданные
          </button>
        )}
        {onExitDemo && (
          <button type="button" className="settings-reset" onClick={onExitDemo}>
            <LogOut size={15} />
            Выйти из демо
          </button>
        )}
      </div>
      {sheet === "currency" && (
        <Choice
          title="Основная валюта"
          value={preferences.currency}
          note="В ней итоги главной, ленты и статистики, планы и новые счета. Курсов нет: счета в других валютах считаются отдельно."
          options={CURRENCIES.map((entry) => ({
            id: entry.id,
            name: entry.name,
            hint: entry.id,
            sign: entry.sign,
          }))}
          onPick={(id) => {
            set({ currency: id as Preferences["currency"] });
            setSheet("");
            notify("Итоги — в этой валюте, счета в других валютах — строкой «Без пересчета»");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "lang" && (
        <Choice
          title="Язык"
          value={preferences.language}
          options={LANGUAGES}
          onPick={(id) => {
            set({ language: id as Preferences["language"] });
            setSheet("");
            if (id === "en") notify("Английский появится после согласования макета");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "period" && (
        <Choice
          title="Отчетный период"
          value={preferences.period}
          options={PERIODS}
          note="С этим периодом открываются главная, лента и статистика."
          onPick={(id) => {
            set({ period: id as Preferences["period"] });
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "start" && (
        <DateSheet
          title="Начало учета"
          value={preferences.startDate}
          caption="С этой даты идут расчеты: балансы, лента и статистика."
          hint="Нажмите на число — окно закроется. Дату можно ввести цифрами: дд.мм.гггг."
          onPick={(date) => {
            set({ startDate: date });
            setSheet("");
          }}
          onClose={() => setSheet("")}
        />
      )}
      {sheet === "time" && (
        <BottomSheet
          title="Время повторных операций"
          className="st-sheet"
          onClose={() => setSheet("")}
        >
          <div className="st-time">
            <Wheel
              label="Часы"
              count={24}
              value={hour}
              onChange={(value) => setTime(value, minute)}
            />
            <span className="st-time-colon" aria-hidden="true">
              :
            </span>
            <Wheel
              label="Минуты"
              count={60}
              value={minute}
              onChange={(value) => setTime(hour, value)}
            />
          </div>
          <p className="st-sheet-note">
            Повторные операции появятся в ленте в {time}.
          </p>
          <button
            type="button"
            className="period-sheet-primary"
            onClick={() => setSheet("")}
          >
            Готово
          </button>
        </BottomSheet>
      )}
      {(sheet === "install" || sheet === "install-ios") && (
        <BottomSheet
          title={sheet === "install" ? "Установить приложение" : "Установить на iPhone"}
          className="st-sheet st-install"
          onClose={() => setSheet("")}
        >
          <div className="st-app">
            <BrandIcon />
            <span>
              <strong>Evercoin</strong>
              <small>Приложение с этого сайта, без магазина приложений</small>
            </span>
          </div>
          {sheet === "install" ? (
            <>
              <ul className="st-pros">
                {[
                  "Открывается с иконки на весь экран, без адресной строки",
                  "Уведомления приходят, даже когда приложение закрыто",
                  "Обновляется само, данные хранятся на сервере",
                ].map((text) => (
                  <li key={text}>
                    <Check aria-hidden="true" />
                    {text}
                  </li>
                ))}
              </ul>
              <p className="st-sheet-note">
                {installHelp
                  ? "Браузер не предложил установку. Откройте меню браузера ⋮ и выберите «Установить приложение» или «Добавить на главный экран». Нет такого пункта — приложение уже установлено или браузер его не поддерживает."
                  : "Нажмите «Установить» и подтвердите в окне браузера. Значок появится на экране телефона, на компьютере — в «Пуске» или Dock."}
              </p>
              <div className="op-sheet-actions">
                <button
                  type="button"
                  className="op-cancel"
                  onClick={() => setSheet("")}
                >
                  Закрыть
                </button>
                <button
                  type="button"
                  className="op-add st-with-icon"
                  onClick={() => {
                    if (MOCKUP) {
                      setSheet("");
                      return notify("Evercoin на главном экране");
                    }
                    if (!canInstall) return setInstallHelp(true);
                    void promptInstall().then((result) => {
                      if (result === "unavailable") return setInstallHelp(true);
                      setSheet("");
                      if (result === "accepted") notify("Evercoin на главном экране");
                    });
                  }}
                >
                  <Download aria-hidden="true" />
                  Установить
                </button>
              </div>
            </>
          ) : (
            <>
              <ol className="st-steps">
                <li>
                  Откройте этот сайт в <b>Safari</b>.
                </li>
                <li>
                  Нажмите{" "}
                  <span className="st-key">
                    <Share aria-hidden="true" />
                    Поделиться
                  </span>{" "}
                  внизу экрана.
                </li>
                <li>
                  Выберите{" "}
                  <span className="st-key">
                    <SquarePlus aria-hidden="true" />
                    На экран «Домой»
                  </span>
                </li>
                <li>
                  Нажмите <span className="st-key">Добавить</span> справа
                  вверху.
                </li>
              </ol>
              <p className="st-sheet-note">
                На iPhone уведомления приходят только в установленное
                приложение, iOS 16.4 и новее.
              </p>
              <button
                type="button"
                className="period-sheet-primary"
                onClick={() => setSheet("")}
              >
                Понятно
              </button>
            </>
          )}
        </BottomSheet>
      )}
    </section>
  );
}
