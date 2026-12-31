import SwiftUI

// Экран счета, как AccountScreen.tsx: кредит и займ, кредитная карта, долги по именам, вклад, вложения.
// Открывается с главной; остальные счета открывают ленту

// Что экран просит у главной: назад, правка счета (nil — нельзя, демо; true — продлить вклад), лента счета,
// окно операции с готовыми полями (row — отметить платеж по графику), окно платежа, напоминание, долг в отдельный счет
struct AccountActions {
    let back: () -> Void
    let edit: ((Item, Bool) -> Void)?
    let feed: (String) -> Void
    let draft: (Entry, InterestPlan?) -> Void
    let pay: (InterestPlan) -> Void
    let remind: (Entry) -> Void
    let split: ((Item, Debtor) -> Void)?
}

extension Debtor: Identifiable { var id: String { whoKey(name) } }

private func today() -> String { Dates.day() }
private func usable(_ book: Book, _ account: Item) -> [Item] {
    book.items.filter { $0.kind == .account && !$0.archived && $0.id != account.id && $0.type != "loan" && $0.currency == account.currency }
}
// Счет для денег: выбранный в условиях или тот, с которого записывали последним
private func walletOf(_ book: Book, _ account: Item, _ id: String?) -> Item? {
    usable(book, account).first { $0.id == id } ?? lastAccount(book, currency: account.currency, except: account.id)
}
private func interestString(_ item: Item, _ key: String) -> String? { item.interest?[key] as? String }
private func interestNumber(_ item: Item, _ key: String) -> Int64? { (item.interest?[key] as? NSNumber)?.int64Value }
// Доля в сотых процента: 1850 → «18,5 %»
private func percentText(_ share: Int64) -> String {
    let part = abs(share % 100)
    let fraction = part == 0 ? "" : "," + (part % 10 == 0 ? String(part / 10) : String(format: "%02lld", part))
    return String(share / 100) + fraction + " %"
}
private func sumText(_ value: Int64) -> String {
    guard value > 0 else { return "" }
    let part = value % 100
    return String(value / 100) + (part == 0 ? "" : "," + (part % 10 == 0 ? String(part / 10) : String(format: "%02lld", part)))
}
// Пусто — ноль, не число — −1
private func sumOf(_ text: String) -> Int64 {
    let clean = text.replacingOccurrences(of: " ", with: "").trimmingCharacters(in: .whitespaces)
    return clean.isEmpty ? 0 : (cents(clean) ?? -1)
}
private func whole(_ value: Int64, _ currency: String) -> String { money(value, currency: currency) }
private func signed(_ value: Int64, _ currency: String) -> String {
    (value > 0 ? "+" : value < 0 ? "−" : "") + whole(abs(value), currency)
}
private func share(_ part: Int64, _ all: Int64) -> String {
    let tenths = (Double(abs(part)) / Double(all == 0 ? 1 : all) * 1000).rounded()
    return (part > 0 ? "+" : part < 0 ? "−" : "") + percentText(Int64(tenths) * 10)
}
private func rateText(_ account: Item) -> String {
    let rate = Double(interestNumber(account, "rate") ?? 0)
    let unit = termText(account, "rateUnit")
    let per = tr(unit == "month" ? "acc.per.month" : unit == "day" ? "acc.per.day" : "acc.per.year")
    return percentText(Int64((rate / (unit == "month" ? 12 : unit == "day" ? 365 : 1)).rounded())) + " " + per
}
private func t(_ key: String, _ pairs: (String, String)...) -> String {
    pairs.reduce(tr(key)) { $0.replacingOccurrences(of: "{{" + $1.0 + "}}", with: $1.1) }
}
private func fullDay(_ date: String) -> String { dayMonth(date, year: true) }
private func shortDay(_ date: String) -> String {
    let months = tr("format.monthsShort").components(separatedBy: ",")
    let month = Int(date.dropFirst(5).prefix(2)) ?? 1
    return String(Int(date.suffix(2)) ?? 1) + " " + (months.indices.contains(month - 1) ? months[month - 1] : "")
}
private func lines(_ parts: String...) -> String { parts.filter { !$0.isEmpty }.joined(separator: "\n") }
// Число без знака валюты: «12 345»
private func bare(_ value: Int64) -> String {
    let rubles = Int64((Double(value) / 100).rounded())
    var digits = String(abs(rubles)), grouped = ""
    while digits.count > 3 {
        grouped = "\u{00A0}" + digits.suffix(3) + grouped
        digits = String(digits.dropLast(3))
    }
    return (rubles < 0 ? "−" : "") + digits + grouped
}
private func clean(_ raw: String) -> String {
    String(raw.filter { $0.isNumber || $0 == "," || $0 == "." }).replacingOccurrences(of: ".", with: ",")
}
// Статья расхода для потери: «Прочее», если она есть; иначе выберет человек
private func lossTiles(_ book: Book) -> [Item] {
    book.items.filter { $0.kind == .expense && !$0.archived && $0.role != "loan-interest" }
}
private func spareTile(_ tiles: [Item]) -> Item? {
    tiles.first { $0.title.range(of: "проч|друг|other|misc", options: [.regularExpression, .caseInsensitive]) != nil }
}

struct AccountScreen: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let actions: AccountActions

    var body: some View {
        screen.foregroundStyle(Ink.fg).background(Ink.surface.ignoresSafeArea())
    }

    @ViewBuilder private var screen: some View {
        let view = termText(account, "view")
        if view == "debts" {
            DebtsScreen(session: session, book: book, account: account, actions: actions)
        } else if view == "credit-card" {
            CardScreen(book: book, account: account, actions: actions)
        } else if account.type == "investment" && termNumber(account, "put") != nil {
            InvestScreen(session: session, book: book, account: account, actions: actions)
        } else if account.type == "loan" {
            CreditScreen(session: session, book: book, account: account, actions: actions)
        } else {
            DepositScreen(session: session, book: book, account: account, actions: actions)
        }
    }
}

// ---------- части экрана ----------

private struct Action {
    let name: String
    let run: () -> Void
}

private struct Fact {
    let key: String
    let value: String
    init(_ key: String, _ value: String) {
        self.key = key
        self.value = value
    }
}

private enum Pane: String, Identifiable {
    case early, lost, end, close
    var id: String { rawValue }
}

private struct Shell<Content: View>: View {
    let account: Item
    let actions: AccountActions
    let buttons: [Action]
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 4) { content() }.padding(.bottom, 12)
            }
            if !buttons.isEmpty { bar }
        }
    }

    private var header: some View {
        HStack(spacing: 4) {
            Button(action: actions.back) { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                .accessibilityLabel(tr("common.back"))
            Text(account.title).font(.title3).lineLimit(1).accessibilityAddTraits(.isHeader)
            Spacer()
            if let edit = actions.edit {
                Button { edit(account, false) } label: { Image(systemName: "pencil").frame(width: 44, height: 44) }
                    .accessibilityLabel(tr("acc.screen.edit"))
            }
        }
        .foregroundStyle(Ink.accentFg).padding(.horizontal, 4).padding(.vertical, 4)
        .background(Ink.accent.ignoresSafeArea(edges: .top))
    }

    private var bar: some View {
        HStack(spacing: 8) {
            ForEach(buttons.indices, id: \.self) { index in
                if index == 0 {
                    Button(action: buttons[index].run) { label(buttons[index].name) }.buttonStyle(.borderedProminent)
                } else {
                    Button(action: buttons[index].run) { label(buttons[index].name) }.buttonStyle(.bordered)
                }
            }
        }.tint(Ink.accent).padding(12)
    }

    private func label(_ name: String) -> some View {
        Text(name).multilineTextAlignment(.center).frame(maxWidth: .infinity, minHeight: 36)
    }
}

private struct Meter: View {
    let share: Double
    let debt: Bool

    var body: some View {
        let part = max(share > 0 ? 0.01 : 0, min(share, 1))
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Ink.surface2)
                Capsule().fill(debt ? Ink.expense : Ink.accent).frame(width: proxy.size.width * part)
            }
        }.frame(height: 8).padding(.top, 10)
    }
}

