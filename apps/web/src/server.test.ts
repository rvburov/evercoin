// Перевод изменений экрана в запросы к API и сборка состояния из ответа сервера.
import { afterEach, describe, expect, it, vi } from "vitest";
import { convert } from "@evercoin/domain";
import { api, chat, type ApiUser } from "./api";
import { keepRecent } from "./chat";
import { checkPin, hasPin, savePin } from "./lock";
import type { ApiBook, ApiItem, ApiOperation, ApiRepeat, ApiSettings, ApiTag } from "./api";
import { defaultPreferences, totalBalance, type FinanceState } from "./data";
import { prorate } from "./period";
import { plannedEntries, plannedTotals, withDone, withInterestDone, withPlan, withoutPlan } from "./plans";
import { ServerStore, emptySnapshot, mergeChanges, planChanges, toState, type Snapshot } from "./server";

const BOOK: ApiBook = { id: "b1", name: "Мой учет", timezone: "Europe/Moscow", role: "owner", rev: 5 };
const { password: _p, gracePeriod: _g, biometric: _b, ...settings } = defaultPreferences();
const DEVICE = { password: false, gracePeriod: true, biometric: true };

const item = (id: string, kind: ApiItem["kind"], position: number, extra: Partial<ApiItem> = {}): ApiItem => ({
  id,
  kind,
  name: id,
  icon: "money",
  color: kind === "income" ? "s1" : null,
  currency: kind === "account" ? "RUB" : null,
  opening: 0,
  included: true,
  archived: false,
  position,
  budget: 0,
  accountType: null,
  interest: null,
  system: null,
  rev: 1,
  deleted: false,
  ...extra,
});
const op = (id: string, extra: Partial<ApiOperation> = {}): ApiOperation => ({
  id,
  kind: "expense",
  sourceId: "card",
  targetId: "food",
  amount: 1000,
  targetAmount: null,
  date: "2026-11-20",
  note: "",
  tagIds: [],
  origin: "manual",
  repeatRuleId: null,
  createdAt: "2026-11-20T10:00:00Z",
  rev: 2,
  deleted: false,
  ...extra,
});
const rule: ApiRepeat = {
  id: "r1",
  unit: "month",
  every: 1,
  days: null,
  anchor: "2026-11-10",
  until: null,
  time: "09:00",
  startDate: "2026-11-10",
  nextDate: "2026-12-10",
  deleted: false,
};
const tag: ApiTag = { id: "t1", name: "Отпуск", rev: 3, deleted: false };

function snapshot(): Snapshot {
  return mergeChanges(emptySnapshot(BOOK, settings as ApiSettings), {
    book: BOOK,
    rev: 5,
    items: [item("salary", "income", 0), item("card", "account", 0), item("food", "expense", 0), item("cafe", "expense", 1)],
    tags: [tag],
    operations: [
      op("rent", { repeatRuleId: "r1", date: "2026-11-10", tagIds: ["t1"] }),
      // Создана повтором: сам повтор у нее не показывается
      op("rent-2", { repeatRuleId: "r1", origin: "repeat", date: "2026-11-24" }),
      op("gone", { deleted: true }),
    ],
    repeats: [rule],
  });
}

