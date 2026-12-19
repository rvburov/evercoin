// Строки переписки: рисуются только сообщения у экрана, вместо остальных —
// пустое место их высоты. Переписка растет годами, а телефон рисует
// несколько десятков карточек. Догруженное раньше показываем порциями:
// каждое сообщение хоть раз нарисовано, поэтому высоты точные и список
// не прыгает. Safari не держит строку на месте сам — это делает экран:
// сообщение под шапкой до и после перерисовки стоит в одной точке.
import { Component, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bubble, BubbleBoundary, type BubbleActions } from "./ChatBubble";
import type { ChatItem } from "./chat";
import { isValidDate, today, type FinanceState } from "./data";
import { t } from "./i18n";
import { dayMonth } from "./OperationSheets";
import { shiftDays } from "./period";
import { upper } from "./virtual";
import { scrollScreen } from "./zoom";

// Сколько сообщений добавляется за раз сверху
const STEP = 40;
// Нарисованный запас сверху и снизу, в экранах; новый набор — когда меньше KEEP
const SPARE = 3;
const KEEP = 1;
// До верха меньше стольких экранов — показываем раньше
const NEAR = 1.5;
// Промежуток между строками — gap у .as-chat
const GAP = 8;

const dayName = (date: string) =>
  date === today ? t("composer.today") : date === shiftDays(today, -1) ? t("composer.yesterday") : dayMonth(date);
const keyOf = (item: ChatItem) => (item.sms ?? item.msg).id;

type Line = { key: string; item?: ChatItem; day?: string };

// Если сбой затронул сам список или просмотр фото, сохраняем меню,
// поиск и поле с черновиком. Повторно открываем только переписку.
export class ChatBoundary extends Component<{ children: ReactNode; onRetry: () => void }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const retry = () => {
      this.props.onRetry();
      this.setState({ failed: false }, () => scrollScreen("end"));
    };
    return (
      <div className="as-chat">
        <div className="as-bot" role="alert">
          <p className="as-bot-text">{t("assistant.chatUnavailable")}</p>
          <div className="as-actions">
            <button type="button" className="as-act is-main" onClick={retry}>{t("assistant.reopen")}</button>
          </div>
        </div>
      </div>
    );
  }
}

interface Props {
  items: ChatItem[];
  state: FinanceState;
  busy: boolean;
  actions: BubbleActions;
  // На сервере есть сообщения раньше
  canEarlier: boolean;
  loading: boolean;
  onEarlier: () => void;
  // Вместо пустого списка: «Ищу…», «Ничего не нашлось»
  empty?: string;
  // После сообщений: карточка «нет ключа», «Записываю…»
  children?: ReactNode;
}

