// Экран счета: кредит и займ, кредитная карта, долги по именам, вклад, вложения.
// Открывается с главной; остальные счета, как раньше, открывают ленту
import { useState, type ReactNode } from "react";
import {
  Bell, CalendarDays, ChevronRight, CircleCheck, Coins, FolderOutput, Gift, HelpCircle, Landmark, Percent, RefreshCw, ScrollText, ShieldCheck,
  SlidersHorizontal, TableProperties, Undo2, Wallet,
} from "lucide-react";
import {
  addDays, cardDue, daysBetween, graceEnd, interestFor, isAmount, isLent, isScheduled, minPayment, prepay, totalOf, type Debtor,
} from "@evercoin/domain";
import {
  debtTotals, dividendsOf, extended, freeOn, lastAccount, peopleOf, planOf, putOf, usedShare, valueYear, withArchived, withLoss, withMove, withPrepaid,
  withValue, withoutInterest, type Plan,
} from "./accounts";
import { share, signed } from "./AccountFields";
import { Choices, Face, Facts, Hero, Line, Next, PayTable, SchedulePage, Sign, SumRow, fullDay, longDay, percent, shortDay, whole } from "./accountParts";
import {
  accountTypeOf, balanceOf, currencyOf, payRule, sideOfItem, signOf, today, type Entry, type FinanceItem, type FinanceState, type OperationDraft,
} from "./data";
import { PickSheet } from "./fields";
import { interestPlan, type InterestPlan } from "./plans";
import { BottomSheet, Icon, ScreenHeader } from "./ui";
import { locale, t } from "./i18n";

export interface AccountActions {
  onBack: () => void;
  onEdit: (item: FinanceItem) => void;
  onFeed: (id: string) => void;
  // Окно операции с готовыми счетами и суммой
  onDraft: (draft: Partial<OperationDraft>, row?: InterestPlan) => void;
  onPay: (row: InterestPlan) => void;
  onRemind: (draft: Partial<OperationDraft>) => void;
  // Долг — в отдельный счет
  onSplit: (debts: FinanceItem, one: Debtor<Entry>) => void;
  // Записать сразу: сохранилось — сообщение и true
  onChange: (change: (state: FinanceState) => FinanceState, message: string) => Promise<boolean>;
  // Остаток на другой счет, этот — в архив
  onMove: (account: FinanceItem, other: FinanceItem) => void;
  onError: (message: string) => void;
}
interface Props extends AccountActions {
  state: FinanceState;
  account: FinanceItem;
}
type Open = "" | "schedule" | "early" | "value" | "close" | "end" | "lost" | "closed";
const text = (sum: number) => (sum ? String(sum / 100).replace(".", ",") : "");

export default function AccountScreen(props: Props) {
  const { account } = props;
  const view = account.terms?.view;
  if (view === "debts") return <DebtsScreen {...props} />;
  if (view === "credit-card") return <CardScreen {...props} />;
  const type = accountTypeOf(account);
  if (type === "investment" && account.terms?.put !== undefined) return <InvestScreen {...props} />;
  if (type === "loan") return <CreditScreen {...props} />;
  return <DepositScreen {...props} />;
}

function Shell({ account, onBack, onEdit, buttons, children }: Pick<Props, "account" | "onBack" | "onEdit"> & { buttons: [string, () => void][]; children: ReactNode }) {
  return (
    <section className="settings-screen st ac-screen">
      <ScreenHeader
        title={account.name}
        onBack={onBack}
        action={
          <button type="button" className="icon-button" aria-label={t("acc.screen.edit")} onClick={() => onEdit(account)}>
            <SlidersHorizontal aria-hidden="true" />
          </button>
        }
      />
      <div className="st-scroll ac">{children}</div>
      {buttons.length > 0 && (
        <div className={`db-btns ${buttons.length === 1 ? "is-one" : ""}`}>
          {buttons.map(([label, onClick]) => (
            <button type="button" key={label} onClick={onClick}>{label}</button>
          ))}
        </div>
      )}
    </section>
  );
}
const AllOps = ({ account, onFeed }: Pick<Props, "account" | "onFeed">) => (
  <Line icon={<Sign><ScrollText /></Sign>} label={t("acc.screen.allOps")} sub={t("acc.screen.allOpsSub")} onClick={() => onFeed(account.id)} />
);
const usable = (state: FinanceState, account: FinanceItem) =>
  state.items.filter((other) => other.kind === "account" && !other.archived && other.id !== account.id && accountTypeOf(other) !== "loan" && currencyOf(other) === currencyOf(account));
// Счет для денег: выбранный в условиях или тот, с которого записывали последним
const walletOf = (state: FinanceState, account: FinanceItem, id?: string) =>
  usable(state, account).find((other) => other.id === id) ?? lastAccount(state, currencyOf(account), account.id);
const rateText = (account: FinanceItem) => {
  const { rate = 0 } = account.interest ?? {};
  const unit = account.terms?.rateUnit;
  return `${percent(Math.round(rate / (unit === "month" ? 12 : unit === "day" ? 365 : 1)))} ${t(`acc.per.${unit ?? "year"}`)}`;
};

// ---------- кредит и займ ----------