private struct Hero: View {
    let label: String
    let value: String
    var sub: String? = nil
    var subColor = Ink.fg2
    var share: Double? = nil
    var debt = false
    var left: String? = nil
    var right: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(Ink.fg2)
            Text(value).font(.system(size: 30, weight: .medium)).lineLimit(1).minimumScaleFactor(0.6)
            if let sub { Text(sub).font(.subheadline).foregroundStyle(subColor) }
            if let share { Meter(share: share, debt: debt) }
            if left != nil || right != nil {
                HStack {
                    Text(left ?? "")
                    Spacer()
                    Text(right ?? "")
                }.font(.footnote).foregroundStyle(Ink.fg2).padding(.top, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 18).padding(.vertical, 14)
    }
}

// Ближайший платеж или начисление: заголовок, пояснения и сумма справа
private struct NextCard: View {
    let title: String
    let sum: String
    let lines: [String]

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                ForEach(lines.indices, id: \.self) { Text(lines[$0]).font(.footnote).foregroundStyle(Ink.fg2) }
            }
            Spacer(minLength: 8)
            Text(sum).fontWeight(.medium)
        }
        .padding(14).background(Ink.infoSoft, in: RoundedRectangle(cornerRadius: 16)).padding(.horizontal, 12).padding(.vertical, 4)
    }
}

private struct Card<Content: View>: View {
    @ViewBuilder let content: () -> Content

    var body: some View {
        VStack(spacing: 0) { content() }
            .background(Ink.surface, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Ink.line))
            .padding(.horizontal, 12).padding(.vertical, 4)
    }
}

private struct Line: View {
    let title: String
    var sub: String? = nil
    var value: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        if let action {
            Button(action: action) { row(true) }.buttonStyle(.plain)
        } else {
            row(false)
        }
    }

    private func row(_ link: Bool) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let sub { Text(sub).font(.footnote).foregroundStyle(Ink.fg3) }
            }
            Spacer(minLength: 8)
            if let value { Text(value).multilineTextAlignment(.trailing) }
            if link { Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Ink.fg3) }
        }
        .padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 48).contentShape(Rectangle())
    }
}

private struct Caption: View {
    let text: String
    var body: some View {
        Text(text).font(.footnote.weight(.medium)).foregroundStyle(Ink.fg2).padding(.horizontal, 18).padding(.top, 12)
    }
}

private struct Facts: View {
    let rows: [Fact]

    var body: some View {
        if !rows.isEmpty {
            Card {
                ForEach(rows.indices, id: \.self) { index in
                    HStack(alignment: .top) {
                        Text(rows[index].key).foregroundStyle(Ink.fg2)
                        Spacer(minLength: 8)
                        Text(rows[index].value).multilineTextAlignment(.trailing)
                    }.padding(.horizontal, 14).padding(.vertical, 10)
                }
            }
        }
    }
}

private struct AllOps: View {
    let account: Item
    let actions: AccountActions
    var body: some View {
        Line(title: tr("acc.screen.allOps"), sub: tr("acc.screen.allOpsSub")) { actions.feed(account.id) }
    }
}

// Вариант в окне: заголовок, пояснение, выбран — с отметкой
private struct Choice: View {
    let title: String
    let sub: String
    let on: Bool
    let pick: () -> Void

    var body: some View {
        Button(action: pick) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(on ? Ink.accent : Ink.fg3)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    Text(sub).font(.footnote).foregroundStyle(Ink.fg2)
                }
                Spacer(minLength: 0)
            }
            .padding(12).background(RoundedRectangle(cornerRadius: 12).stroke(on ? Ink.accent : Ink.line)).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
}

// Сумма в окне: подпись слева, поле справа
private struct SumField: View {
    let label: String
    let sub: String?
    let value: String
    let sign: String
    let change: (String) -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                if let sub { Text(sub).font(.footnote).foregroundStyle(Ink.fg3) }
            }
            Spacer(minLength: 8)
            TextField("0", text: Binding(get: { value }, set: { change(clean($0)) }))
                .keyboardType(.decimalPad).multilineTextAlignment(.trailing).frame(width: 130)
                .textFieldStyle(.roundedBorder).accessibilityLabel(label)
            Text(sign)
        }.frame(minHeight: 56)
    }
}

private struct SheetButtons: View {
    let label: String
    var cancel = tr("common.cancel")
    let close: () -> Void
    let save: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Button(action: close) { Text(cancel).frame(maxWidth: .infinity, minHeight: 36) }.buttonStyle(.bordered)
            Button(action: save) { Text(label).frame(maxWidth: .infinity, minHeight: 36) }.buttonStyle(.borderedProminent)
        }.tint(Ink.accent).padding(.top, 8)
    }
}

// Окно поверх экрана счета; пока сохраняется — не закрывается
private struct SheetBox<Content: View>: View {
    @ObservedObject var session: MobileSession
    @ViewBuilder let content: () -> Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) { content() }.padding()
        }
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(session.busy)
        .modifier(SessionStatus(session: session))
    }
}

// Выбор статьи или счета: строка — название, у выбранной галочка
private struct Picks: View {
    let title: String
    let options: [Item]
    let value: String?
    let pick: (Item) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.title3).padding(.bottom, 6)
            ForEach(options) { option in
                Button { pick(option) } label: {
                    HStack {
                        Text(option.title)
                        Spacer()
                        if option.id == value { Image(systemName: "checkmark").foregroundStyle(Ink.accent) }
                    }.frame(minHeight: 48).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }
    }
}

// ---------- кредит и займ ----------

private struct CreditInfo {
    let lent: Bool
    let plan: AccountPlan?
    let left: Int64
    let all: Int64
    let row: InterestPlan?
    let wallet: Item?
    let scheduled: Bool
    let method: String?
    let coming: [PayRow]
    let past: [PayRow]
    var last: PayRow? { coming.last }
    // Платеж меньше процентов: долг не кончится, срок и переплату не показать
    var ends: Bool { last?.left == 0 }
    var annuity: Bool { method == "annuity" || method == "diff" }

    init(_ book: Book, _ account: Item) {
        let lent = isLent(account)
        let plan = planOf(book, account)
        let left = max((lent ? 1 : -1) * balanceOn(book, account), 0)
        self.lent = lent
        self.plan = plan
        self.left = left
        all = max(termNumber(account, "sum") ?? left, left)
        row = interestPlan(book, account)
        wallet = walletOf(book, account, interestString(account, "payFromId"))
        scheduled = isScheduled(termsOf(account))
        method = termText(account, "method")
        coming = plan.map { Array($0.rows.dropFirst($0.passed)) } ?? []
        past = plan.map { Array($0.rows.prefix($0.passed)) } ?? []
    }
}

