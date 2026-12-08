import { useMemo, useState } from "react";
import { Hash, Search, Trash2 } from "lucide-react";
import type { FinanceState } from "./data";
import { SwipeRow } from "./Feed";
import { locale, t } from "./i18n";
import { BottomSheet, ScreenHeader } from "./ui";
import "./tags.css";

// Метки с числом операций: чаще используемые — выше
export function tagCounts(state: FinanceState): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const entry of state.entries)
    for (const tag of entry.tags) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], locale()));
}

export const cleanTag = (name: string) => name.trim().replace(/\s+/g, " ").slice(0, 40);

// Настройки → «Метки»: поиск, свайп влево — удалить, нажатие — переименовать
// или удалить. Удаление снимает метку с операций, сами операции остаются
export function TagsPage({
  state,
  onBack,
  onRename,
  onDelete,
}: {
  state: FinanceState;
  onBack: () => void;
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
              <div className="st-group tg-list">
                {shown.map(([name, count]) => (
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
          onClose={() => setEdit(null)}
          onRename={(to) => {
            if (onRename(editing[0], to)) setEdit(null);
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
  onClose,
  onRename,
  onDelete,
}: {
  name: string;
  count: number;
  onClose: () => void;
  onRename: (to: string) => void;
  onDelete: () => void;
}) {
  const [value, setValue] = useState(name);
  return (
    <BottomSheet title={t("tags.edit")} className="op-sheet tg-sheet" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onRename(value);
        }}
      >
        <label className="st-field">
          <span className="tg-cap">{t("tags.name")}</span>
          <input value={value} maxLength={40} onChange={(event) => setValue(event.target.value)} />
        </label>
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