function CreditScreen(props: Props) {
  const { state, account, onPay, onDraft } = props;
  const [open, setOpen] = useState<Open>("");
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const lent = isLent(account.terms);
  const plan = planOf(state, account);
  const left = Math.max((lent ? 1 : -1) * balanceOf(state, account, today), 0);
  const all = Math.max(account.terms?.sum ?? left, left);
  const row = interestPlan(state, account);
  const wallet = walletOf(state, account, account.interest?.payFromId);
  const scheduled = isScheduled(account.terms);
  const method = account.terms?.method;
  if (open === "schedule" && plan) return <SchedulePage plan={plan} currency={currency} onBack={() => setOpen("")} />;
  const coming = plan?.rows.slice(plan.passed) ?? [];
  const past = plan?.rows.slice(0, plan.passed) ?? [];
  const last = coming.at(-1);
  const transfer = () =>
    onDraft(lent ? { sourceId: account.id, targetId: wallet?.id ?? "" } : { sourceId: wallet?.id ?? "", targetId: account.id });
  const early = () => (scheduled && (method === "annuity" || method === "diff") ? setOpen("early") : transfer());
  const who = account.terms?.who;
  const facts: [string, ReactNode][] = [];
  if (who) facts.push([t(lent ? "acc.screen.whoOwes" : "acc.screen.whoLent"), who]);
  if (account.interest?.rate) facts.push([t("acc.screen.rate"), rateText(account)]);
  // Платеж меньше процентов: долг не кончится, срок и переплату не показать
  const ends = last !== undefined && !last.left;
  if (scheduled && left > 0 && ends) {
    if (plan!.rows.length > 1) facts.push([t("acc.screen.paysLeft"), t("acc.ofCount", { left: coming.length, all: plan!.rows.length })]);
    facts.push([t("acc.screen.closes"), fullDay(last.date)]);
  }
  const got = totalOf(past, "interest");
  const will = scheduled && ends ? totalOf(coming, "interest") : 0;
  if (got) facts.push([t(lent ? "acc.screen.gotInterest" : "acc.screen.paidInterest"), sum(got)]);
  if (will && left) facts.push([t(lent ? "acc.screen.willInterest" : "acc.screen.leftInterest"), sum(will)]);
  const pays: [string, () => void] | undefined =
    left > 0 && row && scheduled ? [t(lent ? "acc.screen.came" : "acc.screen.pay"), () => onPay({ ...row, payer: row.payer ?? wallet })] : undefined;
  const second: [string, () => void] = [t(lent ? "acc.screen.cameEarly" : method === "annuity" || method === "diff" ? "acc.screen.early" : "acc.screen.payPart"), early];
  const bullet = method === "interest" && plan !== undefined && plan.passed > 0;
  return (
    <>
      <Shell {...props} buttons={left > 0 ? [...(pays ? [pays] : []), second] : []}>
        <Hero
          label={t(lent ? "acc.screen.owedToYou" : "acc.screen.leftToPay")}
          value={sum(left)}
          share={bullet ? plan.passed / plan.rows.length : all ? (all - left) / all : 1}
          left={left ? (bullet ? t("acc.screen.passed", { done: plan.passed, all: plan.rows.length }) : t(lent ? "acc.screen.returned" : "acc.screen.paid", { sum: sum(all - left) })) : t("acc.screen.done")}
          right={bullet && last ? t("acc.screen.till", { date: fullDay(last.date) }) : t("acc.screen.of", { sum: sum(all) })}
        />
        {left > 0 && row && (
          <Next
            icon={row.mode === "reminder" ? <Bell /> : <CalendarDays />}
            title={t(lent ? "acc.screen.waitOn" : "acc.screen.payOn", { date: longDay(row.date) })}
            sum={sum(row.payment ?? row.interest)}
            lines={[
              ...(row.interest ? [row.principal ? t("acc.screen.parts", { interest: sum(row.interest), principal: sum(row.principal) }) : scheduled ? t("acc.screen.onlyInterest") : t("acc.growsDebt")] : []),
              whenText(row, lent),
            ]}
          />
        )}
        <Facts rows={facts} />
        <div className="st-group">
          {plan && scheduled && left > 0 && plan.rows.length > 1 && (
            <Line icon={<Sign><TableProperties /></Sign>} label={t("acc.schedule.title")} sub={t(lent ? "acc.screen.scheduleLentSub" : "acc.screen.scheduleSub")} onClick={() => setOpen("schedule")} />
          )}
          <AllOps {...props} />
          {lent && left > 0 && <Line icon={<Sign><Undo2 /></Sign>} label={t("acc.screen.lost")} sub={t("acc.screen.lostSub")} onClick={() => setOpen("lost")} />}
        </div>
      </Shell>
      {open === "early" && plan && <EarlySheet {...props} plan={plan} wallet={wallet} onClose={() => setOpen("")} />}
      {open === "lost" && <LostSheet {...props} sum={left} onClose={() => setOpen("")} />}
    </>
  );
}
function whenText(row: InterestPlan, into: boolean) {
  if (row.mode === "reminder") return t(row.date < today ? "acc.screen.late" : "acc.screen.manual");
  const to = row.payer ?? row.payout ?? row.account;
  return t(into ? "acc.screen.autoTo" : "acc.screen.auto", { name: to.name });
}

