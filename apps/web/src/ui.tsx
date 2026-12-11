import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { ChevronLeft, CircleAlert, Info, Trash2, X } from "lucide-react";
import { iconMap } from "./data";
import "./period.css";
import { t, textOf } from "./i18n";

// Сообщение снизу — одно на все экраны: белый островок, как нижнее меню,
// значок слева, исчезает само. undo — удаление с «Отменить»; alert — ошибка,
// читается сразу. Подсказки к строкам пишем в самой строке, не сюда.
export interface ToastOptions {
  undo?: () => void;
  alert?: boolean;
}
export function Toast({
  text,
  undo,
  alert,
  onUndo,
  className = "",
}: { text: string; onUndo?: () => void; className?: string } & ToastOptions) {
  const Mark = alert ? CircleAlert : undo ? Trash2 : Info;
  return (
    <div
      className={`toast ${alert ? "is-alert" : ""} ${undo ? "has-action" : ""} ${className}`}
      role={alert ? "alert" : "status"}
    >
      <span className="toast-icon" aria-hidden="true">
        <Mark size={18} strokeWidth={1.8} />
      </span>
      <span className="toast-text">{text}</span>
      {undo && (
        <button type="button" className="toast-action" onClick={onUndo}>
          {t("app.undo")}
        </button>
      )}
    </div>
  );
}
// Подтверждения, которые и так видны на экране: плашку не показываем.
// Плашка — для ошибок, предупреждений и «Отменить»
const QUIET = [
  "install.done",
  "access.revoked",
  "access.deleted",
  "templates.applied",
  "sms.revoked",
  "sms.copied",
  "settings.demoSaved",
  "settings.currencySet",
  "remainder.undone",
  "push.offHere",
  "push.onHere",
  "profile.passwordChanged",
  "profile.passwordChangedOthers",
  "passcode.turnedOff",
  "passcode.bioOn",
  "auth.totpEnabled",
  "auth.accountCreated",
  "app.updated",
  "app.signedIn",
  "app.restored",
  "app.repeatDeleted",
  "app.removedFromHome",
  "app.recordingCancelled",
  "app.operationRestored",
  "app.exported",
  "app.changesSaved",
  "app.centerAdd",
  "ai.modelSaved",
  "ai.disconnected",
  "common.saved",
  "access.copied",
] as const;
// Тексты с {{имя}} сравниваем по началу и концу
function quiet(text: string): boolean {
  return QUIET.some((key) => {
    const parts = textOf(key).split(/\{\{\w+\}\}/);
    if (parts.length === 1) return text === parts[0];
    return text.startsWith(parts[0]!) && text.endsWith(parts[parts.length - 1]!);
  });
}

export function useToast() {
  const [toast, setToast] = useState<({ text: string } & ToastOptions) | null>(null);
  const show = useCallback(
    (text: string, options: ToastOptions = {}) =>
      setToast((current) =>
        !text ? null : !options.undo && !options.alert && quiet(text) ? current : { text, ...options },
      ),
    [],
  );
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), toast.undo ? 5000 : 3200);
    return () => clearTimeout(timer);
  }, [toast]);
  const element = toast && (
    <Toast
      {...toast}
      onUndo={() => {
        setToast(null);
        toast.undo?.();
      }}
    />
  );
  return { toast: element, show };
}

export function Icon({ name, size = 24 }: { name: string; size?: number }) {
  const Component = iconMap[name] || iconMap.money;
  return <Component size={size} strokeWidth={1} aria-hidden="true" />;
}
// Значок приложения — тот же рисунок, что на экране «Домой» и во вкладке
// (исходник apps/web/icons/icon.svg). Цвета не меняются с темой: это картинка
export function AppIcon({ size = 48, className }: { size?: number; className?: string }) {
  return (
    <svg
      className={`app-icon ${className ?? ""}`}
      viewBox="0 0 512 512"
      width={size}
      height={size}
      // Общие правила для svg в строках и окнах значок не сжимают
      style={{ width: size, height: size }}
      aria-hidden="true"
      focusable="false"
    >
      <rect width={512} height={512} rx={112} fill="var(--app-icon-bg)" />
      {/* Кольцо-стрелка одним путем сплошного цвета — без пятен на стыке, и монета.
          Экран загрузки рисует тот же значок сам — boot.mjs */}
      <path
        className="app-icon-ring"
        d="M256 86A170 170 0 1 1 108.8 171M68 186L108.8 171L117 214"
        stroke="var(--app-icon-fg)"
        strokeWidth={24}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <g className="app-icon-coin">
        <circle cx={256} cy={256} r={112} fill="var(--app-icon-coin)" />
        <path
          d="M298 198h-72v116h72M226 256h58"
          stroke="var(--app-icon-bg)"
          strokeWidth={30}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </g>
    </svg>
  );
}

