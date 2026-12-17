import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Archive, ChevronRight, Pencil, Plus, X } from "lucide-react";
import {
  balanceOf,
  compactMoney,
  currencyOf,
  entriesBetween,
  altMoney,
  altRound,
  amountIn,
  money,
  totalBalance,
  totals,
  type FinanceItem,
  type FinanceState,
  type ItemKind,
  type OperationDraft,
  type ReportKind,
} from "./data";
import "./account.css";
import { FolderTab, Icon } from "./ui";
import { hasLimit, hasScreen, usedShare } from "./accounts";
import { archivedOf } from "./Archive";
import { PeriodPlate, PeriodSheet, type SheetKind } from "./PeriodPlate";
import { prorate, spanRange, type Span } from "./period";
import { ghostTransform, useFinanceDrag } from "./useFinanceDrag";
import { useFoldMotion } from "./useFoldMotion";
import { useReorder } from "./useReorder";
import { t } from "./i18n";

interface HomeProps {
  state: FinanceState;
  // Период общий с лентой: плашка сверху и суммы плиток.
  span: Span;
  onSpan: (span: Span) => void;
  editing: boolean;
  onFeed: (filter?: string) => void;
  // Кредит, карта с лимитом, вклад, вложения и долги — свой экран
  onAccount: (id: string) => void;
  onStats: (report: ReportKind) => void;
  onEditor: (item: FinanceItem) => void;
  onAdd: (kind: ItemKind) => void;
  onRemove: (item: FinanceItem) => void;
  onDone: () => void;
  // Долгое нажатие на плитку — режим изменения главного экрана
  onEditMode: () => void;
  // В режиме изменения плитки поля переставили: новый порядок
  onOrder: (kind: ItemKind, ids: string[]) => void;
  onDraft: (draft: Partial<OperationDraft>) => void;
  notify: (message: string) => void;
  // Открытая папка: она во всю высоту, остальные — строкой; null — все
  // папки в один ряд
  fold: ItemKind | null;
  onFold: (fold: ItemKind | null) => void;
  onArchive: (kind: ItemKind) => void;
}
export default function Home({
  state,
  span,
  onSpan,
  editing,
  onFeed,
  onAccount,
  onStats,
  onEditor,
  onAdd,
  onRemove,
  onDone,
  onEditMode,
  onOrder,
  onDraft,
  notify,
  fold,
  onFold,
  onArchive,
}: HomeProps) {
  const [incomePage, setIncomePage] = useState(0);
  const [accountPage, setAccountPage] = useState(0);
  const [sheet, setSheet] = useState<SheetKind>("none");
  const incomeRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { drag, ghost, holding, beginHold, allowClick } = useFinanceDrag(onDraft, notify, onEditMode, (kind) => openFold(kind, true));
  const reorder = useReorder(onOrder);
  const lifted = reorder.lifted;
  // Папку открыли или вернули все в ряд — поля с начала: открытая сверху,
  // страницы с первой. При смене периода папка и прокрутка остаются.
  // До отрисовки и до начала переезда папок (useFoldMotion ниже)
  useLayoutEffect(() => {
    for (const ref of [incomeRef, accountRef]) ref.current?.scrollTo({ left: 0, top: 0 });
    setIncomePage(0);
    setAccountPage(0);
  }, [fold]);
  // Папки плавно переезжают со старых мест на новые
  const captureFolds = useFoldMotion(rootRef, fold);
  function openFold(next: ItemKind | null, dragging = false) {
    captureFolds(dragging);
    onFold(next);
  }
  // Поднятая плитка: палец не листает страницы и не прокручивает расходы.
  // Слушатель стоит заранее и не пассивный — иначе браузер начнет прокрутку сам
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const block = (event: TouchEvent) => {
      if (holding.current || reorder.holding.current) event.preventDefault();
    };
    root.addEventListener("touchmove", block, { passive: false });
    return () => root.removeEventListener("touchmove", block);
  }, [holding, reorder.holding]);
  // Доходы и расходы — за период, счета — остаток на его конец,
  // месячный план пересчитан на длину периода.
  const range = spanRange(span);
  const [from, to] = range;
  // Плитки доходов и расходов и их планы — в основной валюте
  const main = state.preferences.currency;
  // Суммы считаются при смене данных или периода, а не на каждый кадр
  // перетаскивания: операций бывают тысячи
  const { summary, sums } = useMemo(() => {
    const periodEntries = entriesBetween(state.entries, [from, to]);
    // Доход — по источнику, расход — по назначению, как itemTotal; другие
    // валюты — по курсу дня операции, без курса не входят
    const sums = new Map<string, number>();
    const add = (id: string, value: number) => sums.set(id, (sums.get(id) ?? 0) + value);
    const byId = new Map(state.items.map((item) => [item.id, item]));
    for (const entry of periodEntries) {
      const value = amountIn(state, byId, entry, main);
      if (value === undefined) continue;
      add(entry.targetId, value);
      add("from:" + entry.sourceId, value);
    }
    return { summary: totals(state, periodEntries, main), sums };
    // state.items, state.entries и курсы — все, от чего зависит расчет
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.items, state.entries, state.rates, from, to, main]);
  // Пока плитку переставляют, поле идет в порядке перестановки
  const field = (kind: ItemKind) => {
    const list = state.items.filter((item) => item.kind === kind && !item.archived);
    const order = reorder.order;
    if (order?.kind !== kind) return list;
    const byId = new Map(list.map((item) => [item.id, item]));
    return order.ids.flatMap((id) => byId.get(id) ?? []);
  };
  const incomes = field("income");
  const accounts = field("account");
  // Счет в другой валюте — серой строкой сумма в основной; поле счетов
  // выше на эту строку
  // Под кредитной картой там же серым — ее лимит
  const hasAlt = accounts.some((item) => currencyOf(item) !== main || hasLimit(item));
  const expenses = field("expense");
  const fields = { income: incomes, account: accounts, expense: expenses };
  // Строка свернутой папки: сколько статей и сумма — у доходов и расходов
  // с планом за период, у счетов — баланс
  const planOf = (list: FinanceItem[]) =>
    list.reduce((sum, item) => sum + prorate(item.budget, range), 0);
  const foldLine = (kind: ItemKind) => {
    const list = fields[kind];
    return (
      <FoldLine
        kind={kind}
        count={list.length}
        value={kind === "income" ? summary.income : kind === "expense" ? summary.expense : totalBalance(state, to)}
        plan={kind === "account" ? 0 : planOf(list)}
        currency={main}
        over={state.preferences.colorOverspend}
        onOpen={() => openFold(kind)}
      />
    );
  };
  const bandClass = (kind: ItemKind) => (fold === null ? "" : fold === kind ? "is-open" : "is-folded");
  // Вкладка открытой папки — снова все папки в ряд, другой — открыть ее
  const tab = (kind: ItemKind) => (
    <FolderTab
      title={t(BAND_TITLE[kind])}
      expanded={fold === kind}
      onClick={() => openFold(fold === kind ? null : kind)}
    />
  );
  const incomePages = Math.max(1, Math.ceil((incomes.length + 1) / 4));
  const accountPages = Math.max(1, Math.ceil((accounts.length + 1) / 4));
  function selectPage(kind: "account" | "income", index: number) {
    const ref = kind === "income" ? incomeRef : accountRef;
    ref.current?.scrollTo({
      left: index * ref.current.clientWidth,
      behavior: "smooth",
    });
    if (kind === "income") setIncomePage(index);
    else setAccountPage(index);
  }
  function tile(item: FinanceItem, index: number) {
    const amount =
      item.kind === "account"
        ? balanceOf(state, item, to)
        : (sums.get(item.kind === "income" ? "from:" + item.id : item.id) ?? 0);
    const budget = prorate(item.budget, range);
    const isOver =
      state.preferences.colorOverspend &&
      item.kind === "expense" &&
      budget > 0 &&
      amount > budget;
    const fill = budget ? Math.min(100, (amount / budget) * 100) : 100;
    // Волна — доля плана: у расхода в пределах бюджета, у дохода до плана.
    // Доход без поступлений серый, как пустой расход
    const wave = item.kind !== "account" && amount > 0 && !isOver && fill < 97;
    // Круг кредитки залит на занятую долю лимита
    const used = item.kind === "account" && hasLimit(item) ? usedShare(item.terms!.limit!, amount) : undefined;
    const circleClass =
      item.kind === "account"
        ? used === undefined ? "account" : "limit-fill"
        : item.kind === "income"
          ? amount === 0
            ? "idle"
            : wave
              ? "income-fill"
              : "income"
          : amount === 0
            ? "expense idle"
            : isOver
              ? "expense over"
              : "expense under";
    return (
      <div
        className="finance-tile"
        key={item.id}
        data-id={item.id}
        data-kind={item.kind}
        // Дрожание в режиме изменения: у соседних плиток разная фаза
        style={{ "--jiggle": `${-((index * 0.13) % 0.3).toFixed(2)}s` } as CSSProperties}
        // Долгое нажатие на iPhone не открывает системное меню
        onContextMenu={(event) => event.preventDefault()}
      >
        <button
          className={`tile-button ${item.kind !== "expense" ? "draggable" : ""} ${lifted?.id === item.id ? "is-lifted" : ""}`}
          aria-label={item.name}
          data-drop={
            item.kind === "account"
              ? "account"
              : item.kind === "expense"
                ? "expense"
                : undefined
          }
          data-id={item.id}
          data-kind={item.kind}
          onPointerDown={(event) => {
            if (editing)
              return reorder.begin(event, item, fields[item.kind].map((other) => other.id));
            beginHold(
              event,
              item.kind !== "expense"
                ? { kind: item.kind, id: item.id, name: item.name, icon: item.icon }
                : undefined,
              // Открытая папка листается вверх-вниз, страницы — вбок
              fold === item.kind ? "y" : "x",
            );
          }}
          onClick={() => {
            if (!allowClick() || !reorder.allowClick()) return;
            if (editing) onEditor(item);
            else if (hasScreen(item)) onAccount(item.id);
            else onFeed(item.id);
          }}
        >
          <span className="tile-name">{item.name}</span>
          <span className={`circle-icon ${circleClass} ${item.kind === "expense" && amount > 0 && !isOver && fill >= 97 ? "is-full" : ""}`}>
            {wave && <WaveFill level={fill} />}
            {used !== undefined && used > 0 && <WaveFill level={used * 100} />}
            <Icon name={item.icon} size={30} />
          </span>
          <span
            className={`tile-value ${item.kind === "expense" ? (isOver ? "over-value" : "under-value") : item.kind + "-value"}`}
          >
            {/* Счет в другой валюте: до 100 единиц с центами («56,94 $»), дальше до целых */}
            {item.kind === "account" && currencyOf(item) !== main
              ? money(altRound(amount), currencyOf(item))
              : compactMoney(amount, item.kind === "account" ? currencyOf(item) : main)}
          </span>
          {item.kind === "account" && hasAlt && (
            <span className="tile-budget">
              {used !== undefined ? compactMoney(item.terms!.limit!, currencyOf(item)) : (altMoney(state, amount, currencyOf(item), to) ?? " ")}
            </span>
          )}
          {item.kind !== "account" && (
            <span className="tile-budget">
              {budget > 0 ? money(budget, main) : " "}
            </span>
          )}
        </button>
        {editing && (
          <>
            <button
              className="tile-delete"
              aria-label={t("home.deleteItem", { name: item.name })}
              onClick={() => onRemove(item)}
            >
              <X size={15} />
            </button>
            <button
              className="tile-edit"
              aria-label={t("home.editItem", { name: item.name })}
              onClick={() => onEditor(item)}
            >
              <Pencil size={12} />
            </button>
          </>
        )}
      </div>
    );
  }
  function addTile(kind: ItemKind) {
    return (
      <div className="finance-tile add-tile">
        <button
          className="tile-button"
          data-kind={kind}
          aria-label={t(`home.add.${kind}`)}
          onClick={() => onAdd(kind)}
        >
          <span className="tile-name">{t(BAND_TITLE[kind])}</span>
          <span className="circle-icon add-circle">
            <Plus size={27} />
          </span>
        </button>
      </div>
    );
  }
  // Закрытые счета и статьи: строка под плитками открытой папки
  const archiveLine = (kind: ItemKind) => {
    const count = fold === kind && !editing ? archivedOf(state, kind).length : 0;
    return count > 0 ? (
      <button type="button" className="ar-home" onClick={() => onArchive(kind)}>
        <Archive aria-hidden="true" />
        <span>{t("archive.inArchive")}</span>
        <b>{t(`home.fold.${kind}`, { count })}</b>
        <ChevronRight aria-hidden="true" />
      </button>
    ) : null;
  };
  return (
    <div
      ref={rootRef}
      className={`home-screen ${fold ? "has-fold" : ""} ${editing ? "home-editing" : ""} ${drag ? `dragging-mode drag-${drag.kind}` : ""} ${lifted ? `reorder-mode reorder-${lifted.kind}` : ""}`}
    >
      {!editing && (
        <PeriodPlate
          span={span}
          onSpan={onSpan}
          balance={totalBalance(state, to)}
          income={summary.income}
          expense={summary.expense}
          currency={main}
          onStep={() => setSheet("step")}
          onSum={(kind) => onStats(kind === "income" ? "income" : "expense")}
        />
      )}
      <section className={`band income-band ${bandClass("income")}`} aria-label={t("home.incomes")}>
        {tab("income")}
        {fold && fold !== "income" && foldLine("income")}
        <div
          className="income-pages"
          ref={incomeRef}
          data-autoscroll={fold === "income" ? "income" : undefined}
          onScroll={(event) =>
            setIncomePage(
              Math.round(
                event.currentTarget.scrollLeft /
                  event.currentTarget.clientWidth,
              ),
            )
          }
        >
          {Array.from({ length: incomePages }, (_, page) => (
            <div className="income-page item-grid" key={page}>
              {incomes.slice(page * 4, page * 4 + 4).map(tile)}
              {page === incomePages - 1 && addTile("income")}
            </div>
          ))}
          {archiveLine("income")}
        </div>
        {(editing || incomes.length > 4) && (
          <div className="income-page-control">
            {Array.from({ length: incomePages }, (_, page) => (
              <button
                key={page}
                aria-label={t("home.incomePage", { page: page + 1 })}
                aria-current={incomePage === page}
                onClick={() => selectPage("income", page)}
              >
                <i />
              </button>
            ))}
          </div>
        )}
      </section>
      <section
        className={`band account-band ${hasAlt ? "has-alt" : ""} ${bandClass("account")}`}
        aria-label={t("home.accounts")}
      >
        {tab("account")}
        {fold && fold !== "account" && foldLine("account")}
        <div
          className="account-pages"
          ref={accountRef}
          data-autoscroll={fold === "account" ? "account" : undefined}
          onScroll={(event) =>
            setAccountPage(
              Math.round(
                event.currentTarget.scrollLeft /
                  event.currentTarget.clientWidth,
              ),
            )
          }
        >
          {Array.from({ length: accountPages }, (_, page) => (
            <div className="account-page item-grid" key={page}>
              {accounts.slice(page * 4, page * 4 + 4).map(tile)}
              {page === accountPages - 1 && addTile("account")}
            </div>
          ))}
          {archiveLine("account")}
        </div>
        <div className="account-page-control" aria-label={t("home.accountPages")}>
          {Array.from({ length: accountPages }, (_, page) => (
            <button
              key={page}
              aria-label={t("home.accountPage", { page: page + 1 })}
              aria-current={accountPage === page}
              onClick={() => selectPage("account", page)}
            >
              <i />
            </button>
          ))}
        </div>
      </section>
      <section className={`band expense-band ${bandClass("expense")}`} aria-label={t("home.expenses")}>
        {tab("expense")}
        {fold && fold !== "expense" && foldLine("expense")}
        <div className="expense-scroll" data-autoscroll="expense">
          <div className="expense-grid item-grid">
            {expenses.map(tile)}
            {addTile("expense")}
          </div>
          {archiveLine("expense")}
        </div>
      </section>
      {editing && (
        <footer className="home-footer">
          <button type="button" className="home-edit-done" onClick={onDone}>
            {t("common.done")}
          </button>
        </footer>
      )}
      {sheet !== "none" && (
        <PeriodSheet
          kind={sheet}
          span={span}
          onSpan={onSpan}
          onKind={setSheet}
        />
      )}
      {drag && (
        <>
          <div className="drag-instruction">
            {drag.kind === "income" ? t("home.dropOnAccount") : t("home.dropOnExpense")}
          </div>
          <div
            className="drag-ghost"
            ref={ghost}
            style={{ transform: ghostTransform(drag.x, drag.y) }}
            aria-hidden="true"
          >
            <span className={`circle-icon ${drag.kind}`}>
              <Icon name={drag.icon} size={30} />
            </span>
          </div>
        </>
      )}
      {lifted && (
        // Внутри — копия круга плитки, ее вставляет useReorder
        <div
          className="drag-ghost"
          ref={reorder.ghost}
          style={{ transform: ghostTransform(lifted.x, lifted.y) }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

const BAND_TITLE = {
  income: "home.incomes",
  account: "home.accounts",
  expense: "home.expenses",
} as const;

// Строка свернутой папки: число статей, у доходов и расходов полоса
// плана и «сумма из плана», у счетов баланс. Нажатие открывает папку;
// при переносе над ней держат палец — подсказка вместо числа
export function FoldLine({
  kind,
  count,
  value,
  plan,
  currency,
  over,
  onOpen,
}: {
  kind: ItemKind;
  count: number;
  value: number;
  plan: number;
  currency: string;
  // Красить перерасход, как плитки
  over?: boolean;
  onOpen?: () => void;
}) {
  const rub = (kopeks: number) => money(Math.round(kopeks / 100) * 100, currency);
  const share = plan > 0 ? Math.min(100, (value / plan) * 100) : 0;
  return (
    <button type="button" className={`fold-line fold-${kind}`} data-fold={kind} onClick={onOpen}>
      <span className="fold-count">{t(`home.fold.${kind}`, { count })}</span>
      <span className="fold-hint">{t(`home.fold.hold.${kind}`)}</span>
      {plan > 0 && (
        <span className={`fold-bar ${over && kind === "expense" && value > plan ? "is-over" : ""}`} aria-hidden="true">
          <i style={{ width: `${share}%` }} />
        </span>
      )}
      <span className="fold-sum">
        {kind === "account" ? (
          <>
            {t("home.fold.balance")} <b>{rub(value)}</b>
          </>
        ) : plan > 0 ? (
          <>
            <b>{rub(value)}</b> {t("home.fold.of")} {rub(plan)}
          </>
        ) : (
          <b>{rub(value)}</b>
        )}
      </span>
    </button>
  );
}

// Заполнение круга — доля использованного плана — с низкой мягкой волной
// по кромке, как жидкость: одна волна на ширину круга, высота около 1 px.
// Волна медленно бежит; при «уменьшить движение» стоит
export function WaveFill({ level }: { level: number }) {
  const top = 100 - level;
  let path = `M0 ${top}`;
  for (let x = 0; x < 200; x += 50) path += ` q25 ${x % 100 ? 6 : -6} 50 0`;
  path += " V100 H0 Z";
  return (
    <svg className="wave-fill" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}