// Сумма сверх платежа: меньше срок или меньше платеж, сразу с экономией
function EarlySheet({ state, account, plan, wallet, onChange, onError, onClose }: Props & { plan: Plan; wallet?: FinanceItem; onClose: () => void }) {
  const [extra, setExtra] = useState(0);
  const [pick, setPick] = useState<"shorter" | "lighter">("shorter");
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const lent = isLent(account.terms);
  const { left } = plan;
  const whole_ = extra >= left;
  const made = extra > 0 && !whole_ ? prepay(account, state.entries, payRule(account.interest!), account.terms!, sideOfItem(account), extra, today) : undefined;
  const was = account.interest!.payment ?? 0;
  const gain = (value: number) => (value > 0 ? t(lent ? "acc.early.earn" : "acc.early.save", { sum: sum(value) }) : undefined);
  const save = async () => {
    if (!wallet || !isAmount(extra) || extra > left) return onError(t("acc.error.sum", { max: sum(left) }));
    const payment = pick === "lighter" && made ? made.lighter.payment : undefined;
    if (await onChange((current) => withPrepaid(current, account, wallet.id, extra, payment), t("acc.early.done"))) onClose();
  };
  return (
    <BottomSheet title={t("acc.early.title")} className="op-sheet" onClose={onClose}>
      <SumRow label={t("acc.early.sum")} sub={wallet && t(lent ? "acc.early.to" : "acc.early.from", { name: wallet.name })} value={extra} sign={signOf(currency)} onChange={setExtra} autoFocus />
      {made && (
        <Choices
          label={t("acc.early.title")}
          value={pick}
          onPick={setPick}
          rows={[
            { id: "shorter", title: t("acc.early.shorter"), sub: t("acc.early.shorterSub", { payment: sum(was), date: fullDay(made.shorter.until ?? today) }), sums: gain(made.shorter.saved) },
            // Срока нет — уменьшать платеж не от чего
            ...(account.interest?.until
              ? [{ id: "lighter" as const, title: t("acc.early.lighter"), sub: t("acc.early.lighterSub", { payment: sum(made.lighter.payment), was: sum(was), date: fullDay(made.lighter.rows.at(-1)?.date ?? today) }), sums: gain(made.lighter.saved) }]
              : []),
          ]}
        />
      )}
      <p className="op-hint">{t(whole_ && left > 0 && extra === left ? "acc.early.all" : "acc.early.hint")}</p>
      <Actions onClose={onClose} label={t("plans.record")} onSave={save} />
    </BottomSheet>
  );
}
const Actions = ({ onClose, onSave, label, cancel }: { onClose: () => void; onSave: () => void; label: string; cancel?: string }) => (
  <div className="op-sheet-actions">
    <button type="button" className="op-cancel" onClick={onClose}>{cancel ?? t("common.cancel")}</button>
    <button type="button" className="op-add" onClick={() => void onSave()}>{label}</button>
  </div>
);

// Статья расхода для потери: «Прочее», если она есть; иначе выберет человек
const lossTiles = (state: FinanceState) => state.items.filter((item) => item.kind === "expense" && !item.archived && item.system !== "loan-interest");
const spareTile = (tiles: FinanceItem[]) => tiles.find((item) => /проч|друг|other|misc/i.test(item.name)) ;
function TileRow({ label, item, onClick }: { label: string; item?: FinanceItem; onClick: () => void }) {
  return (
    <button type="button" className="in" onClick={onClick}>
      <span>
        <small>{label}</small>
        {item?.name ?? t("acc.notSet")}
      </span>
      <ChevronRight className="st-chev" aria-hidden="true" />
    </button>
  );
}
function LostSheet({ state, account, sum, onChange, onBack, onClose }: Props & { sum: number; onClose: () => void }) {
  const tiles = lossTiles(state);
  const [tile, setTile] = useState(spareTile(tiles));
  const [picking, setPicking] = useState(false);
  if (picking) return <PickSheet title={t("acc.lostSheet.tile")} options={tiles} value={tile?.id ?? ""} onPick={(id) => { setTile(tiles.find((item) => item.id === id) ?? tile); setPicking(false); }} onClose={() => setPicking(false)} />;
  const save = async () => {
    if (!tile) return setPicking(true);
    // Сначала расход: в архив уходит уже пустой счет
    if (!(await onChange((current) => withLoss(current, account, tile.id, sum), t("acc.screen.done")))) return;
    if (await onChange((current) => withArchived(current, account.id), t("acc.screen.done"))) onBack();
  };
  return (
    <BottomSheet title={t("acc.lostSheet.title")} className="op-sheet" onClose={onClose}>
      <p className="op-sheet-text">{t("acc.lostSheet.text", { sum: whole(sum, currencyOf(account)) })}</p>
      <TileRow label={t("acc.lostSheet.tile")} item={tile} onClick={() => setPicking(true)} />
      <Actions onClose={onClose} label={t("plans.record")} onSave={save} />
    </BottomSheet>
  );
}

// ---------- кредитная карта ----------

function CardScreen(props: Props) {
  const { state, account, onDraft, onFeed } = props;
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const terms = account.terms!;
  const balance = balanceOf(state, account, today);
  const debt = Math.max(-balance, 0);
  const row = interestPlan(state, account);
  const until = row?.date ?? (account.interest ? undefined : graceEnd(terms, today));
  const due = until && terms.grace ? cardDue(account, state.entries, terms, until, today) : 0;
  const payTill = row?.date;
  const low = terms.minShare ? Math.min(minPayment(debt, terms.minShare), debt) : 0;
  const month = terms.cardRate && debt ? interestFor({ id: account.id, opening: -debt }, [], terms.cardRate, "debt", today, addDays(today, 30)) : 0;
  const wallet = walletOf(state, account, account.interest?.payFromId);
  const facts: [string, ReactNode][] = [];
  if (terms.grace) facts.push([t("acc.card.grace"), t("acc.card.graceDays", { count: terms.grace })]);
  if (terms.cardRate) facts.push([t("acc.screen.rate"), t("acc.card.rateYear", { rate: percent(terms.cardRate) })]);
  if (account.interest?.payFromId && wallet) facts.push([t("acc.payFrom"), wallet.name]);
  return (
    <Shell
      {...props}
      buttons={[
        ...(debt > 0 ? [[t("acc.screen.payOff"), () => onDraft({ sourceId: wallet?.id ?? "", targetId: account.id, amount: text(due || debt) }, row)] as [string, () => void]] : []),
        [t("acc.screen.allOps"), () => onFeed(account.id)],
      ]}
    >
      <Hero
        label={t("acc.card.free")}
        value={sum(freeOn(account, balance))}
        share={usedShare(terms.limit ?? 1, balance)}
        debt
        left={debt ? t("acc.card.debtNow", { sum: sum(debt) }) : t("acc.card.noDebt")}
        right={t("acc.card.limitOf", { sum: sum(terms.limit ?? 0) })}
      />
      {due > 0 && until && (
        <Next
          icon={<ShieldCheck />}
          title={t("acc.card.noInterest")}
          sum={sum(due)}
          lines={[t("acc.card.putTill", { date: longDay(until) }), ...(until >= today ? [t("acc.card.daysLeft", { count: daysBetween(today, until) })] : [])]}
        />
      )}
      {debt > 0 && (low > 0 || month > 0) && (
        <div className="st-group ac-gap">
          {low > 0 && (
            <Line
              icon={<Sign><CalendarDays /></Sign>}
              label={t("acc.card.min")}
              sub={payTill ? t("acc.card.minSub", { date: longDay(payTill), share: percent(terms.minShare!) }) : t("acc.card.minSubNoDay", { share: percent(terms.minShare!) })}
              value={<span className="db-val">{sum(low)}</span>}
            />
          )}
          {month > 0 && <Line icon={<Sign><Percent /></Sign>} label={t("acc.card.ifNot")} sub={t("acc.card.ifNotSub")} value={<span className="db-val">{sum(month)}</span>} />}
        </div>
      )}
      <Facts rows={facts} />
    </Shell>
  );
}