describe("состояние из ответа сервера", () => {
  it("план один для всех месяцев: период на стыке месяцев складывается из них", () => {
    const snap = snapshot();
    snap.items.set("food", item("food", "expense", 0, { budget: 20_000 }));
    const food = toState(snap, DEVICE, []).items.find((entry) => entry.id === "food")!;
    expect(prorate(food.budget, ["2025-10-01", "2025-11-30"])).toBe(40_000);
    expect(prorate(food.budget, ["2026-01-01", "2026-12-31"])).toBe(240_000);
  });

  it("повтор — у операции, с которой начался; удаленное скрыто; метки — названиями", () => {
    const state = toState(snapshot(), DEVICE, []);
    expect(state.entries.map((entry) => entry.id)).toEqual(["rent-2", "rent"]);
    const rent = state.entries.find((entry) => entry.id === "rent")!;
    expect(rent.repeat).toEqual({ every: 1, unit: "month", until: "", anchor: "2026-11-10" });
    expect(rent.tags).toEqual(["Отпуск"]);
    expect(state.entries.find((entry) => entry.id === "rent-2")!.repeat).toBeNull();
    expect(state.preferences).toMatchObject({ repeatTime: "09:00", biometric: true });
  });

  it("догрузка: новые версии строк заменяют старые, номер изменения растет", () => {
    const next = mergeChanges(snapshot(), {
      book: { ...BOOK, rev: 9 },
      rev: 9,
      items: [item("cafe", "expense", 1, { deleted: true })],
      tags: [],
      operations: [op("rent", { amount: 2000, repeatRuleId: "r1", date: "2026-11-10" })],
      repeats: [{ ...rule, deleted: true }],
    });
    expect(next.rev).toBe(9);
    const state = toState(next, DEVICE, []);
    expect(state.items.map((entry) => entry.id)).not.toContain("cafe");
    expect(state.entries.find((entry) => entry.id === "rent")).toMatchObject({ amount: 2000, repeat: null });
  });

  it("догрузка без изменений — те же списки: экраны не пересчитывают тысячи операций", () => {
    const snap = snapshot();
    const before = toState(snap, DEVICE, []);
    const same = mergeChanges(snap, { book: BOOK, rev: 5, items: [], tags: [], operations: [], repeats: [] });
    const after = toState(same, DEVICE, []);
    expect(after.items).toBe(before.items);
    expect(after.entries).toBe(before.entries);
    // Изменилась одна операция — новый список, остальные операции те же объекты
    const changed = toState(
      mergeChanges(same, { book: BOOK, rev: 6, items: [], tags: [], operations: [op("new", { date: "2026-11-23" })], repeats: [] }),
      DEVICE,
      [],
    );
    expect(changed.entries).not.toBe(before.entries);
    expect(changed.entries.map((entry) => entry.id)).toEqual(["rent-2", "new", "rent"]);
    expect(changed.entries.find((entry) => entry.id === "rent")).toBe(before.entries.find((entry) => entry.id === "rent"));
    // Переименовали метку — операции собираются заново, с новым названием
    const renamed = toState(
      mergeChanges(same, { book: BOOK, rev: 7, items: [], tags: [{ ...tag, name: "Отдых" }], operations: [], repeats: [] }),
      DEVICE,
      [],
    );
    expect(renamed.entries.find((entry) => entry.id === "rent")?.tags).toEqual(["Отдых"]);
  });

  it("одна и та же операция без изменений — запросов нет, даже среди тысяч", () => {
    const state = toState(snapshot(), DEVICE, []);
    const next = { ...state, entries: state.entries.map((entry) => entry) };
    expect(planChanges(snapshot(), state, next)).toEqual([]);
  });
});

