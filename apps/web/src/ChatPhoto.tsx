// Фото в переписке: миниатюра в сообщении и просмотр на весь экран.
// Полное фото загружается, только когда его открыли
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import type { ChatFile } from "./data";
import { t } from "./i18n";
import { fullUrl, thumbUrl } from "./photo";

// Высота известна до загрузки: чат не прыгает. Очень длинный снимок
// в чате обрезан снизу, целиком — по нажатию
const ratio = (file: ChatFile) => Math.min(1.6, Math.max(0.75, (file.w ?? 3) / (file.h ?? 4)));

export function ChatPhoto({ file, onOpen }: { file: ChatFile; onOpen: (file: ChatFile) => void }) {
  return (
    <button type="button" className="as-photo" style={{ aspectRatio: ratio(file) }} aria-label={t("assistant.file.open")} onClick={() => onOpen(file)}>
      <img src={thumbUrl(file)} alt={t("assistant.file.photo")} decoding="async" />
    </button>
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
    <div className="as-view" role="dialog" aria-modal="true" aria-label={t("assistant.file.photo")}>
      <div className={`as-view-body ${big ? "is-big" : ""}`} onClick={(event) => event.target === event.currentTarget && onClose()}>
        {failed ? (
          <p>{t("assistant.file.failed")}</p>
        ) : (
          // Нажатие приближает: мелкие цифры чека видно без щипка
          <img
            src={fullUrl(file)}
            alt={t("assistant.file.photo")}
            style={{ backgroundImage: `url("${thumbUrl(file)}")`, aspectRatio: `${file.w ?? 3} / ${file.h ?? 4}` }}
            width={file.w}
            height={file.h}
            onClick={() => setBig((value) => !value)}
            onError={() => setFailed(true)}
          />
        )}
      </div>
      <button ref={close} type="button" className="as-view-close" aria-label={t("common.close")} onClick={onClose}>
        <X aria-hidden="true" />
      </button>
    </div>
  );
}