// ---------- вклад ----------

function DepositScreen(props: Props) {
  const { state, account, onDraft, onMove, onEdit, onChange, onBack } = props;
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const until = account.interest?.until;
  const balance = balanceOf(state, account, today);
  const ended = until !== undefined && until <= today && balance > 0;
  const [open, setOpen] = useState<Open>(ended ? "end" : "");
  const [pick, setPick] = useState<"move" | "extend" | "keep">("move");
  const [picking, setPicking] = useState(false);
  const plan = planOf(state, account);
  const row = interestPlan(state, account);
  const [walletId, setWalletId] = useState<string>();
  const wallet = walletOf(state, account, walletId ?? account.interest?.payoutId);
  if (open === "schedule" && plan) return <SchedulePage plan={plan} saving currency={currency} onBack={() => setOpen("")} />;
  const past = plan?.rows.slice(0, plan.passed) ?? [];
  const coming = plan?.rows.slice(plan.passed) ?? [];
  const inside = !account.interest?.payoutId;
  const earned = inside ? Math.min(totalOf(past, "interest"), Math.max(balance, 0)) : 0;
  const will = totalOf(coming, "interest");
  const facts: [string, ReactNode][] = [];
  if (account.interest) facts.push([t("acc.screen.rate"), rateText(account)]);
  if (until && will) {
    facts.push([t("acc.deposit.left"), sum(will)]);
    facts.push([t("acc.deposit.takeEnd"), sum(balance + (inside ? will : 0))]);
  } else if (!until && coming.length) facts.push([t("acc.deposit.year"), sum(totalOf(coming.slice(0, 12), "interest"))]);
  const month = (from: string, to: string) => daysBetween(from, to);
  const start = account.terms?.start;
  const elapsed = start && until ? Math.min(Math.max(month(start, today) / Math.max(month(start, until), 1), 0), 1) : undefined;
  const topUp = (): [string, () => void] => [t("acc.screen.topUp"), () => onDraft({ sourceId: wallet?.id ?? "", targetId: account.id })];
  const finish = async () => {
    setOpen("");
    if (pick === "extend") return onEdit(extended(state, account));
    if (pick === "move") return wallet && onMove(account, wallet);
    if (await onChange((current) => withoutInterest(current, account.id), t("acc.end.kept"))) onBack();
  };
  return (
    <>
      <Shell
        {...props}
        buttons={
          ended
            ? [[t("acc.screen.ended"), () => setOpen("end")]]
            : [topUp(), until && balance > 0 ? [t("acc.screen.closeEarly"), () => setOpen("close")] : [t("acc.screen.withdraw"), () => onDraft({ sourceId: account.id, targetId: wallet?.id ?? "" })]]
        }
      >
        <Hero
          label={t("acc.deposit.on")}
          value={sum(balance)}
          sub={earned > 0 ? t("acc.deposit.earned", { sum: sum(earned) }) : undefined}
          share={elapsed}
          left={start && until ? fullDay(start) : undefined}
          right={until ? t("acc.screen.till", { date: fullDay(until) }) : undefined}
        />
        {row && !ended && row.interest > 0 && (
          <Next
            icon={row.mode === "reminder" ? <Bell /> : <CalendarDays />}
            title={t("acc.deposit.next", { date: longDay(row.date) })}
            sum={`+${sum(row.interest)}`}
            lines={[row.mode === "reminder" ? t("acc.deposit.willRemind") : inside ? t("acc.deposit.grows") : t("acc.deposit.goes", { name: row.payout?.name ?? "" })]}
          />
        )}
        <Facts rows={facts} />
        <div className="st-group">
          {plan && plan.rows.length > 13 && <Line icon={<Sign><TableProperties /></Sign>} label={t("acc.schedule.accruals")} sub={t("acc.screen.accrualsSub")} onClick={() => setOpen("schedule")} />}
          <AllOps {...props} />
        </div>
        {plan && plan.rows.length > 0 && plan.rows.length <= 13 && (
          <div className="ac-gap">
            <PayTable rows={plan.rows} passed={plan.passed} saving />
          </div>
        )}
      </Shell>
      {open === "end" && picking && (
        <PickSheet title={t("acc.end.move")} options={usable(state, account)} value={wallet?.id ?? ""} onPick={(id) => { setWalletId(id); setPicking(false); }} onClose={() => setPicking(false)} />
      )}
      {open === "end" && !picking && (
        <BottomSheet title={t("acc.end.title")} className="op-sheet" onClose={() => setOpen("")}>
          <div className="in">
            <span>
              {account.name}
              {earned > 0 && <small>{t("acc.end.inner", { sum: sum(earned) })}</small>}
            </span>
            <b>{sum(balance)}</b>
          </div>
          <Choices
            label={t("acc.end.title")}
            value={pick}
            onPick={setPick}
            rows={[
              ...(wallet ? [{ id: "move" as const, title: t("acc.end.move"), sub: t("acc.end.moveSub", { name: wallet.name }), icon: <Wallet /> }] : []),
              { id: "extend" as const, title: t("acc.end.extend"), sub: t("acc.end.extendSub"), icon: <RefreshCw /> },
              { id: "keep" as const, title: t("acc.end.keep"), sub: t("acc.end.keepSub"), icon: <Landmark /> },
            ]}
          />
          {pick === "move" && usable(state, account).length > 1 && (
            <button type="button" className="op-text-button" onClick={() => setPicking(true)}>{t("acc.pay.other")}</button>
          )}
          <Actions onClose={() => setOpen("")} cancel={t("acc.end.later")} label={t("common.done")} onSave={finish} />
        </BottomSheet>
      )}
      {open === "close" && wallet && <CloseSheet {...props} balance={balance} wallet={wallet} onClose={() => setOpen("")} />}
    </>
  );
}
// Закрыли раньше срока: банк вернул меньше, чем на вкладе
function CloseSheet({ state, account, balance, wallet, onChange, onMove, onError, onClose }: Props & { balance: number; wallet: FinanceItem; onClose: () => void }) {
  const currency = currencyOf(account);
  const [back, setBack] = useState(balance);
  const tiles = lossTiles(state);
  const [tile, setTile] = useState(spareTile(tiles));
  const [picking, setPicking] = useState(false);
  const lost = balance - back;
  if (picking) return <PickSheet title={t("acc.close.tile")} options={tiles} value={tile?.id ?? ""} onPick={(id) => { setTile(tiles.find((item) => item.id === id) ?? tile); setPicking(false); }} onClose={() => setPicking(false)} />;
  const save = async () => {
    if (lost < 0) return onError(t("acc.close.over"));
    if (!isAmount(back)) return onError(t("acc.error.sum", { max: whole(balance, currency) }));
    if (lost > 0 && !tile) return setPicking(true);
    if (lost > 0 && tile && !(await onChange((current) => withLoss(current, account, tile.id, lost), ""))) return;
    onClose();
    onMove(account, wallet);
  };
  return (
    <BottomSheet title={t("acc.close.title")} className="op-sheet" onClose={onClose}>
      <SumRow label={t("acc.close.back")} sub={t("acc.close.to", { name: wallet.name })} value={back} sign={signOf(currency)} onChange={setBack} autoFocus />
      <Facts rows={[[t("acc.close.now"), whole(balance, currency)], [t("acc.close.lost"), whole(Math.max(lost, 0), currency)]]} />
      {lost > 0 && <TileRow label={t("acc.close.tile")} item={tile} onClick={() => setPicking(true)} />}
      <p className="bx">{t(lost > 0 ? "acc.close.note" : "acc.close.noteEven", { sum: whole(back, currency) })}</p>
      <Actions onClose={onClose} label={t("acc.close.save")} onSave={save} />
    </BottomSheet>
  );
}