private struct CreditScreen: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let actions: AccountActions
    @State private var pane: Pane?
    @State private var schedule = false

    private func sum(_ value: Int64) -> String { whole(value, account.currency) }

    var body: some View {
        let info = CreditInfo(book, account)
        if schedule, let plan = info.plan {
            SchedulePage(plan: plan, saving: false, currency: account.currency) { schedule = false }
        } else {
            Shell(account: account, actions: actions, buttons: buttons(info)) { content(info) }
                .sheet(item: $pane) { current in sheet(current, info) }
        }
    }

    @ViewBuilder private func sheet(_ current: Pane, _ info: CreditInfo) -> some View {
        if current == .early, let plan = info.plan {
            EarlySheet(session: session, book: book, account: account, plan: plan, wallet: info.wallet) { pane = nil }
        } else if current == .lost {
            LostSheet(session: session, book: book, account: account, sum: info.left, close: { pane = nil }, done: actions.back)
        }
    }

    private func transfer(_ info: CreditInfo) {
        let wallet = info.wallet?.id ?? ""
        let entry = info.lent ? Entry(sourceId: account.id, targetId: wallet, amount: 0, date: today())
            : Entry(sourceId: wallet, targetId: account.id, amount: 0, date: today())
        actions.draft(entry, nil)
    }

    private func buttons(_ info: CreditInfo) -> [Action] {
        var list: [Action] = []
        if info.left > 0, info.scheduled, var row = info.row {
            row.payer = row.payer ?? info.wallet
            let paid = row
            list.append(Action(name: tr(info.lent ? "acc.screen.came" : "acc.screen.pay")) { actions.pay(paid) })
        }
        if info.left > 0 {
            let key = info.lent ? "acc.screen.cameEarly" : info.annuity ? "acc.screen.early" : "acc.screen.payPart"
            list.append(Action(name: tr(key)) {
                if info.scheduled && info.annuity { pane = .early } else { transfer(info) }
            })
        }
        return list
    }

    private func facts(_ info: CreditInfo) -> [Fact] {
        var rows: [Fact] = []
        if let who = termText(account, "who") { rows.append(Fact(tr(info.lent ? "acc.screen.whoOwes" : "acc.screen.whoLent"), who)) }
        if (interestNumber(account, "rate") ?? 0) > 0 { rows.append(Fact(tr("acc.screen.rate"), rateText(account))) }
        if info.scheduled && info.left > 0 && info.ends, let plan = info.plan, let last = info.last {
            if plan.rows.count > 1 {
                rows.append(Fact(tr("acc.screen.paysLeft"), t("acc.ofCount", ("left", String(info.coming.count)), ("all", String(plan.rows.count)))))
            }
            rows.append(Fact(tr("acc.screen.closes"), fullDay(last.date)))
        }
        let got = totalOf(info.past, "interest")
        let will = info.scheduled && info.ends ? totalOf(info.coming, "interest") : 0
        if got > 0 { rows.append(Fact(tr(info.lent ? "acc.screen.gotInterest" : "acc.screen.paidInterest"), sum(got))) }
        if will > 0 && info.left > 0 { rows.append(Fact(tr(info.lent ? "acc.screen.willInterest" : "acc.screen.leftInterest"), sum(will))) }
        return rows
    }

    private func hero(_ info: CreditInfo) -> Hero {
        let passed = info.plan?.passed ?? 0, count = info.plan?.rows.count ?? 0
        let bullet = info.method == "interest" && passed > 0
        let share = bullet ? Double(passed) / Double(max(count, 1)) : info.all > 0 ? Double(info.all - info.left) / Double(info.all) : 1
        let left: String
        if info.left == 0 { left = tr("acc.screen.done") }
        else if bullet { left = t("acc.screen.passed", ("done", String(passed)), ("all", String(count))) }
        else { left = t(info.lent ? "acc.screen.returned" : "acc.screen.paid", ("sum", sum(info.all - info.left))) }
        let right: String
        if bullet, let last = info.last { right = t("acc.screen.till", ("date", fullDay(last.date))) }
        else { right = t("acc.screen.of", ("sum", sum(info.all))) }
        return Hero(label: tr(info.lent ? "acc.screen.owedToYou" : "acc.screen.leftToPay"), value: sum(info.left), share: share,
                    left: left, right: right)
    }

    private func next(_ row: InterestPlan, _ info: CreditInfo) -> NextCard {
        var lines: [String] = []
        if row.interest > 0 {
            lines.append(row.principal > 0 ? t("acc.screen.parts", ("interest", sum(row.interest)), ("principal", sum(row.principal)))
                         : tr(info.scheduled ? "acc.screen.onlyInterest" : "acc.growsDebt"))
        }
        lines.append(whenText(row, into: info.lent))
        return NextCard(title: t(info.lent ? "acc.screen.waitOn" : "acc.screen.payOn", ("date", dayMonth(row.date))),
                        sum: sum(row.payment ?? row.interest), lines: lines)
    }

    @ViewBuilder private func content(_ info: CreditInfo) -> some View {
        hero(info)
        if info.left > 0, let row = info.row { next(row, info) }
        Facts(rows: facts(info))
        Card {
            if let plan = info.plan, info.scheduled, info.left > 0, plan.rows.count > 1 {
                Line(title: tr("acc.schedule.title"), sub: tr(info.lent ? "acc.screen.scheduleLentSub" : "acc.screen.scheduleSub")) {
                    schedule = true
                }
            }
            AllOps(account: account, actions: actions)
            if info.lent && info.left > 0 { Line(title: tr("acc.screen.lost"), sub: tr("acc.screen.lostSub")) { pane = .lost } }
        }
    }
}

private func whenText(_ row: InterestPlan, into: Bool) -> String {
    if row.mode == "reminder" { return tr(row.date < today() ? "acc.screen.late" : "acc.screen.manual") }
    let to = row.payer ?? row.payout ?? row.account
    return t(into ? "acc.screen.autoTo" : "acc.screen.auto", ("name", to.title))
}

// Сумма сверх платежа: меньше срок или меньше платеж, сразу с экономией
private struct EarlySheet: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let plan: AccountPlan
    let wallet: Item?
    let close: () -> Void
    @State private var text = ""
    @State private var pick = "shorter"
    @State private var error = false
    @State private var id = UUID().uuidString.lowercased()

    private var lent: Bool { isLent(account) }
    private var extra: Int64 { max(sumOf(text), 0) }
    private var was: Int64 { interestNumber(account, "payment") ?? 0 }
    private func sum(_ value: Int64) -> String { whole(value, account.currency) }
    private func gain(_ value: Int64) -> String { value > 0 ? t(lent ? "acc.early.earn" : "acc.early.save", ("sum", sum(value))) : "" }

    private var made: Prepaid? {
        guard extra > 0, extra < plan.left, let rule = ruleOf(account) else { return nil }
        return prepay(account, book.entries, rule, termsOf(account), side: sideOf(account), extra: extra, date: today())
    }

    var body: some View {
        let made = self.made
        SheetBox(session: session) {
            Text(tr("acc.early.title")).font(.title3)
            SumField(label: tr("acc.early.sum"), sub: wallet.map { t(lent ? "acc.early.to" : "acc.early.from", ("name", $0.title)) },
                     value: text, sign: sign(account.currency)) { text = $0; error = false }
            if let made { choices(made) }
            Text(tr(plan.left > 0 && extra == plan.left ? "acc.early.all" : "acc.early.hint")).font(.footnote).foregroundStyle(Ink.fg2)
            if error { Text(t("acc.error.sum", ("max", sum(plan.left)))).font(.footnote).foregroundStyle(Ink.expenseInk) }
            SheetButtons(label: tr("plans.record"), close: close, save: save)
        }
    }

    @ViewBuilder private func choices(_ made: Prepaid) -> some View {
        let shorter = t("acc.early.shorterSub", ("payment", sum(was)), ("date", fullDay(made.until ?? today())))
        Choice(title: tr("acc.early.shorter"), sub: lines(shorter, gain(made.shorterSaved)), on: pick == "shorter") { pick = "shorter" }
        // Срока нет — уменьшать платеж не от чего
        if interestString(account, "until") != nil {
            let lighter = t("acc.early.lighterSub", ("payment", sum(made.payment)), ("was", sum(was)),
                            ("date", fullDay(made.lighter.last?.date ?? today())))
            Choice(title: tr("acc.early.lighter"), sub: lines(lighter, gain(made.lighterSaved)), on: pick == "lighter") { pick = "lighter" }
        }
    }

    private func save() {
        guard let wallet, sumOf(text) >= 0, (1...maxCents).contains(extra), extra <= plan.left else {
            error = true
            return
        }
        let debt = sideOf(account) == "debt"
        let entry = Entry(sourceId: debt ? wallet.id : account.id, targetId: debt ? account.id : wallet.id, amount: extra, date: today(), id: id)
        session.prepaid(account, entry, payment: pick == "lighter" ? made?.payment : nil, done: close)
    }
}

// Деньги не вернут: остаток — расход, счет — в архив
private struct LostSheet: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let sum: Int64
    let close: () -> Void
    let done: () -> Void
    @State private var tile: Item?
    @State private var picking = false
    @State private var id = UUID().uuidString.lowercased()

    var body: some View {
        let tiles = lossTiles(book)
        let chosen = tile ?? spareTile(tiles)
        SheetBox(session: session) {
            if picking {
                Picks(title: tr("acc.lostSheet.tile"), options: tiles, value: chosen?.id) { tile = $0; picking = false }
            } else {
                Text(tr("acc.lostSheet.title")).font(.title3)
                Text(t("acc.lostSheet.text", ("sum", whole(sum, account.currency)))).foregroundStyle(Ink.fg2)
                Line(title: tr("acc.lostSheet.tile"), value: chosen?.title ?? tr("acc.notSet")) { picking = true }
                SheetButtons(label: tr("plans.record"), close: close) {
                    guard let chosen else {
                        picking = true
                        return
                    }
                    session.writeOff(account, tile: chosen.id, sum: sum, id: id) { close(); done() }
                }
            }
        }
    }
}

// ---------- график ----------

