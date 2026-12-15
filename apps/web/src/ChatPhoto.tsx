// Фото в переписке: миниатюра в сообщении и просмотр на весь экран. PDF —
// строка с именем, нажатие скачивает.
// Полное фото загружается, только когда его открыли
import { useEffect, useRef, useState } from "react";
import { FileText, X } from "lucide-react";
import type { ChatFile } from "./data";
import { t } from "./i18n";
import { fileSize, fullUrl, thumbUrl } from "./photo";

// Высота известна до загрузки: чат не прыгает. Очень длинный снимок
// в чате обрезан снизу, целиком — по нажатию
const ratio = (file: ChatFile) => Math.min(1.6, Math.max(0.75, (file.w ?? 3) / (file.h ?? 4)));

export function ChatPhoto({ file, onOpen }: { file: ChatFile; onOpen: (file: ChatFile) => void }) {
  return (
    <button type="button" className="as-photo" style={{ aspectRatio: ratio(file) }} aria-label={t("assistant.file.open")} onClick={() => onOpen(file)}>
      <img src={thumbUrl(file)} alt={t("assistant.file.word")} decoding="async" />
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

// В демо файла на сервере нет, старый сервер удалил: строка без ссылки
export function ChatPdf({ file }: { file: ChatFile }) {
  if (file.gone || file.src !== undefined)
    return (
      <div className="as-file">
        <FileLine file={file} />
      </div>
    );
  return (
    <a className="as-file" href={fullUrl(file)} download={file.name || true}>
      <FileLine file={file} />
    </a>
  );
}

export function PhotoView({ file, onClose }: { file: ChatFile; onClose: () => void }) {
  const [big, setBig] = useState(false);
  const [failed, setFailed] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    close.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      before?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="as-view" role="dialog" aria-modal="true" aria-label={t("assistant.file.word")}>
      <div className={`as-view-body ${big ? "is-big" : ""}`} onClick={(event) => event.target === event.currentTarget && onClose()}>
        {failed ? (
          <p>{t("assistant.file.failed")}</p>
        ) : (
          // Нажатие приближает: мелкие цифры чека видно без щипка
          <img
            src={file.gone ? thumbUrl(file) : fullUrl(file)}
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
    </div>
  );
}