// ---------- вложения ----------

// Стоимость — синяя линия, вложено — серая ступенька для сравнения
function ValueChart({ rows, currency }: { rows: ReturnType<typeof valueYear>; currency: string }) {
  const W = 354;
  const H = 128;
  const left = 34;
  const all = rows.flatMap((row) => [row.now, row.put]);
  const low = Math.min(...all);
  const high = Math.max(...all);
  if (high === low) return null;
  const million = high >= 1_000_000_000;
  const unit = million ? 100_000_000 : 100_000;
  // Круглый шаг сетки: 1, 2 или 5 со степенью десяти, две-три линии
  const raw = (high - low) / 2;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 5, 10].find((part) => part * power >= raw) ?? 10) * power;
  const bottom = Math.floor(low / step) * step;
  const top = Math.max(Math.ceil(high / step) * step, bottom + step);
  const x = (index: number) => left + 8 + (index * (W - 8 - left - 8)) / (rows.length - 1);
  const y = (value: number) => H - 4 - ((value - bottom) / (top - bottom)) * (H - 14);
  const marks = Array.from({ length: Math.round((top - bottom) / step) + 1 }, (_, index) => bottom + index * step);
  const number = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
  const month = new Intl.DateTimeFormat(locale(), { month: "short", timeZone: "UTC" });
  const last = rows.length - 1;
  return (
    <div className="gp-chart is-line">
      <p>
        <b>{t(million ? "acc.invest.yearM" : "acc.invest.yearK", { sign: signOf(currency) })}</b>
        <span><i className="is-debt" />{t("acc.invest.value")}</span>
        <span><i className="is-put" />{t("acc.invest.putLine")}</span>
      </p>
      <svg viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label={t("acc.invest.chartLabel")}>
        {marks.map((mark) => (
          <g key={mark}>
            <line x1={left} x2={W} y1={y(mark)} y2={y(mark)} className="is-grid" />
            <text x={0} y={y(mark) + 4}>{number.format(mark / unit)}</text>
          </g>
        ))}
        <path className="is-put-line" d={rows.map((row, index) => (index ? `H${x(index)} V${y(row.put)}` : `M${x(0)} ${y(row.put)}`)).join(" ")} />
        <path className="is-value-line" d={rows.map((row, index) => `${index ? "L" : "M"}${x(index)} ${y(row.now)}`).join(" ")} />
        <circle className="is-put-dot" cx={x(last)} cy={y(rows[last]!.put)} r={4} />
        <circle className="is-value-dot" cx={x(last)} cy={y(rows[last]!.now)} r={5} />
        {rows.map((row, index) => (last - index) % 3 === 0 && (
          <text key={row.month} x={x(index)} y={H + 15} textAnchor={index === last ? "end" : "middle"}>{month.format(new Date(`${row.month}-01T00:00:00Z`)).replace(".", "")}</text>
        ))}
      </svg>
    </div>
  );
}
function InvestScreen(props: Props) {
  const { state, account, onDraft } = props;
  const [open, setOpen] = useState<Open>("");
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const now = balanceOf(state, account, today);
  const put = putOf(state, account, today);
  const profit = now - put;
  const { papers = [], valued, dividendsId } = account.terms!;
  const cash = papers.length ? now - papersSum(papers) : 0;
  const wallet = lastAccount(state, currency, account.id);
  const pays = usable(state, account).find((other) => other.id === dividendsId) ?? account;
  const got = dividendsOf(state, account);
  const row = interestPlan(state, account);
  const incomes = state.items.filter((item) => item.kind === "income" && !item.archived && item.system !== "growth");
  const source = incomes.find((item) => /дивид|купон|divid|coupon/i.test(item.name)) ?? incomes.find((item) => item.system === "interest") ?? incomes[0];
  return (
    <>
      <Shell {...props} buttons={[[t("acc.invest.update"), () => setOpen("value")], [t("acc.screen.topUp"), () => onDraft({ sourceId: wallet?.id ?? "", targetId: account.id })]]}>
        <Hero
          label={t("acc.invest.worth")}
          value={sum(now)}
          sub={put > 0 ? <span className={profit > 0 ? "up" : ""}>{t("acc.invest.toSum", { profit: signed(profit, currency), put: sum(put), share: share(profit, put) })}</span> : undefined}
        />
        <ValueChart rows={valueYear(state, account)} currency={currency} />
        {papers.length > 0 && (
          <div className="st-group ac-gap">
            {papers.map((paper) => (
              <Line
                key={paper.id}
                icon={<Sign><Icon name={paper.icon} size={22} /></Sign>}
                label={paper.name}
                sub={t("acc.invest.paperSub", { sum: sum(paper.put) })}
                value={<span className="db-val is-two">{sum(paper.now)}{paper.put > 0 && <small className={paper.now < paper.put ? "m" : ""}>{share(paper.now - paper.put, paper.put)}</small>}</span>}
              />
            ))}
            {cash > 0 && <Line icon={<Sign><Coins /></Sign>} label={t("acc.invest.cash")} sub={t("acc.invest.cashSub")} value={<span className="db-val">{sum(cash)}</span>} />}
          </div>
        )}
        {row && row.interest > 0 && (
          <Next icon={<CalendarDays />} title={t("acc.deposit.next", { date: longDay(row.date) })} sum={`+${sum(row.interest)}`} lines={[row.mode === "reminder" ? t("acc.deposit.willRemind") : t("acc.deposit.goes", { name: row.payout?.name ?? account.name })]} />
        )}
        <Facts rows={[[t("acc.invest.gotYear"), sum(got)], [t("acc.invest.updated"), valued ? fullDay(valued) : t("acc.invest.never")]]} />
        <div className="st-group">
          <Line
            icon={<Sign><Coins /></Sign>}
            label={t("acc.invest.addDividends")}
            sub={t("acc.invest.addDividendsSub", { name: pays.name })}
            onClick={() => onDraft({ sourceId: source?.id ?? "", targetId: pays.id, forId: account.id })}
          />
          <AllOps {...props} />
        </div>
      </Shell>
      {open === "value" && <ValueSheet {...props} now={now} onClose={() => setOpen("")} />}
    </>
  );
}
const papersSum = (papers: readonly { now: number }[]) => papers.reduce((sum, paper) => sum + paper.now, 0);
// Сумма из приложения брокера: по каждой бумаге или одна на весь счет
function ValueSheet({ account, now, onChange, onError, onClose }: Props & { now: number; onClose: () => void }) {
  const currency = currencyOf(account);
  const sign = signOf(currency);
  const old = account.terms?.papers ?? [];
  const [papers, setPapers] = useState(old);
  // Пополнили, а бумаг еще не купили: остаток сверх бумаг — деньги на счете
  const cash = Math.max(now - papersSum(old), 0);
  const [total, setTotal] = useState(old.length ? cash : now);
  const value = papersSum(papers) + total;
  const diff = value - now;
  const save = async () => {
    if (value !== 0 && !isAmount(value)) return onError(t("acc.error.sum", { max: whole(99_999_999_999, currency) }));
    if (await onChange((current) => withValue(current, account, value, papers.length ? papers : undefined), t("acc.invest.updatedToast"))) onClose();
  };
  return (
    <BottomSheet title={t("acc.invest.update")} className="op-sheet ac-sheet" onClose={onClose}>
      <div className="ac-scroll" data-scroll>
        {papers.map((paper, index) => (
          <SumRow
            key={paper.id}
            label={paper.name}
            sub={t("acc.invest.was", { sum: whole(old[index]!.now, currency) })}
            value={paper.now}
            sign={sign}
            onChange={(next) => setPapers((list) => list.map((row) => (row.id === paper.id ? { ...row, now: next } : row)))}
          />
        ))}
        {papers.length > 0 && cash > 0 && <SumRow label={t("acc.invest.cash")} sub={t("acc.invest.was", { sum: whole(cash, currency) })} value={total} sign={sign} onChange={setTotal} />}
        {!papers.length && <SumRow label={t("acc.invest.updateSum")} sub={t("acc.invest.was", { sum: whole(now, currency) })} value={total} sign={sign} onChange={setTotal} autoFocus />}
        <p className="bx">{t(diff > 0 ? "acc.invest.up" : diff < 0 ? "acc.invest.down" : "acc.invest.same", { sum: whole(value, currency), diff: whole(Math.abs(diff), currency) })}</p>
      </div>
      <Actions onClose={onClose} label={t("plans.record")} onSave={save} />
    </BottomSheet>
  );
}

