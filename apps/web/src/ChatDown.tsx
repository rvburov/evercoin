// Низ переписки: пока человек внизу, новое сообщение листает чат к себе.
// Ушел читать старое — место не сбивается, а справа над полем ввода видна
// круглая кнопка «Вниз» с числом новых сообщений.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import type { ChatItem } from "./chat";
import { t } from "./i18n";
import { scrollScreen } from "./zoom";

// Ближе к концу, px, — человек внизу
const NEAR_END = 200;
// Дальше стольких экранов — сначала сразу к концу, потом плавно
const FAR = 2;

const lastKey = (items: ChatItem[]) => {
  const last = items.at(-1);
  return last && (last.sms ?? last.msg).id;
};

// items — вся переписка, без поиска
export function useChatEnd(items: ChatItem[]) {
  // Чат держится конца: ref — для прокрутки и ответов, away — для экрана
  const following = useRef(true);
  const [away, setAway] = useState(false);
  // Последнее сообщение, которое человек видел внизу
  const [seen, setSeen] = useState<string>();
  const last = lastKey(items);
  if (!away && seen !== last) setSeen(last);

  const hold = useCallback((value: boolean) => {
    following.current = value;
    setAway(!value);
  }, []);

  // Отрывает от конца только листание вверх: выросшее снизу сообщение — нет
  useEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    let top = root.scrollTop;
    const onScroll = () => {
      const up = root.scrollTop < top;
      top = root.scrollTop;
      if (root.scrollHeight - top - root.clientHeight < NEAR_END) hold(true);
      else if (up) hold(false);
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [hold]);

  // Свое сообщение, запись голоса, нажатие «Вниз» — снова к концу
  const follow = useCallback(() => hold(true), [hold]);
  const at = away && seen ? items.findIndex((item) => (item.sms ?? item.msg).id === seen) : -1;
  return { following, away, fresh: at < 0 ? 0 : items.length - 1 - at, follow };
}

export function ChatDown({ fresh, onClick }: { fresh: number; onClick: () => void }) {
  return (
    <button type="button" className="as-down" aria-label={fresh ? t("assistant.downNew", { fresh }) : t("assistant.down")} onClick={onClick}>
      {fresh > 0 && <b aria-hidden="true">{fresh > 99 ? "99+" : fresh}</b>}
      <ArrowDown aria-hidden="true" />
    </button>
  );
}

// К последнему сообщению. Издалека — сразу почти к концу: плавно листать
// годы переписки незачем
export function scrollToEnd(smooth: boolean) {
  const root = document.getElementById("root");
  if (!root) return;
  const end = root.scrollHeight - root.clientHeight;
  if (smooth && end - root.scrollTop > root.clientHeight * FAR) root.scrollTop = end - root.clientHeight;
  scrollScreen("end", smooth);
}