describe("изменения экрана — запросы к API", () => {
  const base = () => toState(snapshot(), DEVICE, []);
  const ids = (() => {
    let n = 0;
    return () => `new-${++n}`;
  })();

  it("новая операция с новой меткой: сначала метка, затем операция с ее id", () => {
    const prev = base();
    const next: FinanceState = {
      ...prev,
      entries: [
        {
          id: "op-new",
          sourceId: "card",
          targetId: "cafe",
          amount: 45000,
          date: "2026-11-21",
          note: "Обед",
          tags: ["Работа", "отпуск"],
          repeat: { every: 1, unit: "week", until: "", days: [1, 5] },
          origin: "assistant",
        },
        ...prev.entries,
      ],
    };
    const steps = planChanges(snapshot(), prev, next, ids);
    expect(steps).toEqual([
      { method: "POST", path: "/books/b1/tags", body: { id: "new-1", name: "Работа" } },
      {
        method: "POST",
        path: "/books/b1/operations",
        body: {
          id: "op-new",
          sourceId: "card",
          targetId: "cafe",
          amount: 45000,
          date: "2026-11-21",
          note: "Обед",
          tagIds: ["new-1", "t1"],
          origin: "assistant",
          repeat: { unit: "week", every: 1, days: [1, 5], until: null, mode: "operation", before: 0 },
        },
      },
    ]);
  });

  it("правка операции повтора: scope уходит с правкой, у операции повтора — repeatOf", () => {
    const prev = base();
    expect(prev.entries.find((entry) => entry.id === "rent-2")?.repeatOf).toBe("r1");
    const next: FinanceState = {
      ...prev,
      entries: prev.entries.map((entry) =>
        entry.id === "rent" ? { ...entry, amount: entry.amount + 100, scope: "one" as const } : entry,
      ),
    };
    const steps = planChanges(snapshot(), prev, next, ids);
    expect(steps).toEqual([
      expect.objectContaining({ method: "PATCH", path: "/books/b1/operations/rent", body: expect.objectContaining({ scope: "one" }) }),
    ]);
  });

  it("метки статьи: новая создается с itemId, привязка меняется запросом PATCH", () => {
    const prev = base();
    const entry = { ...prev.entries[0]!, tags: ["Бизнес ланч"] };
    const next: FinanceState = {
      ...prev,
      entries: [entry, ...prev.entries.slice(1)],
      tagItems: { "бизнес ЛАНЧ": "cafe", Отпуск: "food" },
    };
    const steps = planChanges(snapshot(), prev, next, ids);
    expect(steps[0]).toEqual({
      method: "POST",
      path: "/books/b1/tags",
      body: { id: "new-2", name: "Бизнес ланч", itemId: "cafe" },
    });
    expect(steps).toContainEqual({ method: "PATCH", path: "/books/b1/tags/t1", body: { itemId: "food" } });
    const snap = mergeChanges(snapshot(), {
      book: BOOK,
      rev: 6,
      items: [],
      tags: [{ ...tag, itemId: "food" }],
      operations: [],
      repeats: [],
    });
    const bound = toState(snap, DEVICE, []);
    expect(bound.tagItems).toEqual({ Отпуск: "food" });
    expect(planChanges(snap, bound, { ...bound, tagItems: {} }, ids)).toEqual([
      { method: "PATCH", path: "/books/b1/tags/t1", body: { itemId: null } },
    ]);
  });

  it("правка суммы и удаление повтора — один PATCH; удаление операции — DELETE", () => {
    const prev = base();
    const next: FinanceState = {
      ...prev,
      entries: prev.entries
        .filter((entry) => entry.id !== "rent-2")
        .map((entry) => (entry.id === "rent" ? { ...entry, amount: 5000, repeat: null } : entry)),
    };
    expect(planChanges(snapshot(), prev, next)).toEqual([
      { method: "DELETE", path: "/books/b1/operations/rent-2" },
      { method: "PATCH", path: "/books/b1/operations/rent", body: { amount: 5000, repeat: null } },
    ]);
  });

  it("плитки переставили — номера по порядку у тех, чье место поменялось", () => {
    const prev = base();
    const food = prev.items.find((entry) => entry.id === "food")!;
    const next: FinanceState = { ...prev, items: [...prev.items.filter((entry) => entry.id !== "food"), food] };
    expect(planChanges(snapshot(), prev, next)).toEqual([
      { method: "PATCH", path: "/books/b1/items/cafe", body: { position: 0 } },
      { method: "PATCH", path: "/books/b1/items/food", body: { position: 1 } },
    ]);
  });

  it("строки: новая — в конец своего вида, план — отдельным шагом, удаление — после операций", () => {
    const prev = base();
    const next: FinanceState = {
      ...prev,
      items: [
        ...prev.items.map((entry) =>
          entry.id === "food"
            ? { ...entry, budget: 3_000_000, name: "Продукты" }
            : entry.id === "cafe"
              ? { ...entry, archived: true, included: false }
              : entry,
        ),
        { id: "gym", kind: "expense", name: "Спорт", icon: "dumbbell", budget: 0, opening: 0, included: true, goal: false, color: "s2" },
      ],
      entries: prev.entries.filter((entry) => entry.id !== "rent-2"),
    };
    const steps = planChanges(snapshot(), prev, next);
    expect(steps.map((step) => `${step.method} ${step.path}`)).toEqual([
      "PATCH /books/b1/items/food",
      expect.stringMatching(/^PUT \/books\/b1\/items\/food\/budgets\/\d{4}-\d{2}$/),
      "POST /books/b1/items",
      "DELETE /books/b1/operations/rent-2",
      "DELETE /books/b1/items/cafe",
    ]);
    expect(steps[0].body).toEqual({ name: "Продукты" });
    expect(steps[2].body).toMatchObject({ id: "gym", position: 2, budget: 0, color: "s2" });
  });

  it("проценты: тип и ставка счета, статья процентов; начало и последнее начисление ведет сервер", () => {
    const snap = mergeChanges(snapshot(), {
      book: BOOK,
      rev: 6,
      items: [
        item("deposit", "account", 1, {
          accountType: "deposit",
          interest: { rate: 1400, day: 25, payoutId: "card", until: null, since: "2026-06-01", last: "2026-11-25" },
        }),
        item("interest", "income", 1, { system: "interest", icon: "percent" }),
      ],
      tags: [],
      operations: [op("i1", { kind: "income", sourceId: "interest", targetId: "card", origin: "interest" })],
      repeats: [],
    });
    const prev = toState(snap, DEVICE, []);
    expect(prev.items.find((entry) => entry.id === "deposit")).toMatchObject({
      accountType: "deposit",
      interest: { rate: 1400, day: 25, payoutId: "card", since: "2026-06-01", last: "2026-11-25" },
    });
    expect(prev.items.find((entry) => entry.id === "deposit")!.interest).not.toHaveProperty("until");
    expect(prev.items.find((entry) => entry.id === "interest")!.system).toBe("interest");
    expect(prev.entries.find((entry) => entry.id === "i1")!.origin).toBe("interest");

    const next: FinanceState = {
      ...prev,
      items: [
        ...prev.items.map((entry) =>
          entry.id === "deposit"
            ? { ...entry, interest: { ...entry.interest!, rate: 1500, last: "2026-12-25" } }
            : entry,
        ),
        {
          id: "loan",
          kind: "account",
          name: "Кредит",
          icon: "bank",
          budget: 0,
          opening: -100_000,
          included: false,
          goal: false,
          accountType: "loan",
          interest: { rate: 1800, day: 15, since: "2026-12-04" },
        },
        {
          id: "loan-interest",
          kind: "expense",
          name: "Проценты по кредиту",
          icon: "percent",
          budget: 0,
          opening: 0,
          included: true,
          goal: false,
          system: "loan-interest",
        },
      ],
    };
    const steps = planChanges(snap, prev, next);
    expect(steps.map((step) => `${step.method} ${step.path}`)).toEqual([
      "PATCH /books/b1/items/deposit",
      "POST /books/b1/items",
      "POST /books/b1/items",
    ]);
    // Начисленное сервер знает сам: уходит только ставка
    expect(steps[0].body).toEqual({ interest: { rate: 1500, day: 25, payoutId: "card", until: null, mode: "operation", payFromId: null, payment: null, itemId: null } });
    expect(steps[1].body).toMatchObject({
      id: "loan",
      accountType: "loan",
      included: false,
      interest: { rate: 1800, day: 15, payoutId: null, until: null },
    });
    expect(steps[2].body).toMatchObject({ id: "loan-interest", kind: "expense", system: "loan-interest" });

    // Ставку убрали — interest: null
    const off: FinanceState = {
      ...prev,
      items: prev.items.map((entry) => (entry.id === "deposit" ? { ...entry, interest: undefined } : entry)),
    };
    expect(planChanges(snap, prev, off)[0]?.body).toEqual({ interest: null });
  });

  it("настройки: на сервер — только общие, код-пароль остается на устройстве", () => {
    const prev = base();
    const next: FinanceState = {
      ...prev,
      preferences: { ...prev.preferences, center: "add", password: true, alerts: { ...prev.preferences.alerts, day: true } },
    };
    expect(planChanges(snapshot(), prev, next)).toEqual([
      { method: "PATCH", path: "/me/settings", body: { center: "add", alerts: next.preferences.alerts } },
    ]);
  });

  it("без изменений учета — ни одного запроса (например, только переписка)", () => {
    const prev = base();
    expect(planChanges(snapshot(), prev, { ...prev, chat: [] })).toEqual([]);
  });
});