// ---------- долги ----------

const lastLine = (account: FinanceItem, one: Debtor<Entry>) => {
  const last = one.entries.reduce((late, entry) => (entry.date > late.date ? entry : late));
  const into = last.targetId === account.id;
  return t(one.sum > 0 === into ? (into ? "acc.debts.lastGave" : "acc.debts.lastTook") : "acc.debts.lastBack", { date: shortDay(last.date) });
};
function DebtsScreen(props: Props) {
  const { state, account, onDraft } = props;
  const [name, setName] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const currency = currencyOf(account);
  const sum = (value: number) => whole(value, currency);
  const people = peopleOf(state, account);
  const balance = balanceOf(state, account, today);
  const totals = debtTotals(people, balance);
  const wallet = lastAccount(state, currency, account.id);
  const mine = people.filter((one) => one.sum > 0);
  const theirs = people.filter((one) => one.sum < 0);
  const closed = people.filter((one) => one.sum === 0);
  const person = people.find((one) => one.name === name);
  const line = (one: Debtor<Entry>) => (
    <Line
      key={one.name}
      icon={<Face name={one.name} org={one.org} />}
      label={one.name}
      sub={one.sum ? lastLine(account, one) : t("acc.debts.even")}
      value={<span className={`db-val ${one.sum < 0 ? "m" : ""}`}>{sum(Math.abs(one.sum))}</span>}
      onClick={() => setName(one.name)}
    />
  );
  const rest = (positive: boolean) =>
    totals.rest !== 0 && totals.rest > 0 === positive && (
      <Line icon={<Sign><HelpCircle /></Sign>} label={t("acc.debts.noName")} sub={t("acc.debts.noNameSub")} value={<span className={`db-val ${positive ? "" : "m"}`}>{sum(Math.abs(totals.rest))}</span>} />
    );
  return (
    <>
      <Shell
        {...props}
        buttons={[
          [t("acc.debts.give"), () => onDraft({ sourceId: wallet?.id ?? "", targetId: account.id })],
          [t("acc.debts.take"), () => onDraft({ sourceId: account.id, targetId: wallet?.id ?? "" })],
        ]}
      >
        <div className="db-sum">
          <span>{t("acc.debts.mine")}<b>{sum(totals.mine)}</b></span>
          <span>{t("acc.debts.theirs")}<b className={totals.theirs ? "m" : ""}>{sum(totals.theirs)}</b></span>
        </div>
        {totals.mine > 0 && (
          <>
            <h2 className="st-cap">{t("acc.debts.mine")}</h2>
            <div className="st-group">{mine.map(line)}{rest(true)}</div>
          </>
        )}
        {totals.theirs > 0 && (
          <>
            <h2 className="st-cap">{t("acc.debts.theirs")}</h2>
            <div className="st-group">{theirs.map(line)}{rest(false)}</div>
          </>
        )}
        {!totals.mine && !totals.theirs && <p className="st-hint">{t("acc.debts.empty")}</p>}
        <h2 className="st-cap">{t("acc.debts.more")}</h2>
        <div className="st-group">
          <AllOps {...props} />
          {closed.length > 0 && <Line icon={<Sign><CircleCheck /></Sign>} label={t("acc.debts.closed")} sub={t("acc.debts.closedSub", { count: closed.length })} onClick={() => setClosedOpen(!closedOpen)} />}
          {closedOpen && closed.map(line)}
        </div>
      </Shell>
      {person && <PersonSheet {...props} one={person} wallet={wallet} onClose={() => setName(null)} />}
    </>
  );
}
// Человек или организация: история, «Вернул», простить, вынести в счет
function PersonSheet({ state, account, one, wallet, onDraft, onRemind, onSplit, onChange, onClose }: Props & { one: Debtor<Entry>; wallet?: FinanceItem; onClose: () => void }) {
  const [picking, setPicking] = useState(false);
  const currency = currencyOf(account);
  const owes = one.sum > 0;
  const size = Math.abs(one.sum);
  const who = { who: one.name, ...(one.org ? { whoKind: "org" as const } : {}) };
  const go = (into: boolean, amount = "") => {
    onClose();
    onDraft({ sourceId: into ? (wallet?.id ?? "") : account.id, targetId: into ? account.id : (wallet?.id ?? ""), amount, ...who });
  };
  const tiles = state.items.filter((item) => item.kind === (owes ? "expense" : "income") && !item.archived && !item.system);
  if (picking)
    return (
      <PickSheet
        title={t(owes ? "acc.debts.forgive" : "acc.debts.forgiven")}
        options={tiles}
        value=""
        onPick={(id) => {
          const move = owes ? { sourceId: account.id, targetId: id } : { sourceId: id, targetId: account.id };
          void onChange((current) => withMove(current, { ...move, amount: size, ...who }), t("acc.debts.forgiveDone")).then((ok) => ok && onClose());
        }}
        onClose={() => setPicking(false)}
      />
    );
  const history = [...one.entries].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 20);
  return (
    <BottomSheet title={t("acc.debts.person")} className="op-sheet ac-sheet" onClose={onClose}>
      <div className="ac-scroll" data-scroll>
        <div className="ar-head is-person">
          <Face name={one.name} org={one.org} />
          <span>
            <strong>{one.name}</strong>
            <small>{t(one.sum === 0 ? "acc.debts.even" : owes ? "acc.debts.owesYou" : "acc.debts.youOwe")}</small>
          </span>
          <b className={`db-val is-big ${one.sum < 0 ? "m" : ""}`}>{whole(size, currency)}</b>
        </div>
        <div className="db-hist">
          {history.map((entry) => {
            const into = entry.targetId === account.id;
            const other = state.items.find((item) => item.id === (into ? entry.sourceId : entry.targetId));
            const before = one.entries.filter((row) => row.date < entry.date || (row.date === entry.date && one.entries.indexOf(row) > one.entries.indexOf(entry))).reduce((all, row) => all + (row.targetId === account.id ? row.amount : -row.amount), 0);
            const label = into ? (before < 0 ? "acc.debts.paidBack" : "acc.debts.gave") : before > 0 ? "acc.debts.gotBack" : "acc.debts.took";
            return (
              <p key={entry.id}>
                <span>
                  {t(label)}
                  <small>{[longDay(entry.date), other?.name, entry.note].filter(Boolean).join(" · ")}</small>
                </span>
                <b>{whole(entry.amount, currency)}</b>
              </p>
            );
          })}
        </div>
        <div className="db-two">
          {size > 0 && <button type="button" onClick={() => go(!owes, text(size))}>{t(owes ? "acc.debts.returned" : "acc.debts.repay")}</button>}
          <button type="button" onClick={() => go(owes || size === 0)}>{t(owes || size === 0 ? (size ? "acc.debts.giveMore" : "acc.debts.give") : "acc.debts.takeMore")}</button>
        </div>
        {size > 0 && (
          <div className="st-group ar-acts">
            <Line
              icon={<Sign><Bell /></Sign>}
              label={t("acc.debts.remind")}
              sub={t("acc.debts.remindSub")}
              onClick={() => {
                onClose();
                onRemind({ sourceId: owes ? account.id : (wallet?.id ?? ""), targetId: owes ? (wallet?.id ?? "") : account.id, amount: text(size), ...who });
              }}
            />
            <Line icon={<Sign><Gift /></Sign>} label={t(owes ? "acc.debts.forgive" : "acc.debts.forgiven")} sub={t(owes ? "acc.debts.forgiveSub" : "acc.debts.forgivenSub")} onClick={() => setPicking(true)} />
            <Line icon={<Sign><FolderOutput /></Sign>} label={t("acc.debts.split")} sub={t("acc.debts.splitSub")} onClick={() => { onClose(); onSplit(account, one); }} />
          </div>
        )}
      </div>
    </BottomSheet>
  );
}

