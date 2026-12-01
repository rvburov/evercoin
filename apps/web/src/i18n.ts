// Язык интерфейса: тексты в shared/strings/<язык>.json, ключи по разделам
// (как в AI Capper). Русский — основной: чего нет в en.json, берется из него.
// Язык выбирают в «Настройки» → «Язык»; до входа — последний выбранный
// на устройстве, иначе язык браузера.
import i18n from "i18next";
import ru from "../../../shared/strings/ru.json";
import en from "../../../shared/strings/en.json";

export type Language = "ru" | "en";
export const LANGUAGES: Language[] = ["ru", "en"];
const SAVED = "evercoin-lang";

export function pickLanguage(wanted: readonly string[]): Language {
  for (const tag of wanted) {
    const base = tag.toLowerCase().split("-")[0];
    if (base === "ru" || base === "en") return base;
  }
  return "ru";
}

function startLanguage(): Language {
  try {
    const saved = localStorage.getItem(SAVED);
    if (saved === "ru" || saved === "en") return saved;
  } catch {
    // без localStorage — язык браузера
  }
  if (typeof navigator === "undefined") return "ru";
  return pickLanguage(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

void i18n.init({
  resources: { ru: { translation: ru }, en: { translation: en } },
  lng: startLanguage(),
  fallbackLng: "ru",
  supportedLngs: LANGUAGES,
  initAsync: false,
  interpolation: { escapeValue: false },
  returnNull: false,
});

function mark(language: string) {
  if (typeof document !== "undefined") document.documentElement.lang = language;
}
mark(i18n.language);

export const t = i18n.t.bind(i18n);
export const language = (): Language => (i18n.language === "en" ? "en" : "ru");
// Локаль для Intl: в английском — британский порядок дат и неделя с понедельника
export const locale = () => (language() === "en" ? "en-GB" : "ru-RU");
// Есть ли текст с таким ключом: для кодов ошибок сервера
export const hasText = (key: string) => i18n.exists(key);
// Текст на заданном языке, не меняя текущий
export const textIn = (lng: Language, key: string) => i18n.getFixedT(lng)(key as never) as string;
export const textOf = (key: string, values?: Record<string, unknown>) =>
  (i18n.t as (key: string, values?: Record<string, unknown>) => string)(key, values);

export function setLanguage(next: Language) {
  try {
    localStorage.setItem(SAVED, next);
  } catch {
    // запомнится до перезагрузки
  }
  if (i18n.language === next) return;
  void i18n.changeLanguage(next);
  mark(next);
}
