import { useMemo, useState } from "react";
import { Hash, Search, Trash2 } from "lucide-react";
import { boundItem, type Entry, type FinanceItem, type FinanceState } from "./data";
import { SwipeRow } from "./Feed";
import { locale, t } from "./i18n";
import { BottomSheet, ScreenHeader } from "./ui";
import "./tags.css";

// Метки с числом операций: чаще используемые — выше. Привязанные к статье
// видны и без операций
export function tagCounts(state: FinanceState): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const entry of state.entries)
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  const known = new Set([...counts.keys()].map((tag) => tag.toLowerCase()));
  for (const tag of Object.keys(state.tagItems ?? {}))
    if (!known.has(tag.toLowerCase()) && tagOwner(state, tag)) counts.set(tag, 0);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], locale()));
}

// Статья, к которой относятся метки операции: расход или источник дохода
export function categoryOf(items: FinanceItem[], entry: Pick<Entry, "sourceId" | "targetId">) {
  const target = items.find((item) => item.id === entry.targetId);
  if (target?.kind === "expense") return target.id;
  const source = items.find((item) => item.id === entry.sourceId);
  return source?.kind === "income" ? source.id : undefined;
}

// Статья метки, если она еще есть и это доход или расход; иначе метка общая
export function tagOwner(state: FinanceState, name: string): FinanceItem | undefined {
  const itemId = boundItem(state, name);
  if (!itemId) return undefined;
  const item = state.items.find((row) => row.id === itemId);
  return item && item.kind !== "account" ? item : undefined;
}

// Метки по группам: сначала статьи в порядке главного экрана, в конце общие
export function tagGroups(state: FinanceState, list: Array<[string, number]>) {
  const groups = new Map<string, { item?: FinanceItem; tags: Array<[string, number]> }>();
  for (const item of state.items) if (item.kind !== "account") groups.set(item.id, { item, tags: [] });
  const general: Array<[string, number]> = [];
  for (const row of list) {
    const owner = tagOwner(state, row[0]);
    (owner ? groups.get(owner.id)!.tags : general).push(row);
  }
  return [...[...groups.values()].filter((group) => group.tags.length), ...(general.length ? [{ tags: general }] : [])];
}

// Новая привязка: прежнее имя без учета регистра убирается
export function withTagItem(map: Record<string, string> | undefined, name: string, itemId: string | null) {
  const next = Object.fromEntries(
    Object.entries(map ?? {}).filter(([tag]) => tag.toLowerCase() !== name.toLowerCase()),
  );
  if (itemId) next[name] = itemId;
  return next;
}

// Метка, которой еще нет ни на одной операции, становится подгруппой статьи
// операции: «Бизнес ланч» в «Кафе и рестораны»
export function bindNewTags(state: FinanceState, entry: Pick<Entry, "id" | "sourceId" | "targetId" | "tags">) {
  const itemId = categoryOf(state.items, entry);
  if (!itemId || !entry.tags.length) return state.tagItems;
  const known = new Set(Object.keys(state.tagItems ?? {}).map((tag) => tag.toLowerCase()));
  for (const other of state.entries)
    if (other.id !== entry.id) for (const tag of other.tags) known.add(tag.toLowerCase());
  const fresh = entry.tags.filter((tag) => !known.has(tag.toLowerCase()));
  if (!fresh.length) return state.tagItems;
  return { ...state.tagItems, ...Object.fromEntries(fresh.map((tag) => [tag, itemId])) };
}

export const cleanTag = (name: string) => name.trim().replace(/\s+/g, " ").slice(0, 40);

