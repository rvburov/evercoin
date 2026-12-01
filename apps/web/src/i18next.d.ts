import "i18next";
import type ru from "../../../shared/strings/ru.json";

// Ключи t("...") проверяются при сборке: опечатка в ключе — ошибка tsc.
declare module "i18next" {
  interface CustomTypeOptions {
    resources: { translation: typeof ru };
    returnNull: false;
  }
}