describe("память помощника на сервере", () => {
  const memory = (id: string, itemId: string | null, name: string) => ({
    id, kind: "expense" as const, name, names: [name], itemId, ask: itemId === null, manual: false, createdAt: "2026-11-01T10:00:00Z", rev: 4, deleted: false,
  });
  const base = () => mergeChanges(snapshot(), { book: BOOK, rev: 6, items: [], tags: [], operations: [], repeats: [], memories: [memory("m1", "food", "LENTA"), memory("m2", null, "OZON")] });

  it("перенос, новая запись и «забыть» — одним запросом, подсказка — с правкой статьи", () => {
    const snap = base();
    const prev = toState(snap, DEVICE, []);
    const [first] = prev.memories!;
    const next: FinanceState = {
      ...prev,
      items: prev.items.map((one) => (one.id === "food" ? { ...one, hint: "еда домой" } : one)),
      memories: [{ ...first!, itemId: "cafe" }, { id: "m3", kind: "expense", name: "Рынок", names: [], itemId: "food", ask: false, manual: true }],
    };
    expect(planChanges(snap, prev, next)).toEqual([
      { method: "PATCH", path: "/books/b1/items/food", body: { hint: "еда домой" } },
      {
        method: "POST",
        path: "/books/b1/memories",
        body: {
          save: [
            { id: "m1", kind: "expense", name: "LENTA", names: ["LENTA"], itemId: "cafe", ask: false, manual: false },
            { id: "m3", kind: "expense", name: "Рынок", names: [], itemId: "food", ask: false, manual: true },
          ],
          forget: ["m2"],
        },
      },
    ]);
    expect(planChanges(snap, prev, { ...prev })).toEqual([]);
  });

  it("забыли только записи — запрос без сохранений; удаленная с другого устройства пропадает", () => {
    const snap = base();
    const prev = toState(snap, DEVICE, []);
    expect(planChanges(snap, prev, { ...prev, memories: [] })).toEqual([
      { method: "POST", path: "/books/b1/memories", body: { save: [], forget: ["m1", "m2"] } },
    ]);
    const after = mergeChanges(snap, { book: BOOK, rev: 7, items: [], tags: [], operations: [], repeats: [], memories: [{ ...memory("m1", "food", "LENTA"), deleted: true }] });
    expect(toState(after, DEVICE, []).memories!.map((entry) => entry.id)).toEqual(["m2"]);
  });

  it("копия, сохраненная до памяти, открывается без нее", () => {
    const { memories: _none, ...old } = snapshot();
    expect(toState(old, DEVICE, []).memories).toEqual([]);
    expect(mergeChanges(old, { book: BOOK, rev: 6, items: [], tags: [], operations: [], repeats: [], memories: [memory("m1", "food", "LENTA")] }).memories).toBeUndefined();
  });
});