// Настройки → «Метки»: поиск, свайп влево — удалить, нажатие — переименовать
// или удалить. Удаление снимает метку с операций, сами операции остаются
export function TagsPage({
  state,
  onBack,
  onRename,
  onBind,
  onDelete,
}: {
  state: FinanceState;
  onBack: () => void;
  onBind: (name: string, itemId: string | null) => void;
  // false — имя занято или пустое: окно остается открытым
  onRename: (from: string, to: string) => boolean;
  onDelete: (name: string) => void;
}) {
  const all = useMemo(() => tagCounts(state), [state]);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState("");
  const [edit, setEdit] = useState<string | null>(null);
  const search = query.trim().toLowerCase();
  const shown = search ? all.filter(([name]) => name.toLowerCase().includes(search)) : all;
  const editing = edit === null ? undefined : all.find(([name]) => name === edit);

  return (
    <section className="settings-screen st">
      <ScreenHeader title={t("settings.tags")} onBack={onBack} />
      <div className="st-scroll">
        {all.length === 0 ? (
          <p className="st-lead">{t("tags.empty")}</p>
        ) : (
          <>
            <label className="op-search tg-search">
              <Search aria-hidden="true" />
              <input
                type="search"
                aria-label={t("tags.find")}
                placeholder={t("tags.find")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            {shown.length ? (
              tagGroups(state, shown).map((group) => (
              <div key={group.item?.id ?? ""}>
              <h2 className="st-cap">{group.item?.name ?? t("tags.general")}</h2>
              <div className="st-group tg-list">
                {group.tags.map(([name, count]) => (
                  <SwipeRow
                    key={name}
                    className="tg-row"
                    label={t("tags.deleteLabel", { name })}
                    open={open === name}
                    confirm={false}
                    onOpen={(value) => setOpen(value ? name : "")}
                    onDelete={() => {
                      setOpen("");
                      onDelete(name);
                    }}
                    onSelect={() => setEdit(name)}
                  >
                    <Hash className="tg-hash" aria-hidden="true" />
                    <span className="tg-name">{name}</span>
                    <span className="tg-count">{count}</span>
                  </SwipeRow>
                ))}
              </div>
              </div>
              ))
            ) : (
              <p className="st-hint">{t("tags.nothing")}</p>
            )}
            <p className="st-hint">{t("tags.note")}</p>
          </>
        )}
      </div>
      {editing && (
        <TagSheet
          name={editing[0]}
          count={editing[1]}
          itemId={tagOwner(state, editing[0])?.id ?? ""}
          items={state.items}
          onClose={() => setEdit(null)}
          onSave={(to, itemId) => {
            if (!onRename(editing[0], to)) return;
            // Сначала имя, потом статья: привязка ищет метку по новому имени
            if (itemId !== (tagOwner(state, editing[0])?.id ?? "")) onBind(cleanTag(to), itemId || null);
            setEdit(null);
          }}
          onDelete={() => {
            setEdit(null);
            onDelete(editing[0]);
          }}
        />
      )}
    </section>
  );
}

function TagSheet({
  name,
  count,
  itemId,
  items,
  onClose,
  onSave,
  onDelete,
}: {
  name: string;
  count: number;
  itemId: string;
  items: FinanceItem[];
  onClose: () => void;
  onSave: (to: string, itemId: string) => void;
  onDelete: () => void;
}) {
  const [value, setValue] = useState(name);
  const [owner, setOwner] = useState(itemId);
  const live = items.filter((item) => !item.archived);
  return (
    <BottomSheet title={t("tags.edit")} className="op-sheet tg-sheet" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onSave(value, owner);
        }}
      >
        <label className="st-field">
          <span className="tg-cap">{t("tags.name")}</span>
          <input value={value} maxLength={40} onChange={(event) => setValue(event.target.value)} />
        </label>
        <label className="st-field tg-owner">
          <span className="tg-cap">{t("tags.item")}</span>
          <select value={owner} onChange={(event) => setOwner(event.target.value)}>
            <option value="">{t("tags.general")}</option>
            {(["expense", "income"] as const).map((kind) => (
              <optgroup key={kind} label={t(kind === "expense" ? "tags.expenses" : "tags.incomes")}>
                {live
                  .filter((item) => item.kind === kind)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <p className="st-field-hint">{t("tags.itemHint")}</p>
        <button type="button" className="tg-delete" onClick={onDelete}>
          <Trash2 aria-hidden="true" />
          <span>
            <b>{t("tags.delete")}</b>
            <small>{t("tags.deleteHint", { count })}</small>
          </span>
        </button>
        <div className="op-sheet-actions">
          <button type="button" className="op-cancel" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="op-add" disabled={!cleanTag(value)}>
            {t("common.save")}
          </button>
        </div>
      </form>
    </BottomSheet>
  );
}