// Экран «График платежей» или «График начислений»: сверху ближайший платеж, сколько осталось и когда закроется
private struct SchedulePage: View {
    let plan: AccountPlan
    let saving: Bool
    let currency: String
    let back: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Button(action: back) { Image(systemName: "chevron.left").frame(width: 44, height: 44) }.accessibilityLabel(tr("common.back"))
                Text(tr(saving ? "acc.schedule.accruals" : "acc.schedule.title")).font(.title3).accessibilityAddTraits(.isHeader)
                Spacer()
            }
            .foregroundStyle(Ink.accentFg).padding(4).background(Ink.accent.ignoresSafeArea(edges: .top))
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    summary
                    if !saving && plan.rows.count > 1 { PayChart(rows: plan.rows, passed: plan.passed) }
                    PayTable(rows: plan.rows, passed: plan.passed, saving: saving)
                }.padding(12)
            }
        }
    }

    @ViewBuilder private var summary: some View {
        let rows = plan.rows
        if let last = rows.last {
            let next = plan.passed < rows.count ? rows[plan.passed] : last
            HStack(alignment: .top) {
                cell(tr(saving ? "acc.schedule.interest" : "acc.schedule.pay"), whole(next.pay, currency))
                cell(tr("acc.schedule.rest"), t("acc.ofCount", ("left", String(rows.count - plan.passed)), ("all", String(rows.count))))
                cell(tr(saving ? "acc.schedule.ends" : "acc.schedule.closes"), shortDay(last.date) + " " + last.date.prefix(4))
            }
        }
    }

    private func cell(_ name: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(name).font(.caption).foregroundStyle(Ink.fg2)
            Text(value).fontWeight(.medium)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

// Столбик — платеж: снизу долг, сверху проценты. Прошлые бледнее
private struct PayChart: View {
    let rows: [PayRow]
    let passed: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(tr("acc.chart.title")).fontWeight(.medium).padding(.top, 16)
            HStack(spacing: 12) {
                Text("■ " + tr("acc.chart.interest")).foregroundStyle(Ink.account)
                Text("■ " + tr("acc.chart.debt")).foregroundStyle(Ink.accent)
            }.font(.caption)
            Canvas { context, size in draw(context, size) }
                .frame(height: 90).padding(.top, 6)
                .accessibilityElement().accessibilityLabel(tr("acc.chart.label"))
        }
    }

    private func draw(_ context: GraphicsContext, _ size: CGSize) {
        let top = Double(max(rows.map(\.pay).max() ?? 1, 1))
        let slot = size.width / CGFloat(rows.count)
        let gap: CGFloat = slot > 5 ? 2 : slot * 0.3
        for (index, row) in rows.enumerated() {
            let alpha = index < passed ? 0.36 : 1
            let debt = CGFloat(Double(row.principal) / top) * size.height
            let interest = CGFloat(Double(row.interest) / top) * size.height
            let x = CGFloat(index) * slot + gap / 2
            context.fill(Path(CGRect(x: x, y: size.height - debt, width: slot - gap, height: debt)), with: .color(Ink.accent.opacity(alpha)))
            context.fill(Path(CGRect(x: x, y: size.height - debt - interest, width: slot - gap, height: interest)),
                         with: .color(Ink.account.opacity(alpha)))
        }
    }
}

// Дата, платеж, проценты, в долг и остаток; у вклада — дата, проценты и сколько на вкладе
private struct PayTable: View {
    let rows: [PayRow]
    let passed: Int
    let saving: Bool

    private var heads: [String] {
        saving ? ["acc.schedule.date", "acc.schedule.interest", "acc.schedule.onDeposit"]
            : ["acc.schedule.date", "acc.schedule.pay", "acc.schedule.interest", "acc.schedule.principal", "acc.schedule.left"]
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                ForEach(heads, id: \.self) { Text(tr($0)).frame(maxWidth: .infinity, alignment: .leading) }
            }.font(.caption).foregroundStyle(Ink.fg2).padding(.vertical, 6)
            ForEach(rows.indices, id: \.self) { index in line(index) }
        }.padding(.top, 12)
    }

    @ViewBuilder private func line(_ index: Int) -> some View {
        let row = rows[index]
        let year = String(row.date.prefix(4))
        if index == 0 || !rows[index - 1].date.hasPrefix(year) {
            Text(year).font(.caption).foregroundStyle(Ink.fg3).padding(.top, 8)
        }
        let cells = saving ? [row.interest, row.left] : [row.pay, row.interest, row.principal, row.left]
        HStack(spacing: 4) {
            Text(shortDay(row.date)).frame(maxWidth: .infinity, alignment: .leading)
            ForEach(cells.indices, id: \.self) { Text(bare(cells[$0])).frame(maxWidth: .infinity, alignment: .leading) }
        }
        .font(.footnote.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.7)
        .foregroundStyle(index < passed ? Ink.fg3 : Ink.fg).padding(.vertical, 5)
        .background(index == passed ? Ink.accentSoft : Color.clear)
    }
}

// ---------- кредитная карта ----------

private struct CardInfo {
    let limit: Int64
    let grace: Int?
    let minShare: Int?
    let cardRate: Int?
    let balance: Int64
    let debt: Int64
    let row: InterestPlan?
    let until: String?
    let due: Int64
    let low: Int64
    let month: Int64
    let wallet: Item?

    init(_ book: Book, _ account: Item) {
        let today = Dates.day()
        let grace = termNumber(account, "grace").map { Int($0) }
        let monthStart = termNumber(account, "monthStart").map { Int($0) } ?? 1
        let minShare = termNumber(account, "minShare").map { Int($0) }
        let cardRate = termNumber(account, "cardRate").map { Int($0) }
        let balance = balanceOn(book, account)
        let debt = max(-balance, 0)
        let row = interestPlan(book, account)
        let until = row?.date ?? (account.interest == nil ? graceEnd(grace, monthStart: monthStart, today: today) : nil)
        var due: Int64 = 0
        if let until, grace != nil { due = cardDue(account, book.entries, monthStart: monthStart, date: until, today: today) }
        var month: Int64 = 0
        if let cardRate, cardRate > 0, debt > 0 {
            month = interestFor(account.id, opening: -debt, [], rate: cardRate, side: "debt", from: today, to: addDays(today, 30))
        }
        limit = termNumber(account, "limit") ?? 0
        self.grace = grace
        self.minShare = minShare
        self.cardRate = cardRate
        self.balance = balance
        self.debt = debt
        self.row = row
        self.until = until
        self.due = due
        low = minShare.map { min(minPayment(debt, $0), debt) } ?? 0
        self.month = month
        wallet = walletOf(book, account, interestString(account, "payFromId"))
    }
}

private struct CardScreen: View {
    let book: Book
    let account: Item
    let actions: AccountActions

    private func sum(_ value: Int64) -> String { whole(value, account.currency) }

    var body: some View {
        let info = CardInfo(book, account)
        Shell(account: account, actions: actions, buttons: buttons(info)) { content(info) }
    }

    private func buttons(_ info: CardInfo) -> [Action] {
        var list: [Action] = []
        if info.debt > 0 {
            let entry = Entry(sourceId: info.wallet?.id ?? "", targetId: account.id, amount: info.due > 0 ? info.due : info.debt, date: today())
            list.append(Action(name: tr("acc.screen.payOff")) { actions.draft(entry, info.row) })
        }
        list.append(Action(name: tr("acc.screen.allOps")) { actions.feed(account.id) })
        return list
    }

    private func facts(_ info: CardInfo) -> [Fact] {
        var rows: [Fact] = []
        if let grace = info.grace { rows.append(Fact(tr("acc.card.grace"), plural("acc.card.graceDays", grace))) }
        if let rate = info.cardRate, rate > 0 { rows.append(Fact(tr("acc.screen.rate"), t("acc.card.rateYear", ("rate", percentText(Int64(rate)))))) }
        if interestString(account, "payFromId") != nil, let wallet = info.wallet { rows.append(Fact(tr("acc.payFrom"), wallet.title)) }
        return rows
    }

    private func minSub(_ info: CardInfo, _ share: Int) -> String {
        if let row = info.row { return t("acc.card.minSub", ("date", dayMonth(row.date)), ("share", percentText(Int64(share)))) }
        return t("acc.card.minSubNoDay", ("share", percentText(Int64(share))))
    }

    private func dueLines(_ until: String) -> [String] {
        let put = t("acc.card.putTill", ("date", dayMonth(until)))
        return until >= today() ? [put, plural("acc.card.daysLeft", daysBetween(today(), until))] : [put]
    }