describe("запланировано", () => {
  const full: ApiRepeat = { ...rule, sourceId: "card", targetId: "food", amount: 1000, targetAmount: null, note: "", tagIds: ["t1"], mode: "operation", before: 0 };
  const snap = (operations: ApiOperation[] = [], repeats: ApiRepeat[] = [full]) =>
    mergeChanges(snapshot(), { book: BOOK, rev: 6, items: [], tags: [], operations, repeats });
  const state = (from: Snapshot) => toState(from, DEVICE, []);

  it("операция с датой в будущем — не в ленте, а в списке; разовая и начало повтора", () => {
    const made = state(
      snap(
        [op("later", { date: "2026-12-01" }), op("first", { date: "2026-12-05", repeatRuleId: "r2" })],
        [full, { ...full, id: "r2", nextDate: "2027-01-05", anchor: "2026-12-05" }],
      ),
    );
    expect(made.entries.map((entry) => entry.id)).toEqual(["rent-2", "rent"]);
    expect(made.planned!.map((entry) => entry.id)).toEqual(["first", "later"]);
    expect(made.plans!.map(({ id, date, op: ahead }) => [id, date, ahead])).toEqual([
      ["r1", "2026-12-10", undefined],
      ["r2", "2026-12-05", "first"],
      ["later", "2026-12-01", "later"],
    ]);
    expect(made.plans![0]).toMatchObject({ tags: ["Отпуск"], repeat: { every: 1, unit: "month", until: "", anchor: "2026-11-10" } });
  });

  it("правка меняет строку одним PATCH и не трогает операции; новая дата — вместе с расписанием", () => {
    const from = snap();
    const prev = state(from);
    const plan = prev.plans![0]!;
    const next = withPlan(prev, { ...plan, mode: "reminder", before: 1, date: "2026-12-24", repeat: { ...plan.repeat!, anchor: "2026-12-24" } });
    expect(next.entries.find((entry) => entry.id === "rent")!.repeat).toMatchObject({ mode: "reminder", before: 1 });
    expect(planChanges(from, prev, next)).toEqual([
      {
        method: "PATCH",
        path: "/books/b1/repeats/r1",
        body: { mode: "reminder", before: 1, unit: "month", every: 1, anchor: "2026-12-24", until: null, date: "2026-12-24" },
      },
    ]);
    expect(planChanges(from, prev, withPlan(prev, { ...plan, amount: 1500 }))).toEqual([
      { method: "PATCH", path: "/books/b1/repeats/r1", body: { amount: 1500 } },
    ]);
    expect(planChanges(from, prev, withoutPlan(prev, "r1"))).toEqual([{ method: "DELETE", path: "/books/b1/repeats/r1" }]);
  });

  it("«Записать»: операция и дата одной командой, разовая строка уходит", () => {
    const from = snap();
    const prev = state(from);
    const plan = prev.plans![0]!;
    const entry = { id: "now", sourceId: "card", targetId: "food", amount: 900, date: "2026-11-25", note: "", tags: [], repeat: null, settled: true as const, settlement: { kind: "repeat" as const, id: plan.id, date: plan.date } };
    const next = withDone({ ...prev, entries: [entry, ...prev.entries] }, plan);
    expect(next.plans![0]).toMatchObject({ date: "2027-01-10", done: "2026-12-10" });
    const steps = planChanges(from, prev, next);
    expect(steps).toMatchObject([{ method: "POST", path: "/books/b1/settlements", body: {
      target: { kind: "repeat", id: "r1", date: "2026-12-10" }, operations: [{ id: "now", keepReminders: true }],
    } }]);
    expect(withDone(prev, { ...plan, repeat: null }).plans).toEqual([]);
  });

  it("новая разовая строка — POST с unit once; будущая операция книги удаляется операцией", () => {
    const from = snap([op("later", { date: "2026-12-01" })]);
    const prev = state(from);
    const next = withPlan(withoutPlan(prev, "later"), {
      id: "p1", mode: "reminder", before: 3, sourceId: "card", targetId: "cafe", amount: 0, note: "Страховка", tags: [], repeat: null, date: "2026-12-24",
    });
    expect(planChanges(from, prev, next)).toEqual([
      { method: "DELETE", path: "/books/b1/operations/later" },
      {
        method: "POST",
        path: "/books/b1/repeats",
        body: {
          id: "p1", sourceId: "card", targetId: "cafe", amount: 0, targetAmount: null, note: "Страховка", mode: "reminder", before: 3,
          tagIds: [], unit: "once", every: 1, until: null, date: "2026-12-24",
        },
      },
    ]);
  });

  it("лента вперед — не дальше месяца; итоги месяца — только операции, без напоминаний", () => {
    const weekly: ApiRepeat = { ...full, id: "r3", unit: "week", days: [2], anchor: null, nextDate: "2026-12-01", amount: 200 };
    const made = state(snap([], [full, weekly, { ...full, id: "r4", mode: "reminder", amount: 5000 }]));
    expect(plannedEntries(made, "2026-01-01", "2027-12-31").map((entry) => entry.date)).toEqual([
      "2026-12-22", "2026-12-15", "2026-12-10", "2026-12-08", "2026-12-01",
    ]);
    expect(plannedTotals(made, "2026-12-01", "2026-12-31")).toEqual({ income: 0, expense: 1000 + 5 * 200 });
  });

  it("платеж по кредиту записан — отметка дня у счета", () => {
    const from = snapshot();
    from.items.set(
      "loan",
      item("loan", "account", 1, {
        accountType: "loan",
        opening: -100_000,
        interest: { rate: 1800, day: 15, payoutId: null, until: null, since: "2026-10-20", last: null, mode: "reminder", payFromId: "card", payment: 12_000, itemId: null },
      }),
    );
    const prev = state(from);
    const settlement = { kind: "interest" as const, id: "loan", date: "2026-11-15" };
    const base = { sourceId: "card", tags: [], note: "", date: settlement.date, repeat: null, settlement };
    const paid = withInterestDone(prev, "loan", settlement.date);
    const entries = [
      { ...base, id: "interest", amount: 10000, targetId: "food", forId: "loan" },
      { ...base, id: "principal", amount: 90000, targetId: "loan" },
      ...prev.entries,
    ];
    expect(planChanges(from, prev, { ...paid, entries })).toMatchObject([{
      method: "POST", path: "/books/b1/settlements", body: {
        target: settlement,
        operations: [{ id: "interest", amount: 10000, forId: "loan" }, { id: "principal", amount: 90000 }],
      },
    }]);
    expect(planChanges(from, prev, paid)).toEqual([
      { method: "POST", path: "/books/b1/items/loan/interest/done", body: { date: "2026-11-15" } },
    ]);
  });
});

