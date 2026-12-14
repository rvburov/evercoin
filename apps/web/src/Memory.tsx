// Память помощника на экране. Список один: раздел «Для помощника» в карточке
// статьи, полный список в Настройках → «Помощник» и строка «Запомнил: …»
// в переписке показывают и меняют одни и те же записи. Записей могут быть
// тысячи: сначала статьи с числом магазинов, поиск по всему, в карточке —
// три частых.
import { useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Bookmark,
  ChevronRight,
  Clock3,
  CreditCard,
  LayoutList,
  MessageCircleQuestion,
  Plus,
  Search,
  Store,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { HINT_MAX, MEMORY_NAMES_MAX, MEMORY_NAME_MAX, cleanMemoryName, memoryKey, type MemoryKind } from "@evercoin/domain";
import { today, type FinanceItem, type FinanceState, type Memory } from "./data";
import {
  liveMemories,
  newMemory,
  sameMemory,
  searchMemories,
  sortMemories,
  staleMemories,
  usageOf,
  withMemory,
  withoutMemories,
  type MemorySort,
  type Usage,
} from "./memory";
import { SwipeRow } from "./Feed";
import { ItemCircle, ItemPickSheet, dayMonth } from "./OperationSheets";
import { BottomSheet, ScreenHeader } from "./ui";
import { t } from "./i18n";
import { scrollScreen } from "./zoom";
import "./operation.css";
import "./tags.css";
import "./memory.css";

type Change = (change: (list: Memory[] | undefined) => Memory[]) => void;
type Notify = (message: string, undo?: () => void) => void;
// Частых в карточке и статей на первой странице; строк списка за раз
const CHIPS = 3;
const TOP = 4;
const PAGE = 100;

const KIND_ICON: Record<MemoryKind, ReactNode> = {
  expense: <Store aria-hidden="true" />,
  income: <UserRound aria-hidden="true" />,
  account: <CreditCard aria-hidden="true" />,
};

// ---------- раздел «Для помощника» в карточке ----------

export function MemorySection({
  state,
  item,
  hint,
  onHint,
  onChange,
  onMore,
}: {
  // Записи — как в карточке сейчас, еще не сохраненные
  state: FinanceState;
  item: FinanceItem;
  hint: string;
  onHint: (value: string) => void;
  onChange: Change;
  onMore: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState("");
  // Добавленные сейчас — первыми: видно, что они появились
  const [fresh, setFresh] = useState<string[]>([]);
  const own = useMemo(
    () => sortMemories(liveMemories(state).filter((entry) => entry.itemId === item.id), usageOf(state), "often"),
    [state, item.id],
  );
  const shown = [...own.filter((entry) => fresh.includes(entry.id)), ...own.filter((entry) => !fresh.includes(entry.id))].slice(0, CHIPS);
  const open = own.find((entry) => entry.id === openId);
  const kind = item.kind;
  return (
    <>
      <h2 className="item-editor-group">{t("memory.section")}</h2>
      <div className="item-editor-card mm-card">
        <small className="mm-card-top">
          <span>{t(`memory.list.${kind}`)}</span>
          {own.length > 0 && <span>{own.length}</span>}
        </small>
        {!own.length && <p className="mm-empty">{t("memory.empty")}</p>}
        <div className="mm-chips">
          {shown.map((entry) => (
            <span key={entry.id}>
              <button type="button" aria-label={t("memory.openName", { name: entry.name })} onClick={() => setOpenId(entry.id)}>
                {entry.name}
              </button>
              <button
                type="button"
                className="mm-x"
                aria-label={t("memory.forgetName", { name: entry.name })}
                onClick={() => onChange((list) => withoutMemories(list, new Set([entry.id])))}
              >
                <X aria-hidden="true" />
              </button>
            </span>
          ))}
          {own.length > shown.length && (
            <button type="button" className="mm-more" onClick={onMore}>
              {t("memory.more", { count: own.length - shown.length })}
              <ChevronRight aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="mm-add"
            aria-label={`${t("memory.add")}: ${t(`memory.list.${kind}`).toLowerCase()}`}
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden="true" />
            {t("memory.add")}
          </button>
        </div>
      </div>
      <label className="item-editor-card mm-hint">
        <small>{t("memory.hint")}</small>
        {/* Высота — по тексту: копия текста в той же клетке растягивает поле */}
        <span className="mm-grow" data-text={hint}>
          <textarea
            rows={1}
            value={hint}
            maxLength={HINT_MAX}
            placeholder={t("memory.hintEmpty")}
            onChange={(event) => onHint(event.target.value.replace(/\s*\n\s*/g, " "))}
          />
        </span>
      </label>
      {/* Окна — вне формы карточки: их «Сохранить» не сохраняет карточку */}
      {adding && createPortal(
        <AddSheet
          state={state}
          item={item}
          onClose={() => setAdding(false)}
          onAdd={(entry) => {
            setAdding(false);
            setFresh((ids) => [entry.id, ...ids]);
            onChange((list) => withMemory(list, entry));
          }}
        />,
        document.body,
      )}
      {open && createPortal(
        <MemorySheet
          entry={open}
          state={state}
          onClose={() => setOpenId("")}
          onSave={(entry) => {
            setOpenId("");
            onChange((list) => withMemory(list, entry));
          }}
          onForget={() => {
            setOpenId("");
            onChange((list) => withoutMemories(list, new Set([open.id])));
          }}
        />,
        document.body,
      )}
    </>
  );
}

const nameOfItem = (state: FinanceState, entry: Memory) =>
  entry.ask ? t("memory.askNow") : t("memory.elsewhere", { item: state.items.find((item) => item.id === entry.itemId)?.name ?? "" });

// Одно поле: новое название. Есть в другой статье — предложим перенести
function AddSheet({
  state,
  item,
  onAdd,
  onClose,
}: {
  state: FinanceState;
  item: FinanceItem;
  onAdd: (entry: Memory) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState("");
  const name = cleanMemoryName(value);
  const valid = memoryKey(name, item.kind) !== "";
  const same = valid ? sameMemory(liveMemories(state), item.kind, name) : undefined;
  const here = same?.itemId === item.id;
  return (
    <BottomSheet title={t(`memory.addTitle.${item.kind}`)} className="op-sheet tg-sheet" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!valid || here) return;
          onAdd(same ? { ...same, itemId: item.id, ask: false } : newMemory(item.kind, name, item.id, true));
        }}
      >
        <label className="st-field">
          <span className="tg-cap">{t("memory.name")}</span>
          <input autoFocus value={value} maxLength={MEMORY_NAME_MAX} autoComplete="off" onChange={(event) => setValue(event.target.value)} />
        </label>
        <p className="mm-note" role="status">
          {same ? (here ? t("memory.already") : nameOfItem(state, same)) : value.trim() && !valid ? t("memory.badName") : t(`memory.addHint.${item.kind}`)}
        </p>
        <div className="op-sheet-actions">
          <button type="button" className="op-cancel" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="op-add" disabled={!valid || here}>
            {t(same && !here ? "memory.move" : "memory.add")}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

// ---------- окно «Магазин» ----------

export function MemorySheet({
  entry,
  state,
  onSave,
  onForget,
  onClose,
}: {
  entry: Memory;
  state: FinanceState;
  onSave: (entry: Memory) => void;
  onForget: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(entry.name);
  const [names, setNames] = useState(entry.names);
  const [itemId, setItemId] = useState(entry.itemId);
  const [ask, setAsk] = useState(entry.ask);
  const [bank, setBank] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const { kind } = entry;
  const item = state.items.find((row) => row.id === itemId && !row.archived);
  const valid = memoryKey(cleanMemoryName(name), kind) !== "";
  // Названия, которые сейчас у другой записи, перейдут к этой
  const list = liveMemories(state);
  const taken = [name, ...names].flatMap((raw) => {
    const other = memoryKey(raw, kind) ? sameMemory(list.filter((row) => row.id !== entry.id), kind, raw) : undefined;
    const from = other?.itemId && other.itemId !== itemId ? state.items.find((row) => row.id === other.itemId) : undefined;
    return from ? [{ name: raw.trim(), item: from.name }] : [];
  })[0];

  function addBank() {
    const raw = cleanMemoryName(bank ?? "");
    setBank(null);
    if (memoryKey(raw, kind)) setNames((current) => (current.includes(raw) ? current : [...current, raw]));
  }
  if (picking)
    return (
      <ItemPickSheet
        state={state}
        pick={kind}
        title={t(kind === "account" ? "memory.whereAccount" : "memory.where")}
        currentId={itemId ?? ""}
        month={today.slice(0, 7)}
        onClose={() => setPicking(false)}
        onPick={(next) => {
          setItemId(next.id);
          setAsk(false);
          setPicking(false);
        }}
      />
    );
  return (
    <BottomSheet title={t(`memory.title.${kind}`)} className="op-sheet tg-sheet mm-sheet" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!valid || (!ask && !item)) return;
          const raw = cleanMemoryName(bank ?? "");
          const all = memoryKey(raw, kind) ? [...names, raw] : names;
          // Новое имя для человека не отменяет прежнего: банк пишет по-старому
          const before = memoryKey(entry.name, kind);
          const kept = memoryKey(name, kind) === before || entry.names.length ? all : [...all, entry.name];
          onSave({ ...entry, name: cleanMemoryName(name), names: kept, itemId: ask ? null : itemId, ask });
        }}
      >
        <label className="st-field">
          <span className="tg-cap">{t("memory.name")}</span>
          <input value={name} maxLength={MEMORY_NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </label>
        <span className="tg-cap mm-cap">{t("memory.bankNames")}</span>
        <div className="mm-names">
          {names.map((raw) => (
            <span key={raw}>
              <i>{raw}</i>
              <button type="button" className="mm-x" aria-label={t("memory.forgetName", { name: raw })} onClick={() => setNames(names.filter((other) => other !== raw))}>
                <X aria-hidden="true" />
              </button>
            </span>
          ))}
          {bank === null ? (
            names.length < MEMORY_NAMES_MAX && (
              <button type="button" className="mm-add" onClick={() => setBank("")}>
                {t("memory.add")}
              </button>
            )
          ) : (
            <input
              autoFocus
              aria-label={t("memory.bankName")}
              placeholder={t("memory.bankName")}
              value={bank}
              maxLength={MEMORY_NAME_MAX}
              autoComplete="off"
              onChange={(event) => setBank(event.target.value)}
              onBlur={addBank}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addBank();
              }}
            />
          )}
        </div>
        {!ask && (
          <>
            <span className="tg-cap mm-cap">{t(kind === "account" ? "memory.whereAccount" : "memory.where")}</span>
            <button type="button" className="mm-pick" onClick={() => setPicking(true)}>
              {item && <ItemCircle item={item} />}
              <span>{item?.name ?? t("memory.pickWhere")}</span>
              <ChevronRight aria-hidden="true" />
            </button>
          </>
        )}
        {taken && <p className="mm-note">{t("memory.taken", taken)}</p>}
        {kind !== "account" && (
          <button type="button" className="mm-tog" role="switch" aria-checked={ask} onClick={() => setAsk(!ask)}>
            <span>
              {t("memory.askEach")}
              <small>{t("memory.askEachHint")}</small>
            </span>
            <span className={`settings-toggle ${ask ? "is-on" : ""}`} aria-hidden="true">
              <i />
            </span>
          </button>
        )}
        <button type="button" className="tg-delete" onClick={onForget}>
          <Trash2 aria-hidden="true" />
          <span>
            <b>{t(`memory.forget.${kind}`)}</b>
            <small>{t("memory.forgetHint")}</small>
          </span>
        </button>
        <div className="op-sheet-actions">
          <button type="button" className="op-cancel" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="op-add" disabled={!valid || (!ask && !item)}>
            {t("common.save")}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}

// ---------- полный список ----------

type View = { page: "root" | "items" | "accounts" | "ask" | "stale" } | { page: "item"; id: string };

export function MemoryPage({ state, onBack, onChange, notify }: { state: FinanceState; onBack: () => void; onChange: Change; notify: Notify }) {
  const [path, setPath] = useState<View[]>([{ page: "root" }]);
  const view = path[path.length - 1]!;
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState("");
  const list = liveMemories(state);
  const usage = useMemo(() => usageOf(state), [state]);
  const byItem = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of list) if (entry.itemId) map.set(entry.itemId, (map.get(entry.itemId) ?? 0) + 1);
    return map;
  }, [list]);
  const go = (next: View) => {
    setPath([...path, next]);
    scrollScreen(0);
  };
  const back = () => {
    setPath(path.slice(0, -1));
    scrollScreen(0);
  };
  if (view.page !== "root" && view.page !== "items")
    return <MemoryList key={view.page === "item" ? view.id : view.page} state={state} view={view} onBack={back} onChange={onChange} notify={notify} />;

  const withCount = (kind: FinanceItem["kind"]) =>
    state.items
      .filter((item) => item.kind === kind && byItem.has(item.id))
      .map((item) => ({ item, count: byItem.get(item.id)! }))
      .sort((a, b) => b.count - a.count);
  const itemRow = ({ item, count }: { item: FinanceItem; count: number }) => (
    <NavRow key={item.id} icon={<ItemCircle item={item} />} label={item.name} value={String(count)} onClick={() => go({ page: "item", id: item.id })} />
  );
  const expenses = withCount("expense");
  if (view.page === "items")
    return (
      <section className="settings-screen st mm">
        <ScreenHeader title={t("memory.allItems")} onBack={back} />
        <div className="st-scroll">
          <div className="st-group">{expenses.map(itemRow)}</div>
        </div>
      </section>
    );

  const accounts = sortMemories(list.filter((entry) => entry.kind === "account"), usage, "often");
  const incomes = withCount("income");
  const asked = sortMemories(list.filter((entry) => entry.ask), usage, "often");
  const stale = staleMemories(list, usage);
  const topItems = expenses.length > TOP + 1 ? expenses.slice(0, TOP) : expenses;
  const topCards = accounts.length > TOP + 1 ? accounts.slice(0, TOP) : accounts;
  const found = query.trim() ? sortMemories(searchMemories(list, query), usage, "often") : null;
  const open = list.find((entry) => entry.id === openId);
  const account = (entry: Memory) => state.items.find((item) => item.id === entry.itemId);
  return (
    <section className="settings-screen st mm">
      <ScreenHeader title={t("memory.all")} onBack={onBack} />
      <div className="st-scroll">
        {list.length === 0 ? (
          <p className="st-lead">{t("memory.blank")}</p>
        ) : (
          <>
            <Find label={t("memory.find")} value={query} onChange={setQuery} />
            {found ? (
              found.length ? (
                <>
                  <h2 className="st-cap">{t("memory.found", { count: found.length })}</h2>
                  <div className="st-group">
                    {found.slice(0, PAGE).map((entry) => {
                      const item = account(entry);
                      const times = usage.get(entry.id)?.count;
                      return (
                        <NavRow
                          key={entry.id}
                          icon={item ? <ItemCircle item={item} /> : <span className="st-icon"><MessageCircleQuestion aria-hidden="true" /></span>}
                          label={<Marked text={entry.name} query={query} />}
                          sub={[item?.name ?? t("memory.askEach"), ...(times ? [t("memory.times", { count: times })] : [])].join(" · ")}
                          onClick={() => setOpenId(entry.id)}
                        />
                      );
                    })}
                  </div>
                </>
              ) : (
                <p className="st-hint">{t("memory.nothing")}</p>
              )
            ) : (
              <>
                {topCards.length > 0 && (
                  <>
                    <h2 className="st-cap">{t("memory.accounts")}</h2>
                    <div className="st-group">
                      {topCards.map((entry) => (
                        <NavRow
                          key={entry.id}
                          icon={<span className="st-icon"><CreditCard aria-hidden="true" /></span>}
                          label={entry.name}
                          value={account(entry)?.name}
                          text
                          onClick={() => setOpenId(entry.id)}
                        />
                      ))}
                      {accounts.length > topCards.length && (
                        <NavRow
                          icon={<span className="st-icon"><LayoutList aria-hidden="true" /></span>}
                          label={t("memory.more", { count: accounts.length - topCards.length })}
                          onClick={() => go({ page: "accounts" })}
                        />
                      )}
                    </div>
                  </>
                )}
                {topItems.length > 0 && (
                  <>
                    <h2 className="st-cap">{t("memory.shops")}</h2>
                    <div className="st-group">
                      {topItems.map(itemRow)}
                      {expenses.length > topItems.length && (
                        <NavRow
                          icon={<span className="st-icon"><LayoutList aria-hidden="true" /></span>}
                          label={t("memory.allItems")}
                          value={String(expenses.length)}
                          onClick={() => go({ page: "items" })}
                        />
                      )}
                    </div>
                  </>
                )}
                {incomes.length > 0 && (
                  <>
                    <h2 className="st-cap">{t("memory.incomes")}</h2>
                    <div className="st-group">{incomes.map(itemRow)}</div>
                  </>
                )}
                {(asked.length > 0 || stale.length > 0) && (
                  <>
                    <h2 className="st-cap">{t("memory.other")}</h2>
                    <div className="st-group">
                      {asked.length > 0 && (
                        <NavRow
                          icon={<span className="st-icon"><MessageCircleQuestion aria-hidden="true" /></span>}
                          label={t("memory.askEach")}
                          sub={
                            asked.length > 2
                              ? t("memory.askEachMore", { names: asked.slice(0, 2).map((entry) => entry.name).join(", ") })
                              : asked.map((entry) => entry.name).join(", ")
                          }
                          value={String(asked.length)}
                          onClick={() => go({ page: "ask" })}
                        />
                      )}
                      {stale.length > 0 && (
                        <NavRow
                          icon={<span className="st-icon"><Clock3 aria-hidden="true" /></span>}
                          label={t("memory.stale")}
                          sub={t("memory.staleHint")}
                          value={String(stale.length)}
                          onClick={() => go({ page: "stale" })}
                        />
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
      {open && <EntryWindow entry={open} state={state} onChange={onChange} notify={notify} onClose={() => setOpenId("")} />}
    </section>
  );
}

// Записи одной статьи, все карты, «спрашивать каждый раз» или давно
// не встречавшиеся. Из карточки статьи открывается она же
export function MemoryList({
  state,
  view,
  onBack,
  onChange,
  notify,
}: {
  state: FinanceState;
  view: Exclude<View, { page: "root" | "items" }> | { page: "item"; id: string };
  onBack: () => void;
  onChange: Change;
  notify: Notify;
}) {
  const [sort, setSort] = useState<MemorySort>("often");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [swiped, setSwiped] = useState("");
  const [openId, setOpenId] = useState("");
  const list = liveMemories(state);
  const usage = useMemo(() => usageOf(state), [state]);
  const item = view.page === "item" ? state.items.find((row) => row.id === view.id) : undefined;
  const own = useMemo(
    () =>
      view.page === "stale"
        ? staleMemories(list, usage)
        : list.filter((entry) => (view.page === "item" ? entry.itemId === view.id : view.page === "ask" ? entry.ask : entry.kind === "account")),
    // view.id меняется вместе с key списка
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, usage, view.page],
  );
  const shown = useMemo(() => sortMemories(searchMemories(own, query), usage, sort), [own, query, usage, sort]);
  const open = list.find((entry) => entry.id === openId);
  const title =
    item?.name ?? t(view.page === "ask" ? "memory.askEach" : view.page === "stale" ? "memory.stale" : "memory.accounts");
  const hint = view.page === "ask" ? "ask" : view.page === "stale" ? "stale" : view.page === "accounts" ? "account" : (item?.kind ?? "expense");
  // «Найти или добавить»: такого названия нет нигде или оно у другой статьи
  const typed = cleanMemoryName(query);
  const same = item && memoryKey(typed, item.kind) ? sameMemory(list, item.kind, typed) : undefined;
  const canAdd = Boolean(item && memoryKey(typed, item.kind) && same?.itemId !== item.id);

  function forget(entries: Memory[]) {
    onChange((all) => withoutMemories(all, new Set(entries.map((entry) => entry.id))));
    const text = entries.length === 1 ? t("memory.forgot", { name: entries[0]!.name }) : t("memory.forgotMany", { count: entries.length });
    notify(text, () => onChange((all) => entries.reduce<Memory[]>((next, entry) => withMemory(next, entry), all ?? [])));
  }
  return (
    <section className="settings-screen st mm">
      <ScreenHeader title={title} onBack={onBack} />
      <div className="st-scroll">
        {(item || own.length > 0) && <Find label={t(item ? "memory.findIn" : "memory.find")} value={query} onChange={setQuery} />}
        {own.length > 1 && (
          <div className="op-seg mm-sort" role="radiogroup" aria-label={t("memory.sort.label")}>
            {(["often", "fresh", "name"] as const).map((by) => (
              <button type="button" key={by} role="radio" aria-checked={sort === by} className={sort === by ? "is-on" : ""} onClick={() => setSort(by)}>
                {t(`memory.sort.${by}`)}
              </button>
            ))}
          </div>
        )}
        {canAdd && item && (
          <div className="st-group mm-new">
            <NavRow
              icon={<span className="st-icon"><Plus aria-hidden="true" /></span>}
              label={same ? t("memory.moveHere", { name: same.name }) : t("memory.addNamed", { name: typed })}
              sub={same && nameOfItem(state, same)}
              accent
              plain
              onClick={() => {
                onChange((all) => withMemory(all, same ? { ...same, itemId: item.id, ask: false } : newMemory(item.kind, typed, item.id, true)));
                setQuery("");
              }}
            />
          </div>
        )}
        {shown.length > 0 ? (
          <>
            <div className="st-group tg-list">
              {shown.slice(0, limit).map((entry) => (
                <SwipeRow
                  key={entry.id}
                  className="tg-row mm-row"
                  label={t("memory.forgetName", { name: entry.name })}
                  open={swiped === entry.id}
                  confirm={false}
                  onOpen={(value) => setSwiped(value ? entry.id : "")}
                  onDelete={() => {
                    setSwiped("");
                    forget([entry]);
                  }}
                  onSelect={() => setOpenId(entry.id)}
                >
                  <span className="st-icon">{KIND_ICON[entry.kind]}</span>
                  <span className="st-text">
                    <span className="st-label">
                      <Marked text={entry.name} query={query} />
                    </span>
                    <small>{seen(entry, usage.get(entry.id))}</small>
                  </span>
                  {usage.has(entry.id) && <span className="tg-count">{usage.get(entry.id)!.count}</span>}
                  <ChevronRight className="st-chev" aria-hidden="true" />
                </SwipeRow>
              ))}
            </div>
            {shown.length > limit && (
              <button type="button" className="mm-next" onClick={() => setLimit(limit + PAGE * 3)}>
                {t("memory.more", { count: shown.length - limit })}
              </button>
            )}
            {view.page === "stale" && !query && (
              <button
                type="button"
                className="tg-delete"
                onClick={() => {
                  forget(own);
                  onBack();
                }}
              >
                <Trash2 aria-hidden="true" />
                <span>
                  <b>{t("memory.forgetAll", { count: own.length })}</b>
                  <small>{t("memory.forgetHint")}</small>
                </span>
              </button>
            )}
            <p className="st-hint">{t(`memory.listHint.${hint}`)}</p>
          </>
        ) : (
          !canAdd && <p className="st-hint">{t(query.trim() ? "memory.nothing" : "memory.empty")}</p>
        )}
      </div>
      {open && <EntryWindow entry={open} state={state} onChange={onChange} notify={notify} onClose={() => setOpenId("")} />}
    </section>
  );
}

// Другой год — с годом: «3 октября 2025»
const dayOf = (date: string) => (date.slice(0, 4) === today.slice(0, 4) ? dayMonth(date) : `${dayMonth(date)} ${date.slice(0, 4)}`);
const seen = (entry: Memory, usage?: Usage) =>
  usage ? t("memory.last", { date: dayOf(usage.last) }) : t(entry.manual ? "memory.byYou" : "memory.notYet");

// Окно записи, которое само меняет общий список: список и чат
export function EntryWindow({
  entry,
  state,
  onChange,
  notify,
  onClose,
}: {
  entry: Memory;
  state: FinanceState;
  onChange: Change;
  notify: Notify;
  onClose: () => void;
}) {
  return (
    <MemorySheet
      entry={entry}
      state={state}
      onClose={onClose}
      onSave={(next) => {
        onClose();
        onChange((list) => withMemory(list, next));
      }}
      onForget={() => {
        onClose();
        onChange((list) => withoutMemories(list, new Set([entry.id])));
        notify(t("memory.forgot", { name: entry.name }), () => onChange((list) => withMemory(list, entry)));
      }}
    />
  );
}

// «Запомнил: KEBAB — Кафе» под записью в чате. Строка — из книги: запись
// забыли или перенесли — видно сразу. Нажатие открывает окно магазина
export function LearnedLine({ ids, state, onOpen }: { ids: string[]; state: FinanceState; onOpen: (id: string) => void }) {
  const list = liveMemories(state).filter((entry) => ids.includes(entry.id));
  return (
    <>
      {list.map((entry) => {
        const where = entry.ask ? t("memory.askEach") : (state.items.find((item) => item.id === entry.itemId)?.name ?? "");
        return (
          <button type="button" key={entry.id} className="mm-learned" onClick={() => onOpen(entry.id)}>
            <Bookmark aria-hidden="true" />
            <span>
              {t("memory.learned")} <b>{entry.name}</b> — {where}
            </span>
            <ChevronRight aria-hidden="true" />
          </button>
        );
      })}
    </>
  );
}

// ---------- общие строки ----------

function Find({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="op-search tg-search">
      <Search aria-hidden="true" />
      <input type="search" aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

function NavRow({
  icon,
  label,
  sub,
  value,
  text,
  accent,
  plain,
  onClick,
}: {
  icon: ReactNode;
  label: ReactNode;
  sub?: string;
  value?: string;
  // Значение — название счета, а не число
  text?: boolean;
  accent?: boolean;
  // Без стрелки: строка делает, а не открывает
  plain?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`st-row ${accent ? "is-accent" : ""}`} onClick={onClick}>
      {icon}
      <span className="st-text">
        <span className="st-label">{label}</span>
        {sub && <small>{sub}</small>}
      </span>
      {value && <span className={`st-value ${text ? "mm-where" : "mm-count"}`}>{value}</span>}
      {!plain && <ChevronRight className="st-chev" aria-hidden="true" />}
    </button>
  );
}

// Найденная часть названия — желтым
function Marked({ text, query }: { text: string; query: string }) {
  const part = query.trim();
  const plain = (value: string) => value.toLowerCase().replaceAll("\u0451", "е");
  const at = part ? plain(text).indexOf(plain(part)) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + part.length)}</mark>
      {text.slice(at + part.length)}
    </>
  );
}