    @ViewBuilder private func content(_ info: CardInfo) -> some View {
        Hero(label: tr("acc.card.free"), value: sum(cardFree(info.limit, info.balance)), share: usedShare(max(info.limit, 1), info.balance),
             debt: true, left: info.debt > 0 ? t("acc.card.debtNow", ("sum", sum(info.debt))) : tr("acc.card.noDebt"),
             right: t("acc.card.limitOf", ("sum", sum(info.limit))))
        if info.due > 0, let until = info.until { NextCard(title: tr("acc.card.noInterest"), sum: sum(info.due), lines: dueLines(until)) }
        if info.debt > 0 && (info.low > 0 || info.month > 0) {
            Card {
                if info.low > 0, let share = info.minShare { Line(title: tr("acc.card.min"), sub: minSub(info, share), value: sum(info.low)) }
                if info.month > 0 { Line(title: tr("acc.card.ifNot"), sub: tr("acc.card.ifNotSub"), value: sum(info.month)) }
            }
        }
        Facts(rows: facts(info))
    }
}

// ---------- вклад ----------

private struct DepositInfo {
    let until: String?
    let balance: Int64
    let ended: Bool
    let plan: AccountPlan?
    let row: InterestPlan?
    let coming: [PayRow]
    let inside: Bool
    let earned: Int64
    let will: Int64
    let start: String?
    let elapsed: Double?

    init(_ book: Book, _ account: Item) {
        let today = Dates.day()
        let until = interestString(account, "until")
        let balance = balanceOn(book, account)
        let plan = planOf(book, account)
        let past = plan.map { Array($0.rows.prefix($0.passed)) } ?? []
        let inside = interestString(account, "payoutId") == nil
        let start = termText(account, "start")
        self.until = until
        self.balance = balance
        self.plan = plan
        self.inside = inside
        self.start = start
        ended = until != nil && until! <= today && balance > 0
        row = interestPlan(book, account)
        coming = plan.map { Array($0.rows.dropFirst($0.passed)) } ?? []
        earned = inside ? min(totalOf(past, "interest"), max(balance, 0)) : 0
        will = totalOf(coming, "interest")
        if let start, let until {
            elapsed = min(max(Double(daysBetween(start, today)) / Double(max(daysBetween(start, until), 1)), 0), 1)
        } else { elapsed = nil }
    }
}

private struct DepositScreen: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let actions: AccountActions
    @State private var pane: Pane?
    @State private var schedule = false
    @State private var walletId: String?
    @State private var shown = false
    // После закрытия окна: «Продлить» открывает карточку счета, когда окно уже ушло
    @State private var after: (() -> Void)?

    private func sum(_ value: Int64) -> String { whole(value, account.currency) }

    var body: some View {
        let info = DepositInfo(book, account)
        let wallet = walletOf(book, account, walletId ?? interestString(account, "payoutId"))
        if schedule, let plan = info.plan {
            SchedulePage(plan: plan, saving: true, currency: account.currency) { schedule = false }
        } else {
            Shell(account: account, actions: actions, buttons: buttons(info, wallet)) { content(info) }
                .sheet(item: $pane, onDismiss: { after?(); after = nil }) { current in sheet(current, info, wallet) }
                .onAppear {
                    // Вклад закончился: сразу спросить, что делать с деньгами
                    if info.ended && !shown {
                        shown = true
                        pane = .end
                    }
                }
        }
    }

    @ViewBuilder private func sheet(_ current: Pane, _ info: DepositInfo, _ wallet: Item?) -> some View {
        if current == .end {
            EndSheet(session: session, book: book, account: account, balance: info.balance, earned: info.earned, wallet: wallet,
                     actions: actions, choose: { walletId = $0 }, close: { pane = nil }) { action in
                after = action
                pane = nil
            }
        } else if current == .close, let wallet {
            CloseSheet(session: session, book: book, account: account, balance: info.balance, wallet: wallet, close: { pane = nil },
                       done: actions.back)
        }
    }

    private func buttons(_ info: DepositInfo, _ wallet: Item?) -> [Action] {
        if info.ended { return [Action(name: tr("acc.screen.ended")) { pane = .end }] }
        let top = Action(name: tr("acc.screen.topUp")) {
            actions.draft(Entry(sourceId: wallet?.id ?? "", targetId: account.id, amount: 0, date: today()), nil)
        }
        if info.until != nil && info.balance > 0 { return [top, Action(name: tr("acc.screen.closeEarly")) { pane = .close }] }
        return [top, Action(name: tr("acc.screen.withdraw")) {
            actions.draft(Entry(sourceId: account.id, targetId: wallet?.id ?? "", amount: 0, date: today()), nil)
        }]
    }

    private func facts(_ info: DepositInfo) -> [Fact] {
        var rows: [Fact] = []
        if account.interest != nil { rows.append(Fact(tr("acc.screen.rate"), rateText(account))) }
        if info.until != nil && info.will > 0 {
            rows.append(Fact(tr("acc.deposit.left"), sum(info.will)))
            rows.append(Fact(tr("acc.deposit.takeEnd"), sum(info.balance + (info.inside ? info.will : 0))))
        } else if info.until == nil && !info.coming.isEmpty {
            rows.append(Fact(tr("acc.deposit.year"), sum(totalOf(Array(info.coming.prefix(12)), "interest"))))
        }
        return rows
    }

    private func nextLine(_ row: InterestPlan, _ info: DepositInfo) -> String {
        if row.mode == "reminder" { return tr("acc.deposit.willRemind") }
        if info.inside { return tr("acc.deposit.grows") }
        return t("acc.deposit.goes", ("name", row.payout?.title ?? ""))
    }

    private func hero(_ info: DepositInfo) -> Hero {
        var left: String?
        if let start = info.start, info.until != nil { left = fullDay(start) }
        return Hero(label: tr("acc.deposit.on"), value: sum(info.balance),
                    sub: info.earned > 0 ? t("acc.deposit.earned", ("sum", sum(info.earned))) : nil, share: info.elapsed,
                    left: left, right: info.until.map { t("acc.screen.till", ("date", fullDay($0))) })
    }

    @ViewBuilder private func content(_ info: DepositInfo) -> some View {
        hero(info)
        if let row = info.row, !info.ended, row.interest > 0 {
            NextCard(title: t("acc.deposit.next", ("date", dayMonth(row.date))), sum: "+" + sum(row.interest), lines: [nextLine(row, info)])
        }
        Facts(rows: facts(info))
        Card {
            if let plan = info.plan, plan.rows.count > 13 {
                Line(title: tr("acc.schedule.accruals"), sub: tr("acc.screen.accrualsSub")) { schedule = true }
            }
            AllOps(account: account, actions: actions)
        }
        if let plan = info.plan, !plan.rows.isEmpty, plan.rows.count <= 13 {
            PayTable(rows: plan.rows, passed: plan.passed, saving: true).padding(.horizontal, 12)
        }
    }
}

// Вклад закончился: перевести на счет, продлить или оставить без процентов
private struct EndSheet: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let balance: Int64
    let earned: Int64
    let wallet: Item?
    let actions: AccountActions
    let choose: (String) -> Void
    let close: () -> Void
    let then: (@escaping () -> Void) -> Void
    @State private var pick: String?
    @State private var picking = false

    var body: some View {
        let chosen = pick ?? (wallet != nil ? "move" : "extend")
        SheetBox(session: session) {
            if picking {
                Picks(title: tr("acc.end.move"), options: usable(book, account), value: wallet?.id) { choose($0.id); picking = false }
            } else {
                Text(tr("acc.end.title")).font(.title3)
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(account.title)
                        if earned > 0 { Text(t("acc.end.inner", ("sum", whole(earned, account.currency)))).font(.footnote).foregroundStyle(Ink.fg3) }
                    }
                    Spacer()
                    Text(whole(balance, account.currency)).fontWeight(.medium)
                }
                options(chosen)
                SheetButtons(label: tr("common.done"), cancel: tr("acc.end.later"), close: close) { save(chosen) }
            }
        }
    }

    @ViewBuilder private func options(_ chosen: String) -> some View {
        if let wallet {
            Choice(title: tr("acc.end.move"), sub: t("acc.end.moveSub", ("name", wallet.title)), on: chosen == "move") { pick = "move" }
        }
        if actions.edit != nil { Choice(title: tr("acc.end.extend"), sub: tr("acc.end.extendSub"), on: chosen == "extend") { pick = "extend" } }
        Choice(title: tr("acc.end.keep"), sub: tr("acc.end.keepSub"), on: chosen == "keep") { pick = "keep" }
        if chosen == "move" && usable(book, account).count > 1 { Button(tr("acc.pay.other")) { picking = true }.frame(minHeight: 44) }
    }

    private func save(_ chosen: String) {
        switch chosen {
        case "extend":
            let item = extended(book, account)
            then { actions.edit?(item, true) }
        case "move":
            if let wallet { session.closeAccount(account, to: wallet) { close(); actions.back() } }
        default:
            session.dropInterest(account) { close(); actions.back() }
        }
    }
}