export default function ChatLines({ items, state, busy, actions, canEarlier, loading, onEarlier, empty, children }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  // Первое показанное сообщение. Сообщение пропало или сменило вид —
  // показываем столько же, считая с конца
  const [first, setFirst] = useState("");
  const shown = useRef(STEP);
  const at = first ? items.findIndex((item) => keyOf(item) === first) : -1;
  const from = at >= 0 ? at : Math.max(0, items.length - shown.current);

  const lines = useMemo(() => {
    const lines: Line[] = [];
    let day = "";
    for (const item of items.slice(from)) {
      const key = keyOf(item);
      const date = (item.sms ?? item.msg).date;
      // У старой копии на устройстве может не быть корректной даты.
      // Само сообщение оставляем, пропускаем только подпись дня.
      if (date !== day && typeof date === "string" && isValidDate(date)) {
        day = date;
        // После смены часового пояса дата может повториться. У каждой
        // группы свой ключ, иначе поиск границы возвращает чужую строку.
        lines.push({ key: `day-${day}-${key}`, day });
      }
      lines.push({ key: `msg-${key}`, item });
    }
    return lines;
  }, [items, from]);

  // Высоты нарисованных строк с отступами; без высоты — строка еще не рисовалась
  const heights = useRef(new Map<string, number>());
  const [range, setRange] = useState<{ from: string; to: string } | null>(null);
  const positions = useMemo(() => new Map(lines.map((line, index) => [line.key, index])), [lines]);
  const layout = useRef<{ lines: Line[]; tops: number[]; head: number; start: number; stop: number } | null>(null);
  const [live, setLive] = useState(true);

  // Что рисуем: строки у экрана и все, чью высоту еще не знаем
  const start = range ? positions.get(range.from) ?? -1 : -1;
  const stop = range ? positions.get(range.to) ?? lines.length : lines.length;
  const nodes: ReactNode[] = [];
  // Ключи строк по порядку узлов списка; null — не строка
  const order: (string | null)[] = [];
  if (from > 0 || canEarlier) {
    order.push(null);
    nodes.push(
      <button key="earlier" type="button" className="as-earlier" disabled={loading} onClick={() => earlier()}>
        {loading ? t("assistant.find.loading") : t("assistant.find.earlier")}
      </button>,
    );
  }
  let space = 0;
  let spaceKey = "";
  const closeSpace = () => {
    if (!spaceKey) return;
    order.push(null);
    nodes.push(<div key={`space-${spaceKey}`} aria-hidden="true" style={{ flex: "none", height: space - GAP }} />);
    space = 0;
    spaceKey = "";
  };
  lines.forEach((line, index) => {
    const height = heights.current.get(line.key);
    if (height !== undefined && (index < start || index > stop)) {
      spaceKey ||= line.key;
      space += height + GAP;
      return;
    }
    closeSpace();
    order.push(line.key);
    nodes.push(
      line.item ? (
        <BubbleBoundary key={line.key} msg={line.item.msg}>
          <Bubble msg={line.item.msg} sms={line.item.sms} state={state} busy={busy} actions={actions} />
        </BubbleBoundary>
      ) : (
        <p key={line.key} className="as-day">
          {dayName(line.day!)}
        </p>
      ),
    );
  });
  closeSpace();

  // Раньше: сначала то, что уже загружено, потом страница с сервера
  const wanted = useRef(false);
  const reveal = useCallback(() => {
    const next = items[Math.max(0, from - STEP)];
    if (next) setFirst(keyOf(next));
  }, [items, from]);
  const earlier = () => {
    if (from > 0) return reveal();
    if (!canEarlier || loading) return;
    wanted.current = true;
    onEarlier();
  };
  const earlierRef = useRef(earlier);
  earlierRef.current = earlier;

  const update = useCallback(() => {
    const list = listRef.current;
    const root = document.getElementById("root");
    if (!list || !root || !layout.current) return;
    const { lines, tops, head, start, stop } = layout.current;
    const screen = root.clientHeight;
    if (!screen || !lines.length) return;
    const offset = root.getBoundingClientRect().top - list.getBoundingClientRect().top - head;
    if (!Number.isFinite(offset)) return;
    const total = tops[lines.length]!;
    // Запаса хватает с обеих сторон — набор тот же
    if (
      start >= 0 && stop < lines.length && stop >= start &&
      tops[start]! <= Math.max(0, offset - screen * KEEP) &&
      tops[stop + 1]! >= Math.min(total, offset + screen * (1 + KEEP))
    )
      return;
    const rowAt = (y: number) => Math.max(0, Math.min(lines.length - 1, upper(tops, y) - 1));
    const from = lines[rowAt(offset - screen * SPARE)]!.key;
    const to = lines[rowAt(offset + screen * (1 + SPARE))]!.key;
    setRange((current) => current?.from === from && current.to === to ? current : { from, to });
  }, []);

  // Замер и события прокрутки могут прийти одновременно. Меняем набор
  // строк один раз за кадр, без цепочки перерисовок внутри замера.
  const frame = useRef(0);
  const scrolled = useRef(false);
  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      update();
      if (!scrolled.current) return;
      scrolled.current = false;
      const root = document.getElementById("root");
      if (!root) return;
      setLive(root.scrollHeight - root.scrollTop - root.clientHeight < 200);
      if (root.scrollTop < root.clientHeight * NEAR) earlierRef.current();
    });
  }, [update]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const root = document.getElementById("root");
    if (!list || !root) return;
    const previous = layout.current;
    const before = list.querySelector<HTMLElement>(":scope > .as-earlier");
    const head = parseFloat(getComputedStyle(list).paddingTop) + (before ? before.offsetHeight + GAP : 0);
    let resized = false;
    order.forEach((key, index) => {
      const node = list.children[index];
      if (!key || !node) return;
      let height = node.getBoundingClientRect().height;
      // Отступы есть только у даты
      if (key.startsWith("day-")) {
        const style = getComputedStyle(node);
        height += parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      }
      if (heights.current.get(key) !== height) {
        heights.current.set(key, height);
        resized = true;
      }
    });
    // Между замерами прокрутка находит границы двоичным поиском,
    // без обхода всей истории на каждом кадре.
    let tops = previous?.tops;
    if (!tops || previous?.lines !== lines || resized) {
      tops = [0];
      for (const line of lines) tops.push(tops[tops.length - 1]! + (heights.current.get(line.key) ?? 0) + GAP);
    }
    layout.current = { lines, tops, head, start, stop };
    // При резком переходе через много экранов старые и новые узлы
    // могут вообще не пересекаться. Ищем сообщение под шапкой по всей
    // таблице высот, включая строки, на месте которых пока пустой блок.
    if (previous && (previous.tops !== tops || previous.head !== head)) {
      const view = root.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const top = view + (document.querySelector(".as-top")?.getBoundingClientRect().height ?? 0);
      const at = Math.max(0, upper(previous.tops, top - previous.head) - 1);
      for (let i = at; i < previous.lines.length; i++) {
        const line = previous.lines[i]!;
        if (!line.item) continue;
        const now = positions.get(line.key);
        if (now === undefined) continue;
        const delta = head + tops[now]! - previous.head - previous.tops[i]!;
        if (Math.abs(delta) > 0.5) root.scrollTop += delta;
        break;
      }
    }
    shown.current = Math.max(STEP, items.length - from);
    if (!first && items.length) setFirst(keyOf(items[from]!));
    // Страница с сервера пришла — показываем ее первую порцию
    if (wanted.current && !loading) {
      wanted.current = false;
      if (from > 0) reveal();
    }
    schedule();
  });

  useLayoutEffect(() => {
    const root = document.getElementById("root");
    if (!root) return;
    const onScroll = () => {
      scrolled.current = true;
      schedule();
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      root.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [schedule]);

  return (
    <div ref={listRef} className="as-chat" aria-live={live ? "polite" : "off"}>
      {nodes}
      {empty && (
        <p className="as-none" role="status">
          {empty}
        </p>
      )}
      {children}
    </div>
  );
}
