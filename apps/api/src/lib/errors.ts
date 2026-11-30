// Ошибки API: код для клиентов и текст по-русски для людей и простых клиентов.
export const MESSAGES: Record<string, string> = {
  "auth.invalid_credentials": "Неверный логин или пароль",
  "auth.locked": "Слишком много неудачных попыток. Подождите и попробуйте снова",
  "auth.blocked": "Администратор закрыл доступ этому аккаунту",
  "auth.login_token_invalid": "Вход устарел, начните заново",
  "auth.totp_invalid": "Код из приложения не подошел",
  "auth.totp_not_ready": "Сначала отсканируйте QR-код",
  "auth.invite_invalid": "Код приглашения не подходит",
  "auth.reset_invalid": "Код сброса не подходит",
  "auth.password_short": "Пароль короче 12 знаков",
  "auth.password_long": "Пароль длиннее 128 знаков",
  "auth.password_weak": "В пароле нужны и буквы, и цифры",
  "auth.password_leaked": "Этот пароль встречался в утечках, придумайте другой",
  "auth.password_wrong": "Текущий пароль неверный",
  "auth.unauthorized": "Войдите в аккаунт",
  "auth.forbidden": "Только для администратора",
  "auth.origin": "Запрос с чужого сайта отклонен",
  "admin.login_taken": "Такой логин уже есть",
  "admin.not_member": "Это действие только для участников",
  "admin.terminal_only": "Пароль и код администратора меняются только командой на сервере",
  "common.validation": "Неверные данные запроса",
  "common.not_found": "Не найдено",
  "common.internal": "Ошибка сервера",
};

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(MESSAGES[code] ?? code);
  }
}