// Вклад на новый срок: карточка с сегодняшней датой и нынешней суммой
private func extended(_ book: Book, _ account: Item) -> Item {
    let today = Dates.day()
    var copy = account
    var terms = account.terms ?? [:]
    terms["start"] = today
    terms["sum"] = NSNumber(value: balanceOn(book, account, today))
    copy.terms = terms
    if var interest = account.interest {
        interest.removeValue(forKey: "last")
        interest["since"] = today
        copy.interest = interest
    }
    return copy
}

// Закрыли раньше срока: банк вернул меньше, чем на вкладе
private struct CloseSheet: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let balance: Int64
    let wallet: Item
    let close: () -> Void
    let done: () -> Void
    @State private var typed: String?
    @State private var tile: Item?
    @State private var picking = false
    @State private var error: String?
    @State private var id = UUID().uuidString.lowercased()

    private var text: String { typed ?? sumText(balance) }

    var body: some View {
        let tiles = lossTiles(book)
        let chosen = tile ?? spareTile(tiles)
        let back = sumOf(text)
        let lost = balance - back
        SheetBox(session: session) {
            if picking {
                Picks(title: tr("acc.close.tile"), options: tiles, value: chosen?.id) { tile = $0; picking = false }
            } else {
                form(back, lost, chosen)
            }
        }
    }

    @ViewBuilder private func form(_ back: Int64, _ lost: Int64, _ chosen: Item?) -> some View {
        let currency = account.currency
        Text(tr("acc.close.title")).font(.title3)
        SumField(label: tr("acc.close.back"), sub: t("acc.close.to", ("name", wallet.title)), value: text, sign: sign(currency)) {
            typed = $0
            error = nil
        }
        Facts(rows: [Fact(tr("acc.close.now"), whole(balance, currency)), Fact(tr("acc.close.lost"), whole(max(lost, 0), currency))])
        if lost > 0 { Line(title: tr("acc.close.tile"), value: chosen?.title ?? tr("acc.notSet")) { picking = true } }
        Text(t(lost > 0 ? "acc.close.note" : "acc.close.noteEven", ("sum", whole(max(back, 0), currency)))).font(.footnote).foregroundStyle(Ink.fg2)
        if let error { Text(error).font(.footnote).foregroundStyle(Ink.expenseInk) }
        SheetButtons(label: tr("acc.close.save"), close: close) { save(back, lost, chosen) }
    }

    private func save(_ back: Int64, _ lost: Int64, _ chosen: Item?) {
        if lost < 0 {
            error = tr("acc.close.over")
            return
        }
        if !(1...maxCents).contains(back) {
            error = t("acc.error.sum", ("max", whole(balance, account.currency)))
            return
        }
        if lost > 0 && chosen == nil {
            picking = true
            return
        }
        session.closeEarly(account, to: wallet, tile: chosen?.id, lost: lost, id: id) { close(); done() }
    }
}

// ---------- вложения ----------

private struct InvestInfo {
    let now: Int64
    let put: Int64
    let papers: [Paper]
    let cash: Int64
    let wallet: Item?
    let pays: Item
    let got: Int64
    let row: InterestPlan?
    let source: Item?
    let year: [ValuePoint]
    var profit: Int64 { now - put }

    init(_ book: Book, _ account: Item) {
        let now = balanceOn(book, account)
        let papers = papersOf(account)
        self.now = now
        self.papers = papers
        put = putOf(book, account, today())
        cash = papers.isEmpty ? 0 : now - papers.reduce(Int64(0)) { $0 + $1.now }
        wallet = lastAccount(book, currency: account.currency, except: account.id)
        pays = usable(book, account).first { $0.id == termText(account, "dividendsId") } ?? account
        got = dividendsOf(book, account)
        row = interestPlan(book, account)
        let incomes = book.active.filter { $0.kind == .income && $0.role != "growth" }
        source = incomes.first { $0.title.range(of: "дивид|купон|divid|coupon", options: [.regularExpression, .caseInsensitive]) != nil }
            ?? incomes.first { $0.role == "interest" } ?? incomes.first
        year = valueYear(book, account)
    }
}

private struct InvestScreen: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let actions: AccountActions
    @State private var updating = false

    private func sum(_ value: Int64) -> String { whole(value, account.currency) }

    var body: some View {
        let info = InvestInfo(book, account)
        Shell(account: account, actions: actions, buttons: buttons(info)) { content(info) }
            .sheet(isPresented: $updating) { ValueSheet(session: session, account: account, now: info.now) { updating = false } }
    }

    private func buttons(_ info: InvestInfo) -> [Action] {
        [Action(name: tr("acc.invest.update")) { updating = true },
         Action(name: tr("acc.screen.topUp")) {
             actions.draft(Entry(sourceId: info.wallet?.id ?? "", targetId: account.id, amount: 0, date: today()), nil)
         }]
    }

    private func hero(_ info: InvestInfo) -> Hero {
        let currency = account.currency
        let sub = info.put > 0
            ? t("acc.invest.toSum", ("profit", signed(info.profit, currency)), ("put", sum(info.put)), ("share", share(info.profit, info.put)))
            : nil
        return Hero(label: tr("acc.invest.worth"), value: sum(info.now), sub: sub, subColor: info.profit > 0 ? Ink.positiveInk : Ink.fg2)
    }

    private func paperValue(_ paper: Paper) -> String {
        sum(paper.now) + (paper.put > 0 ? "\n" + share(paper.now - paper.put, paper.put) : "")
    }

    private func nextLine(_ row: InterestPlan) -> String {
        row.mode == "reminder" ? tr("acc.deposit.willRemind") : t("acc.deposit.goes", ("name", (row.payout ?? account).title))
    }

    private func dividends(_ info: InvestInfo) {
        actions.draft(Entry(sourceId: info.source?.id ?? "", targetId: info.pays.id, amount: 0, date: today(), forId: account.id), nil)
    }

    @ViewBuilder private func content(_ info: InvestInfo) -> some View {
        hero(info)
        ValueChart(rows: info.year, currency: account.currency)
        if !info.papers.isEmpty {
            Card {
                ForEach(info.papers) { paper in
                    Line(title: paper.name, sub: t("acc.invest.paperSub", ("sum", sum(paper.put))), value: paperValue(paper))
                }
                if info.cash > 0 { Line(title: tr("acc.invest.cash"), sub: tr("acc.invest.cashSub"), value: sum(info.cash)) }
            }
        }
        if let row = info.row, row.interest > 0 {
            NextCard(title: t("acc.deposit.next", ("date", dayMonth(row.date))), sum: "+" + sum(row.interest), lines: [nextLine(row)])
        }
        Facts(rows: [Fact(tr("acc.invest.gotYear"), sum(info.got)),
                     Fact(tr("acc.invest.updated"), termText(account, "valued").map(fullDay) ?? tr("acc.invest.never"))])
        Card {
            Line(title: tr("acc.invest.addDividends"), sub: t("acc.invest.addDividendsSub", ("name", info.pays.title))) { dividends(info) }
            AllOps(account: account, actions: actions)
        }
    }
}

// Стоимость — линия, вложено — ступенька для сравнения, за двенадцать месяцев
private struct ValueChart: View {
    let rows: [ValuePoint]
    let currency: String