describe("локальное хранилище и дозагрузка", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function storage() {
    const values = new Map<string, string>();
    const save = vi.fn((key: string, value: string) => { values.set(key, value); });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: save,
      removeItem: (key: string) => values.delete(key),
    });
    return { values, save };
  }
  const full = () => { throw new DOMException("full", "QuotaExceededError"); };
  function open(snap = snapshot()) {
    const user = { id: 1 } as ApiUser;
    return ServerStore.resume(user, { user, snap, savedAt: new Date(), version: 1 });
  }

  it("неудачная смена кода оставляет предыдущий код", async () => {
    const { save } = storage();
    await savePin("test", "1357");
    save.mockImplementationOnce(full);
    await expect(savePin("test", "2468")).rejects.toThrow("full");
    expect(hasPin("test")).toBe(true);
    expect((await checkPin("test", "1357")).ok).toBe(true);
    expect((await checkPin("test", "2468")).ok).toBe(false);
  });

  it("отказ записи чата не продвигает курсор при повторном открытии", async () => {
    const { values, save } = storage();
    const page = vi.spyOn(chat, "page").mockResolvedValue({
      messages: [{ id: "m", who: "bot", at: "2026-11-15T00:00:00Z", n: 1, rev: 1, smsId: null, body: { text: "Ответ" } }],
      rev: 1, more: false,
    });
    const changes = vi.spyOn(chat, "changes").mockResolvedValue({ messages: [], rev: 1, more: false });
    const first = open();
    save.mockImplementationOnce(full);
    await Promise.all([first.syncChat(), first.syncChat()]);
    expect(values.has("evercoin-chat-rev-1")).toBe(false);
    first.close();
    // Старый формат мог сохранить новый номер со старым текстом.
    values.set("evercoin-chat-1", JSON.stringify([{ id: "m", who: "bot", text: "Старый ответ" }]));
    values.set("evercoin-chat-rev-1", "1");
    const second = open();
    await second.syncChat();
    expect(second.state().chat).toMatchObject([{ id: "m", text: "Ответ" }]);
    expect(page).toHaveBeenCalledTimes(2);
    expect(changes).not.toHaveBeenCalled();
    second.close();
    const third = open();
    await third.syncChat();
    expect(changes).toHaveBeenCalledWith(1);
    expect(third.state().chat).toHaveLength(1);
    third.close();
  });

  it("ограничение размера истории сохраняет очередь отправки", () => {
    const rows = Array.from({ length: 510 }, (_, i) => ({ id: String(i), who: "me" as const, date: "2026-11-14", time: "10:00" }));
    const result = keepRecent(rows, new Set(["0"]));
    expect(result).toHaveLength(501);
    expect(result[0]?.id).toBe("0");
    expect(result[1]?.id).toBe("10");
  });

  it("обновляет прошлую дату курса и округляет отдельно остатки двух счетов", async () => {
    storage();
    const from = snapshot();
    from.operations.clear();
    const old = { date: "2026-11-15", values: { USD: 1, RUB: 90.4 } };
    from.rates = [old];
    from.items.set("a", item("a", "account", 1, { opening: -1, currency: "USD" }));
    from.items.set("b", item("b", "account", 2, { opening: -1, currency: "USD" }));
    const store = open(from);
    const date = "2026-11-14";
    const get = vi.spyOn(api, "get").mockResolvedValue({ rates: [{ date, values: { USD: 1, RUB: 80 } }, old] });
    await store.pullRates();
    expect(get).toHaveBeenCalledWith("/rates");
    expect(convert(100, "USD", "RUB", store.state().rates!, date)).toBe(8000);
    expect(totalBalance(store.state(), old.date, "RUB")).toBe(-180);
    store.close();
  });
});
