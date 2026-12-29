// Какие шаги нельзя выполнить без отдельного выбора в карточке.
// Выбор приходит от клиента при подтверждении, а не от модели.
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { operations, operationTags, repeatRules, type Item, type Operation, type Tag } from "../../db/schema.js";
import { AppError } from "../../lib/errors.js";
import { accountRest } from "../ledger/items.js";
import { deleteOperation, updateOperation } from "../ledger/operations.js";
import type { Agent, Plan } from "./agent.js";
import type { Part } from "./card.js";
import type { Lang } from "../push/format.js";

export function needsReview(plan: Plan): boolean {
  switch (plan.tool) {
    case "change_operations":
    case "delete_operations":
    case "delete_item":
    case "delete_tag":
    case "merge_tags":
    case "apply_template":
      return true;
    case "call":
      return plan.name === "rename_tag" ||
        (plan.name === "change_item" && (typeof plan.args.name === "string" || plan.args.archived === true ||
          (plan.args.limit !== undefined && plan.args.limit !== null))) ||
        (plan.name === "set_repeat" && Boolean(plan.args.stop));
    default:
      return false;
  }
}

export const reviewKey = (index: number) => `review:${index + 1}`;

export function reviewedParts(entries: { plan: Plan; part: Part }[], lang: Lang): Part[] {
  const en = lang === "en";
  return entries.map(({ plan, part }, index) => {
    if (!needsReview(plan)) return part;
    const step = entries.length > 1 ? `${en ? "Step" : "Шаг"} ${index + 1}. ` : "";
    const details = part.diff?.map(({ label, was, now }) => [label, was ? `${was} → ${now}` : now].join(" · "));
    const text = [step + part.title, part.cond?.join(" · "), part.sum, part.sub, ...(details ?? [])].filter(Boolean).join("\n");
    const label = entries.length > 1
      ? (en ? `Approve step ${index + 1}` : `Подтверждаю шаг ${index + 1}`)
      : (en ? "I reviewed the changes" : "Я проверил изменения");
    const review = { key: reviewKey(index), text, groups: [{ options: [{ value: "yes", label }] }] };
    return { ...part, sub: undefined, chooses: [...(part.chooses ?? []), review] };
  });
}

export function operationScope(agent: Agent, list: Operation[], change?: Extract<Plan, { tool: "change_operations" }>["set"]) {
  const nameOf = (agent: Agent, id: string) => agent.items.find((item) => item.id === id)?.name ?? "?";
  const routes = new Map<string, number>();
  for (const op of list) {
    const route = `${nameOf(agent, op.sourceId)} → ${nameOf(agent, op.targetId)}`;
    routes.set(route, (routes.get(route) ?? 0) + 1);
  }
  const en = agent.lang === "en";
  const lines = [en ? "Current routes" : "Сейчас", ...Array.from(routes, ([name, n]) => `${name} · ${n}`)];
  if (change?.sourceId || change?.targetId) {
    const next = new Map<string, number>();
    for (const op of list) {
      const route = `${nameOf(agent, change.sourceId ?? op.sourceId)} → ${nameOf(agent, change.targetId ?? op.targetId)}`;
      next.set(route, (next.get(route) ?? 0) + 1);
    }
    lines.push(en ? "After moving" : "После переноса", ...Array.from(next, ([name, n]) => `${name} · ${n}`));
  }
  if (change) {
    for (const name of change.addTags) {
      const tag = agent.tags.find((row) => row.name.toLowerCase() === name.toLowerCase());
      lines.push(`+ ${tag ? tagLabel(agent, tag) : `«${name}» (${en ? "new shared tag" : "новая общая метка"})`}`);
    }
    // Правка идет только по этим операциям (scope: "one"): повтор и его
    // следующие операции остаются прежними
    const rules = new Set(list.filter((op) => op.repeatRuleId).map((op) => op.repeatRuleId));
    if (rules.size) lines.push(en
      ? `Repeats: ${rules.size}. They stay as they are: next operations keep the old settings.`
      : `Повторов — ${rules.size}. Они не изменятся: следующие операции пойдут по-старому.`);
  }
  return lines.join("\n");
}

export function itemLabel(agent: Agent, item: Item) {
  const names = agent.lang === "en" ? { income: "Income", expense: "Expense", account: "Account" }
    : { income: "Доход", expense: "Расход", account: "Счет" };
  return `${names[item.kind]} «${item.name}»`;
}

export function tagLabel(agent: Agent, tag: Tag) {
  const owner = tag.itemId && agent.items.find((item) => item.id === tag.itemId);
  return `«${tag.name}» (${owner ? itemLabel(agent, owner) : agent.lang === "en" ? "shared" : "общая"})`;
}