    var body: some View {
        let all = rows.flatMap { [$0.now, $0.put] }
        if rows.count > 1, let low = all.min(), let high = all.max(), high > low {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 12) {
                    Text(t(high >= 1_000_000_000 ? "acc.invest.yearM" : "acc.invest.yearK", ("sign", sign(currency)))).font(.footnote.weight(.medium))
                    Spacer()
                    Text("— " + tr("acc.invest.value")).foregroundStyle(Ink.income)
                    Text("— " + tr("acc.invest.putLine")).foregroundStyle(Ink.fg3)
                }.font(.caption)
                Canvas { context, size in draw(context, size, low, high) }
                    .frame(height: 120).padding(.top, 6)
                    .accessibilityElement().accessibilityLabel(tr("acc.invest.chartLabel"))
            }.padding(.horizontal, 16).padding(.vertical, 8)
        }
    }

    private func draw(_ context: GraphicsContext, _ size: CGSize, _ low: Int64, _ high: Int64) {
        func x(_ index: Int) -> CGFloat { CGFloat(index) * size.width / CGFloat(rows.count - 1) }
        func y(_ value: Int64) -> CGFloat { size.height - 4 - CGFloat(Double(value - low) / Double(high - low)) * (size.height - 12) }
        var put = Path()
        put.move(to: CGPoint(x: x(0), y: y(rows[0].put)))
        for index in rows.indices.dropFirst() {
            put.addLine(to: CGPoint(x: x(index), y: y(rows[index - 1].put)))
            put.addLine(to: CGPoint(x: x(index), y: y(rows[index].put)))
        }
        context.stroke(put, with: .color(Ink.fg3), lineWidth: 1)
        var now = Path()
        for index in rows.indices {
            let point = CGPoint(x: x(index), y: y(rows[index].now))
            if index == 0 { now.move(to: point) } else { now.addLine(to: point) }
        }
        context.stroke(now, with: .color(Ink.income), lineWidth: 2)
        let end = CGPoint(x: x(rows.count - 1), y: y(rows[rows.count - 1].now))
        context.fill(Path(ellipseIn: CGRect(x: end.x - 4, y: end.y - 4, width: 8, height: 8)), with: .color(Ink.income))
    }
}

// Сумма из приложения брокера: по каждой бумаге или одна на весь счет
private struct ValueSheet: View {
    @ObservedObject var session: MobileSession
    let account: Item
    let now: Int64
    let close: () -> Void
    private let old: [Paper]
    // Пополнили, а бумаг еще не купили: остаток сверх бумаг — деньги на счете
    private let cash: Int64
    @State private var papers: [String]
    @State private var total: String
    @State private var error = false
    @State private var id = UUID().uuidString.lowercased()

    init(session: MobileSession, account: Item, now: Int64, close: @escaping () -> Void) {
        _session = ObservedObject(wrappedValue: session)
        self.account = account
        self.now = now
        self.close = close
        let old = papersOf(account)
        let cash = max(now - old.reduce(Int64(0)) { $0 + $1.now }, 0)
        self.old = old
        self.cash = cash
        _papers = State(initialValue: old.map { sumText($0.now) })
        _total = State(initialValue: sumText(old.isEmpty ? now : cash))
    }

    private func was(_ value: Int64) -> String { t("acc.invest.was", ("sum", whole(value, account.currency))) }

    var body: some View {
        let parts = papers.map { max(sumOf($0), 0) }
        let value = parts.reduce(0, +) + max(sumOf(total), 0)
        SheetBox(session: session) {
            Text(tr("acc.invest.update")).font(.title3)
            ForEach(old.indices, id: \.self) { index in
                SumField(label: old[index].name, sub: was(old[index].now), value: papers[index], sign: sign(account.currency)) {
                    papers[index] = $0
                    error = false
                }
            }
            if !old.isEmpty && cash > 0 {
                SumField(label: tr("acc.invest.cash"), sub: was(cash), value: total, sign: sign(account.currency)) { total = $0 }
            }
            if old.isEmpty {
                SumField(label: tr("acc.invest.updateSum"), sub: was(now), value: total, sign: sign(account.currency)) {
                    total = $0
                    error = false
                }
            }
            Text(change(value)).font(.footnote).foregroundStyle(Ink.fg2)
            if error { Text(t("acc.error.sum", ("max", whole(maxCents, account.currency)))).font(.footnote).foregroundStyle(Ink.expenseInk) }
            SheetButtons(label: tr("plans.record"), close: close) { save(parts, value) }
        }
    }

    private func change(_ value: Int64) -> String {
        let diff = value - now
        return t(diff > 0 ? "acc.invest.up" : diff < 0 ? "acc.invest.down" : "acc.invest.same",
                 ("sum", whole(value, account.currency)), ("diff", whole(abs(diff), account.currency)))
    }

    private func save(_ parts: [Int64], _ value: Int64) {
        guard !(papers + [total]).contains(where: { sumOf($0) < 0 }), value <= maxCents else {
            error = true
            return
        }
        var next: [Paper]? = nil
        if !old.isEmpty {
            next = old.enumerated().map { index, paper in
                var copy = paper
                copy.now = parts[index]
                return copy
            }
        }
        session.updateValue(account, now: value, papers: next, id: id, done: close)
    }
}

// ---------- долги ----------

private struct DebtsScreen: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let actions: AccountActions
    @State private var name: String?
    @State private var closedOpen = false
    // После закрытия окна человека: окно операции или напоминания открывается, когда это окно уже ушло
    @State private var after: (() -> Void)?

    private func sum(_ value: Int64) -> String { whole(value, account.currency) }

    var body: some View {
        let people = peopleOf(book, account)
        let totals = debtTotals(people, balanceOn(book, account))
        let wallet = lastAccount(book, currency: account.currency, except: account.id)
        Shell(account: account, actions: actions, buttons: buttons(wallet)) { content(people, totals) }
            .sheet(item: Binding(get: { people.first { $0.name == name } }, set: { name = $0?.name }),
                   onDismiss: { after?(); after = nil }) { one in
                PersonSheet(session: session, book: book, account: account, one: one, wallet: wallet, actions: actions,
                            close: { name = nil }) { action in
                    after = action
                    name = nil
                }
            }
    }

    private func buttons(_ wallet: Item?) -> [Action] {
        [Action(name: tr("acc.debts.give")) { actions.draft(Entry(sourceId: wallet?.id ?? "", targetId: account.id, amount: 0, date: today()), nil) },
         Action(name: tr("acc.debts.take")) { actions.draft(Entry(sourceId: account.id, targetId: wallet?.id ?? "", amount: 0, date: today()), nil) }]
    }

    private func line(_ one: Debtor) -> some View {
        Line(title: one.name, sub: one.sum != 0 ? lastLine(account, one) : tr("acc.debts.even"),
             value: (one.sum < 0 ? "−" : "") + sum(abs(one.sum))) { name = one.name }
    }

    @ViewBuilder private func rest(_ totals: DebtTotals, positive: Bool) -> some View {
        if totals.rest != 0 && (totals.rest > 0) == positive {
            Line(title: tr("acc.debts.noName"), sub: tr("acc.debts.noNameSub"), value: (positive ? "" : "−") + sum(abs(totals.rest)))
        }
    }

    private func total(_ label: String, _ value: Int64, red: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.footnote).foregroundStyle(Ink.fg2)
            Text(sum(value)).font(.system(size: 22, weight: .medium)).foregroundStyle(red ? Ink.expenseInk : Ink.fg)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func content(_ people: [Debtor], _ totals: DebtTotals) -> some View {
        HStack(alignment: .top) {
            total(tr("acc.debts.mine"), totals.mine, red: false)
            total(tr("acc.debts.theirs"), totals.theirs, red: totals.theirs > 0)
        }.padding(16)
        if totals.mine > 0 {
            Caption(text: tr("acc.debts.mine"))
            Card {
                ForEach(people.filter { $0.sum > 0 }) { line($0) }
                rest(totals, positive: true)
            }
        }
        if totals.theirs > 0 {
            Caption(text: tr("acc.debts.theirs"))
            Card {
                ForEach(people.filter { $0.sum < 0 }) { line($0) }
                rest(totals, positive: false)
            }
        }
        if totals.mine == 0 && totals.theirs == 0 { Text(tr("acc.debts.empty")).foregroundStyle(Ink.fg2).padding(16) }
        Caption(text: tr("acc.debts.more"))
        Card { more(people.filter { $0.sum == 0 }) }
    }

    @ViewBuilder private func more(_ closed: [Debtor]) -> some View {
        AllOps(account: account, actions: actions)
        if !closed.isEmpty {
            Line(title: tr("acc.debts.closed"), sub: plural("acc.debts.closedSub", closed.count)) { closedOpen.toggle() }
        }
        if closedOpen { ForEach(closed) { line($0) } }
    }
}

