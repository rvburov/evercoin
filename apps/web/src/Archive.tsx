// Архив: закрытые счета, расходы и доходы (docs/MONEY.md, «Архив»). Счет
// уходит сюда пустым; если потом удалить его старую операцию, остаток снова
// не ноль и входит в баланс — такие счета сверху
import { useMemo, useState, type ReactNode } from "react";
import { ArrowLeftRight, ChevronRight, ScrollText, Search, Undo2 } from "lucide-react";
import {
  accountTypeOf,
  balanceOf,
  currencyOf,
  inMain,
  today,
  type Entry,
  type FinanceItem,
  type FinanceState,
  type ItemKind,
} from "./data";
import { ItemCircle, rub } from "./OperationSheets";
import { locale, t } from "./i18n";
import { BottomSheet, ScreenHeader } from "./ui";
import "./archive.css";

export const ARCHIVE_KINDS: ItemKind[] = ["account", "expense", "income"];
export const archivedOf = (state: FinanceState, kind?: ItemKind) =>
  state.items.filter((item) => item.archived && (!kind || item.kind === kind));

interface Used {
  count: number;
  first: string;
  last: string;
}
export interface ArchiveRow {
  item: FinanceItem;
  used?: Used;
  // Остаток счета; у статей — 0
  rest: number;
}

// Строки архива: последняя операция позже — выше
export function archiveRows(state: FinanceState, kind: ItemKind): ArchiveRow[] {
  const list = archivedOf(state, kind);
  const used = new Map<string, Used>(list.map((item) => [item.id, { count: 0, first: "", last: "" }]));
  for (const entry of state.entries) {
    if (entry.date > today) continue;
    for (const id of [entry.sourceId, entry.targetId]) {
      const row = used.get(id);
      if (!row) continue;
      row.count += 1;
      if (!row.first || entry.date < row.first) row.first = entry.date;
      if (entry.date > row.last) row.last = entry.date;
    }
  }
  return list
    .map((item): ArchiveRow => {
      const row = used.get(item.id)!;
      return { item, rest: kind === "account" ? balanceOf(state, item, today) : 0, ...(row.count ? { used: row } : {}) };
    })
    .sort((a, b) => (b.used?.last ?? "").localeCompare(a.used?.last ?? "") || a.item.name.localeCompare(b.item.name, locale()));
}

// Сколько из остатков архива входит в общий баланс, в основной валюте
export function archiveInBalance(state: FinanceState, rows: ArchiveRow[]): number {
  return rows
    .filter((row) => row.item.included)
    .reduce((sum, row) => sum + (inMain(state, row.rest, currencyOf(row.item), today) ?? 0), 0);
}

// Операцию убрали, а ее счет в архиве: остаток там изменился. null — счет в деле
export function archivedAfter(state: FinanceState, entry: Entry): { name: string; sum: string } | null {
  const item = state.items.find((row) => row.kind === "account" && row.archived && (row.id === entry.sourceId || row.id === entry.targetId));
  if (!item) return null;
  const without = { ...state, entries: state.entries.filter((row) => row.id !== entry.id) };
  // Сумма не рвется на две строки
  return { name: item.name, sum: rub(balanceOf(without, item, today), currencyOf(item)).replace(/ /g, " ") };
}

