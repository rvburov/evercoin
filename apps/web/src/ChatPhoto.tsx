// Фото в переписке: миниатюра в сообщении и просмотр на весь экран. PDF —
// строка с именем, нажатие скачивает.
// Полное фото загружается, только когда его открыли
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FileText, X } from "lucide-react";
import type { ChatFile } from "./data";
import { t } from "./i18n";
import { fileSize, fullUrl, thumbUrl } from "./photo";
import { sharesFiles } from "./saveFile";

// Высота известна до загрузки: чат не прыгает. Очень длинный снимок
// в чате обрезан снизу, целиком — по нажатию
const ratio = (file: ChatFile) => Math.min(1.6, Math.max(0.75, (file.w ?? 3) / (file.h ?? 4)));

export function ChatPhoto({ file, onOpen }: { file: ChatFile; onOpen: (file: ChatFile) => void }) {
  // Для замера старых сообщений нужна только рамка. Не загружаем и не
  // распаковываем сразу все снимки из очередной порции истории.
  const button = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !button.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { root: button.current.closest("#root"), rootMargin: "400px 0px" });
    observer.observe(button.current);
    return () => observer.disconnect();
  }, [near]);
  return (
    <button ref={button} type="button" className="as-photo" style={{ aspectRatio: ratio(file) }} aria-label={t("assistant.file.open")} onClick={() => onOpen(file)}>
      {near && <img src={thumbUrl(file)} alt={t("assistant.file.word")} decoding="async" />}
    </button>
  );
}

export function FileLine({ file }: { file: ChatFile }) {
  return (
    <>
      <span className="as-file-icon" aria-hidden="true">
        <FileText />
      </span>
      <span className="as-file-name">
        <b>{file.name || t("assistant.file.noName")}</b>
        <small>PDF · {file.gone ? t("assistant.file.pdf.gone") : fileSize(file.size)}</small>
      </span>
    </>
  );
}

export type OnFile = (href: string, name: string, loaded: () => void) => Promise<unknown>;

// Ссылка на файл. В приложении с экрана «Домой» на iPhone переходить по ней
// нельзя: вернуться будет некуда. Там файл отдает onFile (saveFile.ts)
export function FileLink({ href, name = "", className, onFile, children }: { href: string; name?: string; className: string; onFile?: OnFile; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <a
      className={className}
      href={href}
      download={name || true}
      aria-busy={busy || undefined}
      onClick={(event) => {
        if (!onFile || !sharesFiles()) return;
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        const done = () => setBusy(false);
        void onFile(href, name, done).finally(done);
      }}
    >
      {children}
    </a>
  );
}

// В демо файла на сервере нет, старый сервер удалил: строка без ссылки
export function ChatPdf({ file, onFile }: { file: ChatFile; onFile?: OnFile }) {
  if (file.gone || file.src !== undefined)
    return (
      <div className="as-file">
        <FileLine file={file} />
      </div>
    );
  return (
    <FileLink className="as-file" href={fullUrl(file)} name={file.name} onFile={onFile}>
      <FileLine file={file} />
    </FileLink>
  );
}

export function PhotoView({ file, onClose }: { file: ChatFile; onClose: () => void }) {
  const [big, setBig] = useState(false);
  const [failed, setFailed] = useState(false);
  const view = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = close.current!;
    // Пока фото движется по инерции, первое касание крестика может
    // остановить движение без события click. Не пропускаем это касание
    // и не даем ему нажать кнопку под закрытым окном.
    const finish = (event: TouchEvent) => {
      const point = event.changedTouches[0];
      if (!point || event.touches.length || !button.contains(document.elementFromPoint(point.clientX, point.clientY))) return;
      if (event.cancelable) event.preventDefault();
      onClose();
    };
    button.addEventListener("touchend", finish, { passive: false });
    return () => button.removeEventListener("touchend", finish);
  }, [onClose]);
  useLayoutEffect(() => {
    const dialog = view.current!;
    const root = document.getElementById("root")!;
    const overflow = root.style.overflowY;
    // Фото — в отдельном слое браузера. Останавливаем инерцию списка
    // под ним, в том числе незавершенный плавный переход к концу.
    if (dialog.showModal) dialog.showModal();
    else dialog.setAttribute("open", "");
    root.scrollTo({ top: root.scrollTop, behavior: "instant" });
    root.style.overflowY = "hidden";
    return () => {
      root.style.overflowY = overflow;
      dialog.close?.();
    };
  }, []);
  return (
    <dialog
      ref={view}
      className="as-view"
      aria-modal="true"
      aria-label={t("assistant.file.word")}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className={`as-view-body ${big ? "is-big" : ""}`} onClick={(event) => event.target === event.currentTarget && onClose()}>
        {failed ? (
          <p>{t("assistant.file.failed")}</p>
        ) : (
          // Нажатие приближает: мелкие цифры чека видно без щипка
          <img
            src={file.gone ? thumbUrl(file) : fullUrl(file)}
            decoding="async"
            alt={t("assistant.file.word")}
            style={{ backgroundImage: `url("${thumbUrl(file)}")`, aspectRatio: `${file.w ?? 3} / ${file.h ?? 4}` }}
            width={file.w}
            height={file.h}
            onClick={() => setBig((value) => !value)}
            onError={() => setFailed(true)}
          />
        )}
      </div>
      {file.gone && <p className="as-view-note">{t("assistant.file.photo.gone")}</p>}
      <button ref={close} type="button" className="as-view-close" aria-label={t("common.close")} onClick={onClose}>
        <X aria-hidden="true" />
      </button>
    </dialog>
  );
}
