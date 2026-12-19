// Одно сообщение переписки: свое, SMS банка, карточка или прежний ответ.
// Перерисовывается, только когда меняется оно само, учет или кнопки
import { Component, memo, type ReactNode } from "react";
import { Check, Download, MessageSquareText, Mic, Pencil, Undo2 } from "lucide-react";
import { CardBody, CardFoot, cardFor, type CardAct } from "./AssistantCard";
import { ChatPdf, ChatPhoto, FileLink, type OnFile } from "./ChatPhoto";
import type { ChatCard, ChatFile, ChatMessage, ChatOption, FinanceState } from "./data";
import { t } from "./i18n";
import { dayMonth } from "./OperationSheets";

// В истории могут остаться карточки старого формата. Ошибка в одной
// карточке не должна закрывать всю переписку и нижнее меню.
export class BubbleBoundary extends Component<{ msg: ChatMessage; children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(previous: Readonly<{ msg: ChatMessage }>) {
    if (this.state.failed && previous.msg !== this.props.msg) this.setState({ failed: false });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { text } = this.props.msg;
    return (
      <div className="as-bot">
        {typeof text === "string" && text && <p className="as-bot-text">{text}</p>}
        <p className="as-bot-text">{t("assistant.messageUnavailable")}</p>
      </div>
    );
  }
}

// Кнопки в сообщениях. Объект один на все время: новый перерисовал бы чат
export interface BubbleActions {
  onEdit: (entryId: string) => void;
  onEditItem?: (itemId: string) => void;
  // Кнопки агента: «Подтвердить», «Отмена», «Отменить»
  onAct?: (msg: ChatMessage, what: CardAct, choices?: Record<string, string>) => void;
  onOption: (option: ChatOption, msg: ChatMessage) => void;
  onFeed?: (msg: ChatMessage) => void;
  onStats: (stats: NonNullable<ChatCard["stats"]>) => void;
  onOpen: (open: NonNullable<ChatCard["open"]>) => void;
  onMemory: (id: string) => void;
  fileUrl?: (actionId: string) => string;
  onPhoto: (file: ChatFile) => void;
  onFile?: OnFile;
}