private func lastLine(_ account: Item, _ one: Debtor) -> String {
    guard let first = one.entries.first else { return "" }
    let last = one.entries.reduce(first) { $1.date > $0.date ? $1 : $0 }
    let into = last.targetId == account.id
    let key = (one.sum > 0) == into ? (into ? "acc.debts.lastGave" : "acc.debts.lastTook") : "acc.debts.lastBack"
    return t(key, ("date", shortDay(last.date)))
}

// Человек или организация: история, «Вернул», простить, напомнить, вынести в отдельный счет
private struct PersonSheet: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let account: Item
    let one: Debtor
    let wallet: Item?
    let actions: AccountActions
    let close: () -> Void
    // Закрыть окно и потом сделать: окно операции открывается, когда это уже ушло
    let then: (@escaping () -> Void) -> Void
    @State private var picking = false
    @State private var id = UUID().uuidString.lowercased()

    private var owes: Bool { one.sum > 0 }
    private var size: Int64 { abs(one.sum) }
    private var whoKind: String? { one.org ? "org" : nil }
    private var walletId: String { wallet?.id ?? "" }

    var body: some View {
        SheetBox(session: session) {
            if picking { forgive } else { main }
        }
    }

    private func go(_ into: Bool, _ amount: Int64 = 0) {
        let entry = Entry(sourceId: into ? walletId : account.id, targetId: into ? account.id : walletId, amount: amount, date: today(),
                          who: one.name, whoKind: whoKind)
        then { actions.draft(entry, nil) }
    }

    private func remind() {
        let entry = Entry(sourceId: owes ? account.id : walletId, targetId: owes ? walletId : account.id, amount: size, date: today(),
                          who: one.name, whoKind: whoKind)
        then { actions.remind(entry) }
    }

    private func forgiven(_ tile: Item) {
        let entry = owes
            ? Entry(sourceId: account.id, targetId: tile.id, amount: size, date: today(), id: id, who: one.name, whoKind: whoKind)
            : Entry(sourceId: tile.id, targetId: account.id, amount: size, date: today(), id: id, who: one.name, whoKind: whoKind)
        session.accountMove(entry, text: "acc.debts.forgiveDone", done: close)
    }

    private var forgive: some View {
        let kind: Kind = owes ? .expense : .income
        return Picks(title: tr(owes ? "acc.debts.forgive" : "acc.debts.forgiven"), options: book.active.filter { $0.kind == kind && !$0.system },
                     value: nil, pick: forgiven)
    }

    private var giveKey: String {
        owes || size == 0 ? (size > 0 ? "acc.debts.giveMore" : "acc.debts.give") : "acc.debts.takeMore"
    }

    @ViewBuilder private var main: some View {
        head
        ForEach(history, id: \.id) { historyLine($0) }
        HStack(spacing: 8) {
            if size > 0 {
                Button { go(!owes, size) } label: {
                    Text(tr(owes ? "acc.debts.returned" : "acc.debts.repay")).frame(maxWidth: .infinity, minHeight: 36)
                }.buttonStyle(.borderedProminent)
            }
            Button { go(owes || size == 0) } label: { Text(tr(giveKey)).frame(maxWidth: .infinity, minHeight: 36) }.buttonStyle(.bordered)
        }.tint(Ink.accent)
        if size > 0 {
            Card {
                Line(title: tr("acc.debts.remind"), sub: tr("acc.debts.remindSub"), action: remind)
                Line(title: tr(owes ? "acc.debts.forgive" : "acc.debts.forgiven"), sub: tr(owes ? "acc.debts.forgiveSub" : "acc.debts.forgivenSub")) {
                    picking = true
                }
                if let split = actions.split {
                    Line(title: tr("acc.debts.split"), sub: tr("acc.debts.splitSub")) { then { split(account, one) } }
                }
            }
        }
    }

    private var head: some View {
        HStack(spacing: 12) {
            Text(one.org ? "⌂" : String(one.name.trimmingCharacters(in: .whitespaces).prefix(1)).uppercased())
                .frame(width: 40, height: 40).background(Ink.surface2, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(one.name).fontWeight(.medium)
                Text(tr(one.sum == 0 ? "acc.debts.even" : owes ? "acc.debts.owesYou" : "acc.debts.youOwe")).font(.footnote).foregroundStyle(Ink.fg2)
            }
            Spacer()
            Text(whole(size, account.currency)).font(.title3).foregroundStyle(one.sum < 0 ? Ink.expenseInk : Ink.fg)
        }
    }

    // История: последние двадцать операций, новые сверху
    private var history: [Entry] {
        Array(one.entries.enumerated().sorted { ($0.element.date, $1.offset) > ($1.element.date, $0.offset) }.map(\.element).prefix(20))
    }

    // Долг до этой операции: раньше по дате или в тот же день, но записан до нее
    private func before(_ entry: Entry) -> Int64 {
        let position = one.entries.firstIndex(of: entry) ?? 0
        var sum: Int64 = 0
        for (index, row) in one.entries.enumerated() where row.date < entry.date || (row.date == entry.date && index > position) {
            sum += row.targetId == account.id ? row.amount : -row.amount
        }
        return sum
    }

    private func historyLine(_ entry: Entry) -> some View {
        let into = entry.targetId == account.id
        let other = book.items.first { $0.id == (into ? entry.sourceId : entry.targetId) }
        let debt = before(entry)
        let title = into ? (debt < 0 ? "acc.debts.paidBack" : "acc.debts.gave") : (debt > 0 ? "acc.debts.gotBack" : "acc.debts.took")
        let parts: [String?] = [dayMonth(entry.date), other?.title, entry.note.isEmpty ? nil : entry.note]
        let sub = parts.compactMap { $0 }.joined(separator: " · ")
        return HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(tr(title))
                Text(sub).font(.caption).foregroundStyle(Ink.fg3)
            }
            Spacer()
            Text(whole(entry.amount, account.currency))
        }.padding(.vertical, 4)
    }
}

// «Кому»: человек или организация счета «Долги», новое имя — сразу из поиска (WhoSheet в AccountScreen.tsx)
struct WhoPanel: View {
    let book: Book
    let account: Item
    let value: String?
    let into: Bool
    let close: () -> Void
    let pick: (String?, Bool) -> Void
    @State private var org: Bool?
    @State private var find = ""

    var body: some View {
        let people = peopleOf(book, account)
        let kind = org ?? (people.first { $0.name == value }?.org ?? false)
        let query = whoKey(find)
        let listed = people.filter { query.isEmpty ? $0.org == kind : whoKey($0.name).contains(query) }
        let known = people.contains { whoKey($0.name) == query }
        VStack(alignment: .leading, spacing: 6) {
            Text(tr(into ? "acc.whoSheet.title" : "acc.whoSheet.titleFrom")).font(.title3)
            Picker(tr("acc.whoSheet.title"), selection: Binding(get: { kind }, set: { org = $0 })) {
                Text(tr("acc.whoSheet.human")).tag(false)
                Text(tr("acc.whoSheet.org")).tag(true)
            }.pickerStyle(.segmented)
            TextField(tr("acc.whoSheet.find"), text: Binding(get: { find }, set: { find = String($0.prefix(60)) })).textFieldStyle(.roundedBorder)
            if !query.isEmpty && !known { added(kind) }
            ForEach(listed) { person($0) }
            if value != nil { Button(tr("acc.whoSheet.none")) { pick(nil, false) }.frame(minHeight: 44) }
            Button(tr("common.cancel"), action: close).frame(minHeight: 44)
        }
    }

    private func added(_ kind: Bool) -> some View {
        let name = find.trimmingCharacters(in: .whitespaces)
        return Button { pick(name, kind) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(t("acc.add", ("name", name))).foregroundStyle(Ink.accent)
                Text(tr(kind ? "acc.whoSheet.newOrg" : "acc.whoSheet.newHuman")).font(.caption).foregroundStyle(Ink.fg3)
            }.frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }

    private func person(_ one: Debtor) -> some View {
        Button { pick(one.name, one.org) } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(one.name + (one.name == value ? "  ✓" : ""))
                    Text(tr(one.sum > 0 ? "acc.whoSheet.owesYou" : one.sum < 0 ? "acc.whoSheet.youOwe" : "acc.whoSheet.even"))
                        .font(.caption).foregroundStyle(Ink.fg3)
                }
                Spacer()
                if one.sum != 0 {
                    Text(whole(abs(one.sum), account.currency)).foregroundStyle(one.sum < 0 ? Ink.expenseInk : Ink.fg)
                }
            }.frame(minHeight: 48).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}
