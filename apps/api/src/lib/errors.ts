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
  "admin.delete_terminal": "Аккаунт администратора удаляется только командой на сервере",
  "ledger.direction": "Так деньги не ходят: доход — на счет, расход — со счета, перевод — между своими счетами",
  "ledger.item_missing": "Доход, счет или расход не найден",
  "ledger.target_amount": "Для перевода между счетами в разных валютах нужна сумма зачисления",
  "ledger.target_amount_extra": "Сумма зачисления нужна только для перевода между валютами",
  "ledger.tag_missing": "Метка не найдена",
  "ledger.tag_taken": "Такая метка уже есть",
  "ledger.id_taken": "Этот идентификатор уже занят",
  "ledger.currency_locked": "Валюту счета с операциями не поменять",
  "ledger.currency_kind": "Валюта бывает только у счета",
  "ledger.repeat_until": "«Повторять до» раньше даты операции",
  "ledger.repeat_days": "Для повтора по неделям нужны дни недели",
  "ledger.timezone": "Неизвестный часовой пояс",
  "push.endpoint": "Этот браузер присылает уведомления через неизвестный сервис",
  "push.keys": "Неверные ключи подписки на уведомления",
  "push.no_devices": "Уведомления не включены ни на одном устройстве",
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