export const Bubble = memo(function Bubble({
  msg,
  sms,
  state,
  busy,
  actions,
}: {
  msg: ChatMessage;
  // SMS, на которую отвечает карточка: ее текст — сверху той же карточки
  sms?: ChatMessage;
  state: FinanceState;
  busy: boolean;
  actions: BubbleActions;
}) {
  if (msg.who === "me")
    return (
      <div className={`as-me ${msg.file ? (msg.file.kind === "pdf" ? "has-file" : "has-photo") : ""}`}>
        {msg.file && (msg.file.kind === "pdf" ? <ChatPdf file={msg.file} onFile={actions.onFile} /> : <ChatPhoto file={msg.file} onOpen={actions.onPhoto} />)}
        {msg.text && <p>{msg.text}</p>}
        <span className="as-meta">
          {msg.voice && (
            <>
              <Mic aria-label={t("assistant.byVoice")} />
              {msg.voice} ·
            </>
          )}{" "}
          {msg.time}
        </span>
      </div>
    );
  // SMS банка из импорта, пока помощник ее разбирает; с ответом — одна карточка
  if (msg.who === "sms") return <SmsText sms={msg} alone />;
  const head = sms && <SmsText sms={sms} />;
  const action = msg.action;
  const open = action && !action.state;
  const card = cardFor(msg, state);
  if (card)
    return (
      <div className={`as-bot as-card ${open && action.kind === "confirm" ? "is-wait" : ""} ${sms ? "has-sms" : ""}`}>
        {head}
        <CardBody
          msg={msg}
          card={card}
          state={state}
          open={Boolean(open && action.kind === "confirm")}
          busy={busy}
          onEdit={actions.onEdit}
          onAct={actions.onAct}
          onOption={(option) => actions.onOption(option, msg)}
          onFeed={actions.onFeed}
          onStats={actions.onStats}
          onOpen={actions.onOpen}
          onMemory={actions.onMemory}
        />
        {msg.rows && <FoundRows msg={msg} onEdit={actions.onEdit} />}
        <CardFoot msg={msg} card={card} state={state} onEdit={actions.onEdit} onEditItem={actions.onEditItem} onAct={actions.onAct} />
      </div>
    );
  return (
    <div className={`as-bot ${msg.facts || msg.rows ? "has-facts" : ""} ${action?.kind === "confirm" ? "is-confirm" : ""} ${sms ? "has-sms" : ""}`}>
      {head}
      {msg.title && (
        <p className="as-bot-title">
          {(msg.entryId || action?.kind === "undo") && (
            <span className="as-ok" aria-hidden="true">
              <Check />
            </span>
          )}
          {msg.title}
        </p>
      )}
      {msg.text && <p className="as-bot-text">{msg.text}</p>}
      {msg.facts && (
        <dl className="as-facts">
          {msg.facts.map(([key, value, tone]) => (
            <div key={key}>
              <dt>{key}:</dt>
              <dd className={tone ? "is-" + tone : ""}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {msg.rows && <FoundRows msg={msg} onEdit={actions.onEdit} />}
      {open && action.kind === "confirm" && actions.onAct && (
        <div className="as-actions">
          <button type="button" className="as-act is-main" onClick={() => actions.onAct?.(msg, "confirm")}>
            {t("assistant.confirm")}
          </button>
          <button type="button" className="as-act" onClick={() => actions.onAct?.(msg, "cancel")}>
            {t("common.cancel")}
          </button>
        </div>
      )}
      {action?.kind === "file" && actions.fileUrl && (
        <div className="as-actions">
          <FileLink className="as-act is-main" href={actions.fileUrl(action.id)} onFile={actions.onFile}>
            <Download aria-hidden="true" />
            {t("assistant.download")}
          </FileLink>
        </div>
      )}
      {action?.kind === "confirm" && action.state && (
        <p className="as-act-state">{t(action.state === "cancelled" ? "assistant.stateCancelled" : "assistant.stateConfirmed")}</p>
      )}
      <div className={`as-bot-foot ${msg.entryId || (open && action.kind === "undo") ? "has-edit" : ""}`}>
        {msg.entryId && action?.state !== "undone" && (
          <button
            type="button"
            className="as-edit"
            onClick={() => actions.onEdit(msg.entryId!)}
          >
            <Pencil aria-hidden="true" />
            {t("assistant.edit")}
          </button>
        )}
        {open && action.kind === "undo" && actions.onAct && (
          <button type="button" className="as-edit as-undo" onClick={() => actions.onAct?.(msg, "undo")}>
            <Undo2 aria-hidden="true" />
            {t("assistant.undo")}
          </button>
        )}
        {action?.state === "undone" && <span className="as-act-state">{t("assistant.stateUndone")}</span>}
        <span className="as-time">{msg.time}</span>
      </div>
    </div>
  );
});

// Текст SMS банка: отдельно или сверху карточки ответа
function SmsText({ sms, alone }: { sms: ChatMessage; alone?: boolean }) {
  return (
    <div className="as-sms">
      <p className="as-sms-from">
        <MessageSquareText aria-hidden="true" />
        {sms.sender ? t("sms.from", { sender: sms.sender }) : "SMS"}
      </p>
      <p className="as-sms-text">{sms.text}</p>
      {alone && <span className="as-meta">{sms.time}</span>}
    </div>
  );
}

// Найденные операции списком: нажатие открывает операцию
function FoundRows({ msg, onEdit }: { msg: ChatMessage; onEdit: (entryId: string) => void }) {
  return (
    <ul className="as-rows">
      {(msg.rows ?? []).map((row) => (
        <li key={row.id}>
          <button type="button" onClick={() => onEdit(row.id)}>
            <span className="as-row-main">
              <b>{row.title}</b>
              <small>
                {dayMonth(row.date)}
                {row.sub ? ` · ${row.sub}` : ""}
              </small>
            </span>
            <span className={`as-row-sum ${row.tone ? "is-" + row.tone : ""}`}>{row.amount}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
