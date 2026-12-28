// Карточка ответа помощника с блоками (вариант В, docs/ASSISTANT.md):
// статус, итог, «Как понял», строки на объект или шаги, «Что мешает»
// с выбором, варианты ответа, кнопки. Сервер собирает блоки из того, что
// нашли и сделали инструменты; запись — строкой, как в ленте, и план ее
// статьи берутся из книги на устройстве. После нажатия карточка меняет
// статус на месте.
import { useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowRight,
  Ban,
  Calculator,
  ChartPie,
  Check,
  ChevronRight,
  Clock3,
  Coins,
  Filter,
  Hash,
  Lightbulb,
  MessageCircleQuestion,
  Pencil,
  Trash2,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import {
  colorCss,
  entryById,
  altMoney,
  balanceOf,
  currencyOf,
  money,
  plainAmount,
  sharePercent,
  today,
  type ChatCard,
  type ChatCardRow,
  type ChatMessage,
  type ChatOption,
  type Entry,
  type FinanceItem,
  type FinanceState,
} from "./data";
import { ItemCircle, dayMonth, monthTotal } from "./OperationSheets";
import { shiftDays } from "./period";
import { debtsOf, freeOn, usedShare } from "./accounts";
import { Icon } from "./ui";
import { LearnedLine } from "./Memory";
import "./assistant-card.css";
import { locale, t } from "./i18n";

export type CardAct = "confirm" | "cancel" | "undo";

const STATUS_ICON: Record<NonNullable<ChatCard["status"]>, ReactNode> = {
  ask: <MessageCircleQuestion />,
  idea: <Lightbulb />,
  wait: <Clock3 />,
  recorded: <Check />,
  edited: <Check />,
  done: <Check />,
  deleted: <Trash2 />,
  cancelled: <Undo2 />,
  undone: <Undo2 />,
  refused: <Ban />,
};
// Плашка статуса: зеленая — сделано и предложение, желтая — ждет
// и уточняю, серая — удалено и отменено, красная — не сделаю
const STATUS_TONE: Record<NonNullable<ChatCard["status"]>, string> = {
  ask: "is-wait",
  idea: "is-ok",
  wait: "is-wait",
  recorded: "is-ok",
  edited: "is-ok",
  done: "is-ok",
  deleted: "is-off",
  cancelled: "is-off",
  undone: "is-off",
  refused: "is-no",
};
// Строк на объект сразу видно пять, остальное — «Показать все»
const ROWS_SHOWN = 5;

// Круг статьи из книги; статьи уже нет — серый круг, метка — #
function Orb({ item, tag, ask, fx }: { item?: FinanceItem; tag?: boolean; ask?: boolean; fx?: boolean }) {
  // Курс валюты — не статья: круг счета со значком монет
  if (fx && !item)
    return (
      <span className="op-circle" style={{ "--dc": "var(--account)" } as CSSProperties} aria-hidden="true">
        <Coins />
      </span>
    );
  if (ask && !item)
    return (
      <span className="op-circle" aria-hidden="true">
        <MessageCircleQuestion />
      </span>
    );
  if (tag && !item)
    return (
      <span className="op-circle as-hash" aria-hidden="true">
        <Hash />
      </span>
    );
  return item ? <ItemCircle item={item} /> : <span className="op-circle" aria-hidden="true" />;
}

// Операция строкой, как в ленте: круг статьи, статья, «счет · дата», сумма.
// Дата — если операция не того дня, что сообщение
function opLine(entry: Entry, state: FinanceState, day?: string) {
  const byId = (id: string) => state.items.find((item) => item.id === id);
  const source = byId(entry.sourceId);
  const target = byId(entry.targetId);
  const kind: "income" | "expense" | "transfer" = source?.kind === "income" ? "income" : target?.kind === "expense" ? "expense" : "transfer";
  // Долг — кругом счета «Долги» и именем
  const main = kind === "income" ? source : kind === "expense" ? target : ((entry.who && debtsOf(source, target)) || source);
  const via = kind === "income" ? target : source;
  const account = kind === "income" ? target : source;
  const sum = money(entry.amount, account ? currencyOf(account) : undefined);
  // Счет в другой валюте — серым сумма в основной по курсу дня операции
  const alt = account && entry.targetAmount === undefined ? altMoney(state, entry.amount, currencyOf(account), entry.date) : undefined;
  return {
    alt,
    kind,
    main,
    name: kind === "transfer" ? (entry.who ?? t("feed.transfer")) : (main?.name ?? ""),
    sub: [kind === "transfer" ? `${source?.name ?? ""} → ${target?.name ?? ""}` : (via?.name ?? ""), ...(entry.date === day ? [] : [dayMonth(entry.date)])].join(" · "),
    sum: kind === "income" ? `+${sum}` : kind === "expense" ? `−${sum}` : sum,
    tone: kind === "income" ? "is-plus" : kind === "expense" ? "is-minus" : "",
  };
}

function Row({ row, state, onOpen }: { row: ChatCardRow; state: FinanceState; onOpen?: (op: string) => void }) {
  const item = row.item ? state.items.find((entry) => entry.id === row.item) : undefined;
  const right = row.tag ? (
    <span className={`as-tag is-${row.tag}`}>{t(`assistant.card.tag.${row.tag}`)}</span>
  ) : row.now ? (
    <span className="as-chg">
      {/* Было — сверху, стало — снизу: названию хватает места */}
      {row.was && <s>{row.was}</s>}
      <b>{row.now}</b>
    </span>
  ) : row.sum ? (
    <span className={`as-op-sum ${row.tone ? "is-" + row.tone : ""}`}>
      {row.sum}
      {row.alt && <small>{row.alt}</small>}
    </span>
  ) : null;
  const body = (
    <>
      <Orb item={item} tag={row.glyph === "tag"} ask={row.glyph === "ask"} fx={row.glyph === "fx"} />
      <span className="as-op-names">
        <b>{row.name}</b>
        {row.sub && <small>{row.sub}</small>}
      </span>
      {right}
      {/* Полоса — отдельной строкой во всю ширину, под названием и суммой */}
      {row.bar !== undefined && (
        <i className={`as-row-bar ${row.limit ? "is-limit" : ""} ${row.over ? "is-over" : ""}`} aria-hidden="true">
          <em style={{ width: `${Math.max(row.bar ? 2 : 0, Math.round(row.bar * 100))}%` }} />
        </i>
      )}
    </>
  );
  // Операцию можно открыть, пока она есть в книге
  const op = row.op && entryById(state, row.op) !== undefined ? row.op : undefined;
  return op && onOpen ? (
    <button type="button" className="as-op" onClick={() => onOpen(op)}>
      {body}
    </button>
  ) : (
    <div className={`as-op ${row.muted ? "is-muted" : ""} ${row.bar !== undefined ? "has-bar" : ""}`}>{body}</div>
  );
}

// План статьи за месяц полосой: «Кафе за ноябрь 14 950 из 12 000 ₽»
function PlanBar({ item, month, state }: { item: FinanceItem; month: string; state: FinanceState }) {
  const plan = item.budget;
  if (!plan || item.kind === "account") return null;
  const spent = monthTotal(state, item, month, null);
  const over = item.kind === "expense" && spent > plan;
  const name = new Intl.DateTimeFormat(locale(), { month: "long", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`));
  return (
    <div className={`as-bar ${over ? "is-over" : ""} ${item.kind === "income" ? "is-income" : ""}`}>
      <p>
        <span>{t("assistant.card.barLabel", { name: item.name, month: name })}</span>
        <b>{t("assistant.card.barValue", { spent: plainAmount(spent), plan: money(plan, state.preferences.currency) })}</b>
      </p>
      <i>
        <em style={{ width: `${Math.min(100, Math.round((spent / plan) * 100))}%` }} />
      </i>
    </div>
  );
}

// Операция по кредитке: сколько осталось от лимита
function LimitBar({ item, state }: { item: FinanceItem; state: FinanceState }) {
  const limit = item.terms?.limit;
  if (!limit || item.archived) return null;
  const balance = balanceOf(state, item, today);
  const currency = currencyOf(item);
  return (
    <div className="as-bar is-limit">
      <p>
        <span>{t("assistant.card.limitLabel")}</span>
        <b>{t("assistant.card.barValue", { spent: plainAmount(freeOn(item, balance)), plan: money(limit, currency) })}</b>
      </p>
      <i>
        <em style={{ width: `${Math.round(usedShare(limit, balance) * 100)}%` }} />
      </i>
    </div>
  );
}

// Заголовок карточки записи: «Записал расход», у SMS — «… из SMS»
function recordTitle(msg: ChatMessage, kind: "income" | "expense" | "transfer"): string {
  const title = t(`assistant.recorded.${kind}`);
  return msg.id.startsWith("sms-") ? `${title} ${t("assistant.card.fromSms")}` : title;
}

export function CardBody({
  msg,
  card,
  state,
  open,
  busy,
  onEdit,
  onAct,
  onOption,
  onFeed,
  onStats,
  onOpen,
  onMemory,
}: {
  msg: ChatMessage;
  card: ChatCard;
  state: FinanceState;
  // Кнопки «Подтвердить» еще не нажаты
  open: boolean;
  busy: boolean;
  onEdit: (entryId: string) => void;
  onAct?: (msg: ChatMessage, what: CardAct, choices?: Record<string, string>) => void;
  onOption: (option: ChatOption) => void;
  onFeed?: (msg: ChatMessage) => void;
  onStats?: (stats: NonNullable<ChatCard["stats"]>) => void;
  // «Открыть архив», «Открыть на главной», «Открыть «Что запомнил»»
  onOpen?: (open: NonNullable<ChatCard["open"]>) => void;
  // «Запомнил: …»: открыть запись памяти
  onMemory?: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const entry = card.op ? entryById(state, card.op) : undefined;
  const line = entry ? opLine(entry, state, msg.date) : null;
  const status = card.status;
  // Одна запись или правка одной операции: заголовок — в плашке статуса
  const single =
    status !== "wait" && status !== "idea" && (Boolean(line) || (card.rows?.length === 1 && Boolean(card.rows[0]?.op) && !card.feed && !card.steps));
  const statusText =
    status === "recorded" && line && !(entry?.who && card.title)
      ? recordTitle(msg, line.kind)
      : single && card.title
        ? card.title
        : status
          ? t(`assistant.card.status.${status}`)
          : "";
  const faded = status === "deleted" || status === "cancelled" || status === "undone";
  // Ответ по данным: заголовок сообщения («Октябрь»). Итог уже крупно
  // в карточке — второй раз его не пишем
  const title = single ? "" : (card.title ?? (card.total || card.rank ? "" : msg.title));
  const rows = card.rows ?? [];
  const shown = all || card.feed ? rows.slice(0, card.feed ? ROWS_SHOWN : rows.length) : rows.slice(0, rows.length > ROWS_SHOWN + 1 ? ROWS_SHOWN : rows.length);
  const hidden = rows.length - shown.length;
  const asks = card.choose ?? [];
  const ready = asks.every((ask) => chosen[ask.key]);
  // Вопрос и отказ — текст сразу под статусом, остальное — фраза в конце
  const textFirst = status === "ask" || status === "refused";
  const say = msg.text ? <p className="as-bot-text as-say">{msg.text}</p> : null;
  const rank = card.rank;
  const top = rank ? Math.max(...rank.rows.map((row) => row.share), 0.0001) : 1;
  const barItem = card.bar ? state.items.find((item) => item.id === card.bar!.item) : undefined;
  const limited = entry && [entry.sourceId, entry.targetId].map((id) => state.items.find((item) => item.id === id)).find((item) => item?.terms?.limit);
  const entryItem = entry && line?.kind !== "transfer" ? line?.main : undefined;
  return (
    <>
      {statusText && (
        <p className={`as-status ${status ? STATUS_TONE[status] : ""}`}>
          {status && STATUS_ICON[status]}
          <span>{statusText}</span>
        </p>
      )}
      {title && (
        <p className="as-bot-title as-card-title">
          <span>
            {title}
            {card.sum && (
              <>
                {" · "}
                <span className={faded ? "is-muted" : card.tone ? "is-" + card.tone : ""}>{card.sum}</span>
              </>
            )}
          </span>
        </p>
      )}
      {card.total && (
        <p className="as-total">
          <span>{card.total.label}</span>
          <b className={card.total.tone ? "is-" + card.total.tone : ""}>{card.total.value}</b>
        </p>
      )}
      {card.note && <p className="as-note">{card.note}</p>}
      {textFirst && say}
      {card.plate?.length ? (
        <div className="as-plate">
          {card.plate.map((cell) => (
            <span key={cell.label}>
              <small>{cell.label}</small>
              <b className={cell.tone ? "is-" + cell.tone : ""}>{cell.value}</b>
            </span>
          ))}
        </div>
      ) : null}
      {card.cond?.length ? (
        <p className="as-cond">
          <Filter aria-label={t("assistant.card.understood")} />
          {card.cond.map((chip) => (
            <i key={chip}>{chip}</i>
          ))}
        </p>
      ) : null}
      {line && entry && (
        <button type="button" className="as-op" onClick={() => onEdit(entry.id)}>
          <Orb item={line.main} />
          <span className="as-op-names">
            <b>{line.name}</b>
            <small>{line.sub}</small>
          </span>
          <span className={`as-op-sum ${line.tone}`}>
            {line.sum}
            {line.alt && <small>{line.alt}</small>}
          </span>
        </button>
      )}
      {entryItem && !faded && <PlanBar item={entryItem} month={entry!.date.slice(0, 7)} state={state} />}
      {limited && !faded && <LimitBar item={limited} state={state} />}
      {barItem && <PlanBar item={barItem} month={card.bar!.month} state={state} />}
      {/* Запись уже не найти в книге — прежние строки «ключ: значение» */}
      {msg.facts && status === "recorded" && !line && !rows.length && (
        <dl className="as-facts">
          {msg.facts.map(([key, value, tone]) => (
            <div key={key}>
              <dt>{key}:</dt>
              <dd className={tone ? "is-" + tone : ""}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {rank && (
        <div className="as-rank">
          <p className="as-total">
            <span>{rank.label}</span>
            <b>{rank.total}</b>
          </p>
          {rank.rows.map((row) => {
            const item = row.item ? state.items.find((entry) => entry.id === row.item) : undefined;
            const color = item?.kind === "account" ? "var(--account)" : item ? colorCss(item.color || (item.kind === "income" ? "s1" : undefined)) : "var(--idle)";
            return (
              <div className="as-rank-row" key={row.name}>
                <Orb item={item} tag />
                <span className="as-rank-main">
                  <b>{row.name}</b>
                  <i>
                    <em style={{ width: `${Math.max(2, Math.round((row.share / top) * 100))}%`, background: color } as CSSProperties} />
                  </i>
                  {/* Сумма под полосой: названию — вся ширина */}
                  <span className="as-rank-sum">
                    <span>{row.sum}</span>
                    <small>{sharePercent(row.share, 1)}</small>
                  </span>
                </span>
              </div>
            );
          })}
          {rank.rest && <p className="as-rest">{rank.rest}</p>}
        </div>
      )}
      {shown.length > 0 && (
        <div className={`as-list ${faded ? "is-faded" : ""}`}>
          {shown.map((row, index) => (
            <Row key={`${row.op ?? row.item ?? ""}-${index}`} row={row} state={state} onOpen={faded ? undefined : onEdit} />
          ))}
        </div>
      )}
      {card.rest && <p className="as-rest">{card.rest}</p>}
      {card.feed && onFeed && !faded ? (
        <button type="button" className="as-more" onClick={() => onFeed(msg)}>
          {t("assistant.card.feed", { count: card.feed })}
          <ChevronRight aria-hidden="true" />
        </button>
      ) : hidden > 0 ? (
        <button type="button" className="as-more" onClick={() => setAll(true)}>
          {t("assistant.card.more", { count: hidden })}
          <ChevronRight aria-hidden="true" />
        </button>
      ) : null}
      {card.diff?.map((row, index) => (
        // Длинное «было → стало» — столбиком: имя целиком, без обрезки
        <p className={`as-diff ${(row.was ?? "").length + row.now.length > 22 ? "is-col" : ""}`} key={`${row.label}-${index}`}>
          <span>{row.label}</span>
          {row.was && <s>{row.was}</s>}
          {row.was && <ArrowRight aria-hidden="true" />}
          <b>{row.now}</b>
        </p>
      ))}
      {card.steps?.length ? (
        <ol className="as-steps">
          {card.steps.map((step, index) => {
            const from = step.move ? state.items.find((item) => item.id === step.move![0]) : undefined;
            const to = step.move ? state.items.find((item) => item.id === step.move![1]) : undefined;
            return (
              <li key={index}>
                <span className="as-step-n">{index + 1}</span>
                <span>
                  <span className="as-step-t">
                    {step.title}
                    {step.sum && (
                      <>
                        {" · "}
                        <span className={step.tone ? "is-" + step.tone : ""}>{step.sum}</span>
                      </>
                    )}
                  </span>
                  {step.sub && <span className="as-step-s">{step.sub}</span>}
                  {from && to && (
                    <span className="as-move">
                      <span>
                        <Orb item={from} />
                        {from.name}
                      </span>
                      <span>
                        <ArrowRight aria-hidden="true" />
                        <Orb item={to} />
                        {to.name}
                      </span>
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
      {open &&
        asks.map((ask) => (
          <div className={ask.key.startsWith("review:") ? "as-warn as-review" : "as-warn"} key={ask.key}>
            <p>
              <TriangleAlert aria-hidden="true" />
              <b>{ask.text}</b>
            </p>
            {ask.groups.map((group, index) => (
              <div key={index} className="as-warn-group">
                {group.title && <small>{group.title}</small>}
                <div className="as-chips">
                  {group.options.map((option) => {
                    const on = chosen[ask.key] === option.value;
                    const item = option.item ? state.items.find((entry) => entry.id === option.item) : undefined;
                    return (
                      <button
                        type="button"
                        key={option.value ?? option.label}
                        className={`as-chip ${on ? "is-on" : option.item ? "" : "is-plain"}`}
                        aria-pressed={on}
                        onClick={() => setChosen((current) => {
                          const next = { ...current };
                          if (on && ask.key.startsWith("review:")) delete next[ask.key];
                          else next[ask.key] = option.value ?? option.label;
                          return next;
                        })}
                      >
                        {on ? <Check aria-hidden="true" /> : option.item && <Orb item={item} />}
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ))}
      {!textFirst && say}
      {card.basis?.length ? (
        <p className="as-cond is-basis">
          <Calculator aria-label={t("assistant.card.basis")} />
          {card.basis.map((chip) => (
            <i key={chip}>{chip}</i>
          ))}
        </p>
      ) : null}
      {card.options?.length && status !== "cancelled" && !msg.action?.state ? (
        <div className="as-chips as-options">
          {card.options.map((option) => {
            const item = option.item ? state.items.find((entry) => entry.id === option.item) : undefined;
            return (
              <button
                type="button"
                key={option.label}
                className={`as-chip ${item || option.icon ? "" : "is-plain"}`}
                disabled={busy}
                onClick={() => onOption(option)}
              >
                {item && <Orb item={item} />}
                {!item && option.icon && (
                  <span className="op-circle" style={{ "--dc": "var(--account)" } as CSSProperties}>
                    <Icon name={option.icon} size={13} />
                  </span>
                )}
                {option.label}
              </button>
            );
          })}
        </div>
      ) : null}
      {card.learned?.length && onMemory && !faded ? <LearnedLine ids={card.learned} state={state} onOpen={onMemory} /> : null}
      {open && onAct && msg.action?.kind === "confirm" && (
        <div className="as-actions">
          <button
            type="button"
            className={`as-act ${card.danger ? "is-danger" : "is-main"}`}
            disabled={busy || !ready}
            onClick={() => onAct(msg, "confirm", asks.length ? chosen : undefined)}
          >
            {card.button || t("assistant.confirm")}
          </button>
          <button type="button" className="as-act" disabled={busy} onClick={() => onAct(msg, "cancel")}>
            {t(msg.id.startsWith("sms-") || card.skip ? "assistant.card.noRecord" : "common.cancel")}
          </button>
        </div>
      )}
      {card.stats && onStats && (
        <div className="as-actions is-one">
          <button type="button" className="as-act" onClick={() => onStats(card.stats!)}>
            <ChartPie aria-hidden="true" />
            {t("assistant.card.stats")}
          </button>
        </div>
      )}
      {card.open && onOpen && (
        <div className="as-actions is-one">
          <button type="button" className="as-act" onClick={() => onOpen(card.open!)}>
            {t(`assistant.card.open.${card.open.to}`)}
          </button>
        </div>
      )}
    </>
  );
}

// Низ карточки: «Изменить», «Отменить до …» и время
export function CardFoot({
  msg,
  card,
  state,
  onEdit,
  onEditItem,
  onAct,
}: {
  msg: ChatMessage;
  card: ChatCard;
  state: FinanceState;
  onEdit: (entryId: string) => void;
  // Новый счет или статья: «Изменить» открывает его карточку
  onEditItem?: (itemId: string) => void;
  onAct?: (msg: ChatMessage, what: CardAct) => void;
}) {
  const action = msg.action;
  const undo = action?.kind === "undo" && !action.state && onAct;
  const entryId = card.op ?? msg.entryId;
  const edit = entryId && entryById(state, entryId) !== undefined && card.status !== "undone" ? entryId : undefined;
  const itemId =
    !edit && card.item && onEditItem && card.status !== "undone" && state.items.some((item) => item.id === card.item && !item.archived)
      ? card.item
      : undefined;
  // «Отменить» действует неделю с ответа
  const until = dayMonth(shiftDays(msg.date, 7));
  return (
    <div className={`as-bot-foot ${edit || itemId || undo ? "has-edit" : ""}`}>
      <span className="as-foot-acts">
        {edit && (
          <button type="button" className="as-edit" onClick={() => onEdit(edit)}>
            <Pencil aria-hidden="true" />
            {t("assistant.edit")}
          </button>
        )}
        {itemId && onEditItem && (
          <button type="button" className="as-edit" onClick={() => onEditItem(itemId)}>
            <Pencil aria-hidden="true" />
            {t("assistant.edit")}
          </button>
        )}
        {undo && (
          <button type="button" className="as-edit as-undo" onClick={() => onAct(msg, "undo")}>
            <Undo2 aria-hidden="true" />
            {t("assistant.undo")}
          </button>
        )}
        {undo && !edit && !itemId && <span className="as-until">{t("assistant.card.until", { date: until })}</span>}
      </span>
      <span className="as-time">{msg.time}</span>
    </div>
  );
}

// Прежняя запись без карточки — карточка записи, пока операция есть в книге
export function cardFor(msg: ChatMessage, state: FinanceState): ChatCard | null {
  if (msg.card) return msg.card;
  if (msg.who === "bot" && msg.entryId && !msg.action?.state && entryById(state, msg.entryId) !== undefined)
    return { status: "recorded", op: msg.entryId };
  return null;
}

// Карточка после нажатия: та же, новый статус. Подтверждено — итог
// с сервера; отменено — статус и итог, без строк и кнопок
export function cardAfter(card: ChatCard, what: CardAct, answer?: ChatCard, entry?: { title: string; sum: string }): ChatCard {
  if (what === "confirm" && answer && answer.status !== "cancelled") return answer;
  // Отмена и устаревшее предложение — «Отменено», после «Отменить» — тоже
  const status = what === "undo" ? "undone" : "cancelled";
  const title = card.title ?? entry?.title;
  const sum = card.sum ?? entry?.sum;
  return {
    status,
    ...(title ? { title } : {}),
    ...(sum ? { sum } : {}),
    ...(answer?.note ? { note: answer.note } : {}),
  };
}