// Остаток счета после переносов и удалений, которые уже стоят в карточке
// перед этим шагом. Они выполняются во вложенной транзакции и сразу
// откатываются: сумма совпадет с той, что увидит «Подтвердить»
class Preview extends Error {}
export async function restAfterPending(agent: Agent, item: Item): Promise<number> {
  if (item.kind !== "account") return 0;
  const changes = agent.pending.map(({ plan }) => plan)
    .filter((plan) => plan.tool === "change_operations" || plan.tool === "delete_operations");
  if (!changes.length) return accountRest(agent.ctx.db, item, agent.today);
  let rest = 0;
  try {
    await agent.ctx.db.transaction(async (tx) => {
      const ctx = { ...agent.ctx, db: tx };
      for (const plan of changes) {
        for (const id of plan.ids) {
          try {
            if (plan.tool === "delete_operations") await deleteOperation(ctx, agent.book, id);
            else {
              // Метки на остаток не влияют: новые метки здесь не заводим
              const patch: Parameters<typeof updateOperation>[4] = { scope: "one" };
              if (plan.set.amount !== undefined) patch.amount = plan.set.amount;
              if (plan.set.date !== undefined) patch.date = plan.set.date;
              if (plan.set.sourceId) patch.sourceId = plan.set.sourceId;
              if (plan.set.targetId) patch.targetId = plan.set.targetId;
              await updateOperation(ctx, agent.book, agent.user.id, id, patch);
            }
          } catch (error) {
            // Не выполнится и при «Подтвердить»: тогда откатится вся карточка
            if (!(error instanceof AppError)) throw error;
          }
        }
      }
      rest = await accountRest(tx, item, agent.today);
      throw new Preview();
    });
  } catch (error) {
    if (!(error instanceof Preview)) throw error;
  }
  return rest;
}

// Если сначала переносят операции, затем удаляют статью, она может стать
// пустой к моменту удаления. Учитываем входящие и исходящие переносы.
export async function itemImpact(agent: Agent, item: Item) {
  const changes = agent.pending.map(({ plan }) => plan)
    .filter((plan) => plan.tool === "change_operations" || plan.tool === "delete_operations");
  const ids = [...new Set(changes.flatMap((plan) => plan.ids))];
  const rows = await agent.ctx.db.select({ id: operations.id, sourceId: operations.sourceId, targetId: operations.targetId })
    .from(operations).where(and(eq(operations.bookId, agent.book.id), isNull(operations.deletedAt),
      or(eq(operations.sourceId, item.id), eq(operations.targetId, item.id), inArray(operations.id, ids))));
  const affected = new Map(rows.map((op) => [op.id, op]));
  for (const plan of changes) {
    for (const id of plan.ids) {
      const op = affected.get(id);
      if (!op) continue;
      if (plan.tool === "delete_operations") affected.delete(id);
      else {
        op.sourceId = plan.set.sourceId ?? op.sourceId;
        op.targetId = plan.set.targetId ?? op.targetId;
      }
    }
  }
  const count = [...affected.values()].filter((op) => op.sourceId === item.id || op.targetId === item.id).length;
  const [rule] = await agent.ctx.db.select({ n: sql<number>`count(*)::int` }).from(repeatRules)
    .where(and(eq(repeatRules.bookId, agent.book.id), isNull(repeatRules.deletedAt),
      or(eq(repeatRules.sourceId, item.id), eq(repeatRules.targetId, item.id))));
  const rules = rule?.n ?? 0;
  const en = agent.lang === "en";
  const summary = [itemLabel(agent, item), en ? `Operations: ${count} · Repeats: ${rules}` : `Операций — ${count} · Повторов — ${rules}`].join("\n");
  return { count, rules, summary };
}

export async function tagImpact(agent: Agent, sources: Tag[], into?: Tag) {
  const tags = into ? [...sources, into] : sources;
  const ids = tags.map((tag) => tag.id);
  const links = await agent.ctx.db.select({ id: operationTags.operationId, tag: operationTags.tagId })
    .from(operationTags).innerJoin(operations, eq(operations.id, operationTags.operationId))
    .where(and(eq(operations.bookId, agent.book.id), isNull(operations.deletedAt), inArray(operationTags.tagId, ids)));
  const rules = await agent.ctx.db.select({ id: repeatRules.id, tags: repeatRules.tagIds }).from(repeatRules)
    .where(and(eq(repeatRules.bookId, agent.book.id), isNull(repeatRules.deletedAt),
      sql`${repeatRules.tagIds} && array[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]`));
  const linked = new Map(tags.map((tag) => [tag.id, new Set<string>()]));
  for (const link of links) linked.get(link.tag)?.add(link.id);
  for (const { plan } of agent.pending) {
    if (plan.tool !== "change_operations" && plan.tool !== "delete_operations") continue;
    for (const tag of tags) {
      const ops = linked.get(tag.id)!;
      if (plan.tool === "delete_operations" || plan.set.removeTagIds.includes(tag.id)) {
        for (const id of plan.ids) ops.delete(id);
      } else if (plan.set.addTags.some((name) => name.toLowerCase() === tag.name.toLowerCase())) {
        for (const id of plan.ids) ops.add(id);
      }
    }
  }
  const affected = new Set(sources.flatMap((tag) => [...linked.get(tag.id)!]));
  const total = new Set([...affected, ...(into ? linked.get(into.id)! : [])]).size;
  const summary = tags.map((tag) => {
    const n = linked.get(tag.id)!.size;
    const r = rules.filter((rule) => rule.tags.includes(tag.id)).length;
    return [tagLabel(agent, tag), agent.lang === "en" ? `Operations: ${n} · Repeats: ${r}` : `Операций — ${n} · Повторов — ${r}`].join(" · ");
  }).join("\n");
  const repeats = rules.filter((rule) => sources.some((tag) => rule.tags.includes(tag.id))).map((rule) => rule.id).sort();
  return { summary, ops: affected.size, scope: { operations: [...affected].sort(), repeats, total } };
}
