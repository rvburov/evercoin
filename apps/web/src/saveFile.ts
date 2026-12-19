// Открыть или сохранить файл: выписка в чате, файл от помощника, выгрузка учета.
// В приложении с экрана «Домой» iOS открывает ссылку на файл вместо самого
// приложения и без кнопки «Назад» (ошибки WebKit 236943 и 290847): выйти можно,
// только закрыв приложение. Поэтому там файл загружает приложение и отдает
// системному меню «Поделиться»: просмотр, «Файлы», печать. Везде, кроме
// iPhone и iPad с экрана «Домой», — обычная ссылка
import { t } from "./i18n";
import { isIos, isStandalone } from "./pwa";

export const sharesFiles = () => isIos() && isStandalone() && typeof navigator.canShare === "function";

function follow(source: string | File, name: string) {
  const anchor = document.createElement("a");
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  if (url !== source) setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Имя файла от помощника знает только сервер
function nameOf(header: string | null): string {
  const wide = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "")?.[1];
  if (wide) return decodeURIComponent(wide);
  return /filename="([^"]+)"/i.exec(header ?? "")?.[1] ?? "evercoin";
}

async function load(href: string, name: string): Promise<File> {
  const response = await fetch(href, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`файл: ${response.status}`);
  const blob = await response.blob();
  return new File([blob], name || nameOf(response.headers.get("content-disposition")), { type: blob.type });
}

// Загружен, но меню iOS не открыла: между нажатием и меню прошло больше
// нескольких секунд. Второе нажатие открывает его сразу, без загрузки. Через
// минуту файл загружается заново: в выгрузке учета уже могут быть новые операции
const READY_MS = 60_000;
let ready: { href: string; file: File; at: number } | null = null;

// say — сообщение человеку; loaded — файл загружен, дальше ждем только меню.
// true — файл отдан
export async function saveFile(source: string | File, name: string, say: (text: string) => void, loaded?: () => void): Promise<boolean> {
  if (!sharesFiles()) {
    follow(source, name);
    return true;
  }
  try {
    const href = typeof source === "string" ? source : "";
    const kept = ready && ready.href === href && Date.now() - ready.at < READY_MS ? ready.file : null;
    ready = null;
    const file = typeof source !== "string" ? source : (kept ?? (await load(href, name)));
    loaded?.();
    if (!navigator.canShare({ files: [file] })) {
      follow(source, name);
      return true;
    }
    try {
      await navigator.share({ files: [file] });
    } catch (error) {
      const reason = error instanceof DOMException ? error.name : "";
      if (reason === "NotAllowedError") {
        if (href) ready = { href, file, at: Date.now() };
        say(t("common.fileReady"));
        return false;
      }
      // Меню закрыли или оно уже открыто
      if (reason !== "AbortError" && reason !== "InvalidStateError") throw error;
      return false;
    }
    return true;
  } catch {
    say(t("common.fileFailed"));
    return false;
  }
}