const format = (date: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(locale(), { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`)).replace(" г.", "");
// «12 ноября», другого года — «12 ноября 2025»
const dayOf = (date: string) =>
  format(date, { day: "numeric", month: "long", ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
// «3 – 12 ноября 2026», «март 2022 – март 2026», один день — он сам
export function usedSpan({ first, last }: Pick<Used, "first" | "last">): string {
  const full = (date: string) => format(date, { day: "numeric", month: "long", year: "numeric" });
  if (first === last) return full(first);
  if (first.slice(0, 7) === last.slice(0, 7)) return `${Number(first.slice(8))} – ${full(last)}`;
  const month = (date: string) => format(date, { month: "long", year: "numeric" });
  return `${month(first)} – ${month(last)}`;
}

export default function ArchivePage({
  state,
  kind,
  onKind,
  onBack,
  onFeed,
  onRestore,
  onEmpty,
}: {
  state: FinanceState;
  kind: ItemKind;
  onKind: (kind: ItemKind) => void;
  onBack: () => void;
  // «Показать операции»: лента этого счета или статьи за все время
  onFeed: (item: FinanceItem, from: string, to: string) => void;
  onRestore: (item: FinanceItem) => void;
  // «Обнулить остаток»: окно, куда перенести
  onEmpty: (item: FinanceItem) => void;
}) {
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const all = useMemo(() => archiveRows(state, kind), [state.items, state.entries, kind]);
  const search = query.trim().toLowerCase();
  const rows = search ? all.filter((row) => row.item.name.toLowerCase().includes(search)) : all;
  const left = rows.filter((row) => row.rest !== 0);
  const empty = rows.filter((row) => row.rest === 0);
  const inBalance = archiveInBalance(state, left);
  const open = all.find((row) => row.item.id === openId);
  const line = (row: ArchiveRow) => (
    <button type="button" key={row.item.id} className={`st-row ar-row ${row.rest ? "" : "is-empty"}`} onClick={() => setOpenId(row.item.id)}>
      <ItemCircle item={row.item} />
      <span className="st-text">
        <span className="st-label">{row.item.name}</span>
        <small>
          {row.used
            ? `${t("tags.count", { count: row.used.count })} · ${t("archive.last", { date: dayOf(row.used.last) })}`
            : t("archive.noOps")}
        </small>
      </span>
      {row.item.kind === "account" ? (
        <span className={`ar-sum ${row.rest < 0 ? "is-minus" : row.rest ? "is-on" : ""}`}>{rub(row.rest, currencyOf(row.item))}</span>
      ) : (
        <ChevronRight className="st-chev" aria-hidden="true" />
      )}
    </button>
  );
  return (
    <section className="settings-screen st">
      <ScreenHeader title={t("archive.title")} onBack={onBack} />
      <div className="st-scroll">
        <div className="op-seg mm-sort" role="radiogroup" aria-label={t("archive.what")}>
          {ARCHIVE_KINDS.map((one) => (
            <button
              type="button"
              key={one}
              role="radio"
              aria-checked={kind === one}
              className={kind === one ? "is-on" : ""}
              onClick={() => {
                setQuery("");
                onKind(one);
              }}
            >
              {t(`archive.tab.${one}`, { count: archivedOf(state, one).length })}
            </button>
          ))}
        </div>
        {all.length > 5 && (
          <label className="op-search tg-search">
            <Search aria-hidden="true" />
            <input
              type="search"
              aria-label={t("archive.find")}
              placeholder={t("archive.find")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
        {left.length > 0 && (
          <>
            <h2 className="st-cap">{t("archive.notZero")}</h2>
            <div className="st-group">{left.map(line)}</div>
            <p className="st-hint">
              {left.some((row) => row.item.included)
                ? t("archive.inBalance", { sum: `${inBalance > 0 ? "+" : ""}${rub(inBalance, state.preferences.currency)}` })
                : t("archive.outside")}
            </p>
          </>
        )}
        {empty.length > 0 && (
          <>
            {left.length > 0 && <h2 className="st-cap">{t("archive.empty")}</h2>}
            <div className="st-group">{empty.map(line)}</div>
          </>
        )}
        {!rows.length && <p className="st-hint">{search ? t("sheets.nothingFound") : t(`archive.none.${kind}`)}</p>}
      </div>
      {open && (
        <BottomSheet title={t(`archive.sheet.${kind}`)} className="op-sheet" onClose={() => setOpenId(null)}>
          <div className="ar-head">
            <ItemCircle item={open.item} />
            <span>
              <strong>{open.item.name}</strong>
              {kind === "account" && <small>{t(`assistant.card.types.${accountTypeOf(open.item)}`)}</small>}
            </span>
          </div>
          <dl className="ar-facts">
            {kind === "account" && (
              <div>
                <dt>{t("archive.rest")}</dt>
                <dd>{rub(open.rest, currencyOf(open.item))}</dd>
              </div>
            )}
            <div>
              <dt>{t("archive.ops")}</dt>
              <dd>{new Intl.NumberFormat(locale()).format(open.used?.count ?? 0)}</dd>
            </div>
            {open.used && (
              <div>
                <dt>{t("archive.span")}</dt>
                <dd>{usedSpan(open.used)}</dd>
              </div>
            )}
          </dl>
          {open.rest !== 0 && <p className="op-sheet-text">{t("archive.why")}</p>}
          <div className="st-group ar-acts">
            {open.rest !== 0 && (
              <Act
                icon={<ArrowLeftRight aria-hidden="true" />}
                label={t("archive.zero")}
                sub={t(open.rest > 0 ? "archive.zeroHint" : "archive.zeroHintDebt")}
                onClick={() => {
                  setOpenId(null);
                  onEmpty(open.item);
                }}
              />
            )}
            {open.used && (
              <Act
                icon={<ScrollText aria-hidden="true" />}
                label={t("archive.show")}
                sub={t(`archive.showHint.${kind}`)}
                onClick={() => onFeed(open.item, open.used!.first, open.used!.last)}
              />
            )}
            <Act
              icon={<Undo2 aria-hidden="true" />}
              label={t("archive.restore")}
              sub={t(`archive.restoreHint.${kind}`)}
              onClick={() => {
                setOpenId(null);
                onRestore(open.item);
              }}
            />
          </div>
        </BottomSheet>
      )}
    </section>
  );
}

function Act({ icon, label, sub, onClick }: { icon: ReactNode; label: string; sub: string; onClick: () => void }) {
  return (
    <button type="button" className="st-row" onClick={onClick}>
      <span className="st-icon">{icon}</span>
      <span className="st-text">
        <span className="st-label">{label}</span>
        <small>{sub}</small>
      </span>
      <ChevronRight className="st-chev" aria-hidden="true" />
    </button>
  );
}