// «Кому»: человек или организация счета «Долги», новое имя — сразу из поиска
export function WhoSheet({ state, account, value, into, onPick, onClose }: { state: FinanceState; account: FinanceItem; value?: string; into: boolean; onPick: (who?: { who: string; whoKind?: "org" }) => void; onClose: () => void }) {
  const people = peopleOf(state, account);
  const [org, setOrg] = useState(people.find((one) => one.name === value)?.org ?? false);
  const [find, setFind] = useState("");
  const query = find.trim().toLowerCase().replaceAll("ё", "е");
  const plain = (name: string) => name.toLowerCase().replaceAll("ё", "е");
  const listed = people.filter((one) => (query ? plain(one.name).includes(query) : one.org === org));
  const known = people.some((one) => plain(one.name) === query);
  return (
    <BottomSheet title={t(into ? "acc.whoSheet.title" : "acc.whoSheet.titleFrom")} className="op-sheet ac-sheet" onClose={onClose}>
      <div className="op-seg" role="radiogroup" aria-label={t(into ? "acc.whoSheet.title" : "acc.whoSheet.titleFrom")}>
        {[false, true].map((kind) => (
          <button type="button" key={String(kind)} role="radio" aria-checked={kind === org} className={kind === org ? "is-on" : ""} onClick={() => setOrg(kind)}>
            {t(kind ? "acc.whoSheet.org" : "acc.whoSheet.human")}
          </button>
        ))}
      </div>
      <label className="op-search ac-gap">
        <input value={find} maxLength={60} placeholder={t("acc.whoSheet.find")} aria-label={t("acc.whoSheet.find")} autoComplete="off" onChange={(event) => setFind(event.target.value)} />
      </label>
      <div className="ac-scroll wh" data-scroll>
        {query && !known && (
          <button type="button" className="new" onClick={() => onPick({ who: find.trim(), ...(org ? { whoKind: "org" } : {}) })}>
            <span className="pp" aria-hidden="true">+</span>
            <span className="who">
              <strong>{t("acc.add", { name: find.trim() })}</strong>
              <small>{t(org ? "acc.whoSheet.newOrg" : "acc.whoSheet.newHuman")}</small>
            </span>
          </button>
        )}
        {listed.map((one) => (
          <button type="button" key={one.name} className={one.name === value ? "is-on" : ""} onClick={() => onPick({ who: one.name, ...(one.org ? { whoKind: "org" } : {}) })}>
            <Face name={one.name} org={one.org} />
            <span className="who">
              <strong>{one.name}</strong>
              <small>{t(one.sum > 0 ? "acc.whoSheet.owesYou" : one.sum < 0 ? "acc.whoSheet.youOwe" : "acc.whoSheet.even")}</small>
            </span>
            {one.sum !== 0 && <span className={`db-val ${one.sum < 0 ? "m" : ""}`}>{whole(Math.abs(one.sum), currencyOf(account))}</span>}
          </button>
        ))}
        {value && (
          <button type="button" onClick={() => onPick(undefined)}>
            <span className="pp" aria-hidden="true">–</span>
            <span className="who"><strong>{t("acc.whoSheet.none")}</strong></span>
          </button>
        )}
      </div>
    </BottomSheet>
  );
}