export function ScreenHeader({
  title,
  onBack,
  action,
}: {
  title: string;
  onBack: () => void;
  action?: ReactNode;
}) {
  return (
    <header className="screen-topbar">
      <button className="icon-button" aria-label={t("common.back")} onClick={onBack}>
        <ChevronLeft />
      </button>
      <h1>{title}</h1>
      <span className="topbar-action">{action}</span>
    </header>
  );
}
export function ActionSheet({
  title,
  children,
  onClose,
}: {
  title?: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const sheetRef = useRef<HTMLElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sheetRef.current?.focus();
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
      }
      if (event.key !== "Tab") return;
      const controls = sheetRef.current?.querySelectorAll<HTMLElement>(
        "button, input, select, textarea",
      );
      if (!controls?.length) return;
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === sheetRef.current)
      ) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
    window.addEventListener("keydown", handleKey, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", handleKey, true);
      previousFocus?.focus();
    };
  }, []);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section
        className="action-sheet"
        ref={sheetRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title || t("common.chooseAction")}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-group">
          {title && <h2>{title}</h2>}
          {children}
        </div>
        <button className="sheet-option cancel" onClick={onClose}>
          {t("common.cancel")}
        </button>
      </section>
    </div>
  );
}

export function CloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="icon-button" aria-label={t("common.close")} onClick={onClick}>
      <X />
    </button>
  );
}

// Окно снизу, как окна периода: без крестика, закрывается выбором,
// свайпом вниз, нажатием вне окна или Escape.
export function BottomSheet({
  title,
  className = "",
  onClose,
  children,
}: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ y: number; dy: number } | null>(null);
  const [shift, setShift] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (!sheetRef.current?.contains(document.activeElement))
      sheetRef.current?.focus({ preventScroll: true });
    // Escape закрывает только окно, а не весь экран под ним.
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCloseRef.current();
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey, true);
      previousFocus?.focus({ preventScroll: true });
    };
  }, []);
  const style: CSSProperties | undefined = shift
    ? { transform: `translateY(${shift}px)`, transition: "none" }
    : undefined;
  return (
    <div className="period-sheet-backdrop" onClick={onClose}>
      <div
        ref={sheetRef}
        className={`period-sheet ${className}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={style}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event: ReactPointerEvent<HTMLDivElement>) => {
          if (
            (event.target as HTMLElement).closest(
              "button, input, label, textarea, [data-scroll]",
            )
          )
            return;
          drag.current = { y: event.clientY, dy: 0 };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!drag.current) return;
          drag.current.dy = Math.max(0, event.clientY - drag.current.y);
          setShift(drag.current.dy);
        }}
        onPointerUp={() => {
          const distance = drag.current?.dy || 0;
          drag.current = null;
          setShift(0);
          if (distance > 80) onClose();
        }}
        onPointerCancel={() => {
          drag.current = null;
          setShift(0);
        }}
      >
        <div className="period-sheet-grip" />
        <h2 className="period-sheet-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

// Вкладка папки с названием — главная и статистика. Волну и тень рисует
// CSS (.band-tab); раздел подписан сам, поэтому вкладка скрыта от чтения.
// С onClick вкладка — кнопка: на главной открывает и сворачивает папку
export function FolderTab({
  title,
  onClick,
  expanded,
}: {
  title: string;
  onClick?: () => void;
  expanded?: boolean;
}) {
  if (!onClick)
    return (
      <div className="band-tab" aria-hidden="true">
        <span>{title}</span>
      </div>
    );
  return (
    <div className="band-tab">
      <span>
        <button type="button" className="band-tab-button" aria-expanded={expanded} onClick={onClick}>
          {title}
        </button>
      </span>
    </div>
  );
}
