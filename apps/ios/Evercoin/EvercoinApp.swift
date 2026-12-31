import SwiftUI

@main
struct EvercoinApp: App {
    var body: some Scene {
        WindowGroup { AccountRoot().preferredColorScheme(.light) }
    }
}

// Язык, выбранный в приложении, поверх языка системы: строки берутся из его папки .lproj
enum Language {
    static let key = "language"
    private(set) static var bundle = load()
    private static func load() -> Bundle {
        guard let code = UserDefaults.standard.string(forKey: key),
              let path = Bundle.main.path(forResource: code, ofType: "lproj"), let found = Bundle(path: path) else { return .main }
        return found
    }
    static func set(_ code: String) {
        UserDefaults.standard.set(code, forKey: key)
        bundle = load()
    }
}

func tr(_ key: String) -> String { NSLocalizedString(key, bundle: Language.bundle, comment: "") }

func sign(_ currency: String) -> String {
    ["RUB": "₽", "USD": "$", "EUR": "€", "CNY": "¥", "GBP": "£"][currency] ?? currency
}

func money(_ value: Int64, exact: Bool = false, plus: Bool = false, currency: String = "RUB") -> String {
    let n = abs(value)
    let units = (n + (exact ? 0 : 50)) / 100
    let prefix = value < 0 ? "−" : (plus && value > 0 ? "+" : "")
    let fraction = exact && n % 100 != 0 ? String(format: ",%02lld", n % 100) : ""
    return prefix + units.formatted(.number.locale(Locale(identifier: "ru_RU"))) + fraction + " " + sign(currency)
}

extension Kind {
    var title: String {
        switch self {
        case .income: return tr("home.incomes")
        case .account: return tr("home.accounts")
        case .expense: return tr("home.expenses")
        }
    }
    var paper: Color {
        switch self {
        case .income: return Ink.infoSoft
        case .account: return Ink.warnSoft
        case .expense: return Ink.surface
        }
    }
    var ink: Color {
        switch self {
        case .income: return Ink.incomeInk
        case .account: return Ink.accountInk
        case .expense: return Ink.positiveInk
        }
    }
}

extension Item {
    var title: String { name ?? tr(id) }
}

struct Dashboard: View {
    @ObservedObject var session: MobileSession
    let book: Book
    @State private var editing: Entry?
    // Свайп по операции, начавшей повтор: спросить, удалить ее или только повтор
    @State private var removing: Entry?
    @State private var assistant = false
    private func addOperation() {
        draft = book.active.first { $0.kind == .account }
        if draft == nil { session.notice = "app.addAccountFirst" }
    }
    // Вкладка переживает смену языка: экран перестраивается целиком
    @SceneStorage("tab") private var tab = 0
    @State private var editingHome = false
    @AppStorage("fold") private var fold = ""
    @StateObject private var drag = HomeDrag()
    @State private var pair: (String, String)?
    @State private var feedItem: String?
    // Экран счета: кредит, карта с лимитом, вклад, вложения, долги. Счет ушел в архив — экран закрывается
    @State private var accountId: String?
    private var opened: Item? { accountId.flatMap { id in book.items.first { $0.id == id && !$0.archived } } }
    @State private var request: CatalogRequest?
    // Страница настроек, на которую ведет карточка помощника: «Что запомнил», архив
    @State private var settingsPage: String?
    // Что сделать, когда окно помощника закроется: открыть операцию или перейти на экран
    @State private var afterAssistant: (() -> Void)?
    // Период плашки; nil — шаг из настроек на сегодня. Нажатие на название открывает «Листать по»
    @State private var picked: Span?
    @State private var browsing = false
    private var span: Span { picked ?? Span(step: book.defaultStep, anchor: Dates.day()) }
    @State private var draft: Item?
    // «Записать» по напоминанию: готовая операция и что отметить; строка «Запланировано» в окне операции
    @State private var template: Entry?
    @State private var settle: Settle?
    @State private var planning: (plan: Plan, new: Bool)?
    // Окно «Платеж по кредиту»
    @State private var paying: InterestPlan?
    @State private var resetting = false
    private let tabs = ["home", "feed", "add", "stats", "settings"]
    private let symbols = ["square.grid.2x2", "list.bullet.rectangle", "plus", "chart.pie", "gearshape"]

    // Переход из «Помощи» и карточек помощника: вкладка, правка главной, помощник или новая операция
    private func go(_ target: String) {
        editingHome = target == "edit-home"
        switch target {
        case "home", "edit-home": tab = 0
        case "feed": feedItem = nil; tab = 1
        case "stats": tab = 3
        case "memory", "archive": settingsPage = target; tab = 4
        case "assistant": assistant = true
        case "add": addOperation()
        default: break
        }
    }

    // Окно строки «Запланировано»; новая — со счета на первую статью расходов, каждый месяц с сегодня
    private func openPlan(_ plan: Plan?, _ mode: String) {
        let account = book.active.first { $0.kind == .account }
        if let plan {
            guard let source = book.active.first(where: { $0.id == plan.sourceId }),
                  book.active.contains(where: { $0.id == plan.targetId }) else {
                session.notice = "errors.ledger.account_archived"
                return
            }
            planning = (plan, false)
            draft = source
            return
        }
        guard let account else {
            session.notice = "app.addAccountFirst"
            return
        }
        let today = Dates.day()
        planning = (Plan(id: UUID().uuidString.lowercased(), sourceId: account.id,
                         targetId: book.active.first { $0.kind == .expense }?.id ?? "", amount: 0, mode: mode,
                         repeatRule: Schedule(unit: "month", anchor: today), date: today, time: book.planTime), true)
        draft = account
    }

    // Плитка на главной: у кредита, карты, вклада, вложений и долгов — свой экран, у остальных — лента
    private func select(_ item: Item) {
        if hasScreen(item) { accountId = item.id } else {
            feedItem = item.id
            tab = 1
        }
    }

    @ViewBuilder private var accountLayer: some View {
        if let account = opened {
            AccountScreen(session: session, book: book, account: account, actions: accountActions)
        }
    }

    private var accountActions: AccountActions {
        AccountActions(back: { accountId = nil },
                       edit: book.demo ? nil : { item, extend in request = extend ? .extend(item) : .item(.account, item) },
                       feed: { id in
                           accountId = nil
                           feedItem = id
                           tab = 1
                       },
                       draft: draftFrom, pay: { paying = $0 }, remind: remindDebt, split: book.demo ? nil : splitDebt)
    }

    // Долг из «Долгов» в отдельный счет: займ на имя человека, деньги — со счета «Долги»
    private func splitDebt(_ debts: Item, _ one: Debtor) {
        let view = (one.org ? "org-" : "person-") + (one.sum > 0 ? "lent" : "loan")
        let terms: [String: Any] = ["view": view, "who": one.name, "sum": NSNumber(value: abs(one.sum))]
        let draft = Item(id: UUID().uuidString.lowercased(), kind: .account, included: debts.included, currency: debts.currency,
                         name: tr("acc.splitName").replacingOccurrences(of: "{{name}}", with: one.name), icon: one.org ? "building" : "person",
                         type: "loan", terms: terms)
        request = .draft(draft, debts.id)
    }

    // Окно операции с готовыми полями экрана счета; открывается со стороны, которая есть: счета для денег может не быть
    private func draftFrom(_ entry: Entry, _ row: InterestPlan?) {
        guard let first = [entry.sourceId, entry.targetId].lazy.compactMap({ id in book.active.first { $0.id == id } }).first else {
            session.notice = "app.addAccountFirst"
            return
        }
        var next = entry
        next.id = UUID().uuidString.lowercased()
        template = next
        settle = row.map { Settle(kind: "interest", id: $0.account.id, date: $0.date) }
        draft = first
    }

    // «Напомнить о возврате» на экране долгов: напоминание через неделю с именем и суммой
    private func remindDebt(_ entry: Entry) {
        guard let source = book.active.first(where: { $0.id == entry.sourceId }), book.active.contains(where: { $0.id == entry.targetId }) else {
            session.notice = "app.addAccountFirst"
            return
        }
        planning = (Plan(id: UUID().uuidString.lowercased(), sourceId: entry.sourceId, targetId: entry.targetId, amount: entry.amount,
                         mode: "reminder", date: addDays(Dates.day(), 7), time: book.planTime, who: entry.who, whoKind: entry.whoKind), true)
        draft = source
    }

    // «Записать» по напоминанию: операция сегодня с полями строки, вместе с ней отмечается ее дата
    private func recordPlan(_ plan: Plan) {
        guard let source = book.active.first(where: { $0.id == plan.sourceId }),
              book.active.contains(where: { $0.id == plan.targetId }) else {
            session.notice = "errors.ledger.account_archived"
            return
        }
        template = Entry(sourceId: plan.sourceId, targetId: plan.targetId, amount: plan.amount, date: Dates.day(),
                         targetAmount: plan.targetAmount, note: plan.note, tagIds: plan.tagIds)
        settle = Settle(kind: plan.target, id: plan.id, date: plan.date)
        draft = source
    }

    // «Записать» у процентов и платежа из карточки счета: со счетом оплаты — окно платежа, без него — окно операции
    private func recordInterest(_ row: InterestPlan) {
        let account = row.account
        if let payer = row.payer ?? (row.scheduled ? lastAccount(book, currency: account.currency, except: account.id) : nil) {
            var next = row
            next.payer = payer
            paying = next
            return
        }
        let debt = row.side == "debt"
        let source = debt ? account.id : (row.item?.id ?? ""), target = debt ? (row.item?.id ?? "") : (row.payout ?? account).id
        guard let item = book.active.first(where: { $0.id == source }), book.active.contains(where: { $0.id == target }) else {
            session.notice = "errors.ledger.account_archived"
            return
        }
        template = Entry(sourceId: source, targetId: target, amount: row.interest, date: Dates.day())
        settle = Settle(kind: "interest", id: account.id, date: row.date)
        draft = item
    }

    // Над лентой: наступившие напоминания (как в вебе — без отбора и за период с сегодняшним днем)
    // и запланированное, если его показывают в ленте
    @ViewBuilder private func planned(_ span: Span) -> some View {
        let today = Dates.day()
        if feedItem == nil && span.first <= today && span.last >= today {
            ReminderCards(book: book, record: recordPlan, skip: { session.skipPlan($0) }, recordInterest: recordInterest,
                          skipInterest: { session.skipInterest($0) })
        }
        if book.plannedInFeed {
            let due: [Entry] = plannedFeed(book, from: span.first, to: span.last)
            if !due.isEmpty { PlanList(session: session, book: book, rows: due).background(Ink.surface) }
        }
    }

    private func composer(_ initial: Item) -> some View {
        Composer(initial: initial, original: editing, book: book, pair: pair, template: template, settle: settle,
                 plan: planning?.plan, planNew: planning?.new ?? false,
                 savePlan: { change, text in session.plan(change, text: text) { draft = nil } }) { change in
            session.mutate(change) {
                picked = span.reveal(change.entry.date)
                if tab == 4 { tab = 0 }
                draft = nil
            }
        }
        .interactiveDismissDisabled(session.busy)
        .modifier(SessionStatus(session: session))
    }

    private func payment(_ row: InterestPlan) -> some View {
        PaymentSheet(book: book, row: row, skip: { session.skipInterest(row) { paying = nil } }) { parts in
            session.payInterest(row, parts) { paying = nil }
        }
        .interactiveDismissDisabled(session.busy)
        .modifier(SessionStatus(session: session))
    }

    // Плитку отпустили на другой: доход → счет, счет → расход или счет; в режиме правки — новое место в папке
    private func drop(_ from: Item, _ point: CGPoint) {
        guard let id = drag.under(point, except: from.id), let to = book.active.first(where: { $0.id == id }) else { return }
        if editingHome {
            if to.kind == from.kind {
                session.reorder(from.kind, moveTile(book.active.filter { $0.kind == from.kind }.map(\.id), from.id, to.id))
            }
        } else if dropPair(from, to) {
            pair = (from.id, to.id)
            draft = from
        }
    }

    var body: some View {
        let span = span
        let statement = Statement(items: book.items, entries: book.entries, month: String(span.anchor.prefix(7)),
                                  currency: book.currency, rates: book.rates, range: span)
        VStack(spacing: 0) {
            if tab == 4 {
                SettingsTab(session: session, book: book, start: $settingsPage, go: go, plan: openPlan) { resetting = true }
            } else {
                if editingHome && tab == 0 {
                    HStack {
                        Text(tr("settings.editHome")).font(.headline)
                        Spacer()
                        Button(tr("common.done")) { editingHome = false }.buttonStyle(.borderedProminent).tint(Ink.accentFg)
                            .foregroundStyle(Ink.accent)
                    }.foregroundStyle(Ink.accentFg).padding(.horizontal).padding(.vertical, 8)
                } else { header(statement) }
            }
            if tab != 4 {
            ScrollViewReader { reader in
            ScrollView {
                VStack(spacing: 0) {
                    switch tab {
                    case 0:
                        if book.items.isEmpty {
                            Button(tr("templates.apply") + " · " + tr("templates.base.name"), action: session.applyBase).padding()
                        }
                        let editable = editingHome && !book.demo
                        ForEach(Kind.allCases, id: \.self) { kind in
                            Folder(kind: kind, book: book, statement: statement, fold: fold, drag: drag, editing: editingHome,
                                   toggle: { fold = fold == kind.rawValue ? "" : kind.rawValue },
                                   select: select, hold: { editingHome = true }, drop: drop,
                                   edit: editable ? { request = .item($0.kind, $0) } : nil,
                                   remove: editable ? { request = .delete($0) } : nil,
                                   add: editable ? { request = .item(kind, nil) } : nil)
                        }
                        if !book.demo { Catalog(session: session, book: book, request: $request) }
                    case 1:
                        planned(statement.span)
                        Feed(rows: statement.rows, book: book, only: feedItem, remove: { row in
                            if book.ownRepeat(row) != nil { removing = row } else { session.remove(row) }
                        }) { row in
                        guard let source = book.active.first(where: { $0.id == row.sourceId }),
                              book.active.contains(where: { $0.id == row.targetId }) else {
                            session.notice = "errors.ledger.account_archived"
                            return
                        }
                        editing = row
                        draft = source
                    }.id(feedItem ?? "")
                    case 3: StatsView(book: book, span: span, statement: statement, shift: { picked = span.shift($0) }) { browsing = true }
                    default: EmptyView()
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.bottom, 110)
                .coordinateSpace(name: "home")
                .background(GeometryReader { proxy in
                    Color.clear
                        .onAppear { drag.content = proxy.frame(in: .global) }
                        .onChange(of: proxy.frame(in: .global)) { old, frame in
                            // Лента уехала под неподвижным пальцем — плитка остается под ним
                            if drag.item != nil { drag.point.y -= frame.minY - old.minY }
                            drag.content = frame
                        }
                })
                .id(homeContent)
                .overlay(alignment: .topLeading) {
                    if let item = drag.item {
                        Ghost(item: item, book: book, statement: statement).position(drag.point)
                    }
                }
            }
            .background(GeometryReader { proxy in
                Color.clear
                    .onAppear { drag.viewport = proxy.frame(in: .global) }
                    .onChange(of: proxy.frame(in: .global)) { _, frame in drag.viewport = frame }
            })
            // Ведут плитку к краю — главная едет сама
            .task(id: drag.item?.id) {
                while drag.item != nil, !Task.isCancelled {
                    let view = drag.viewport, content = drag.content
                    if let anchor = autoScrollStep(finger: drag.point.y + content.minY, top: view.minY, bottom: view.maxY,
                                                   contentTop: content.minY, contentHeight: content.height) {
                        reader.scrollTo(homeContent, anchor: UnitPoint(x: 0.5, y: anchor))
                    }
                    try? await Task.sleep(nanoseconds: 16_000_000)
                }
            }
            }
            .id(tab)
            .scrollIndicators(.hidden)
            .background(tab == 1 ? Ink.accent : Ink.surface)
            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 16, topTrailingRadius: 20))
            }
        }
        .background(Ink.accent.ignoresSafeArea())
        .foregroundStyle(Ink.fg)
        .overlay { accountLayer }
        .overlay(alignment: .bottom) {
            VStack(spacing: 8) {
                if let toast = session.toast {
                    Notice(toast: toast) { if session.toast?.id == toast.id { session.toast = nil } }
                }
                if opened == nil { island }
            }
        }
        .confirmationDialog(tr("composer.deleteOperationQ"), isPresented: Binding(
            get: { removing != nil }, set: { if !$0 { removing = nil } }
        ), titleVisibility: .visible, presenting: removing) { row in
            Button(tr("composer.deleteRepeatOnly"), role: .destructive) { session.dropRepeat(row) }
            Button(tr("common.delete"), role: .destructive) { session.remove(row) }
            Button(tr("common.cancel"), role: .cancel) {}
        } message: { _ in Text(tr("composer.deleteWithRepeatHint")) }
        .tint(Ink.accent)
        .onChange(of: book.defaultStep) { _, step in picked = picked?.withStep(step, today: Dates.day()) }
        .sheet(isPresented: $browsing) { PeriodSheet(span: span) { picked = $0 } }
        .sheet(isPresented: $assistant, onDismiss: {
            let next = afterAssistant
            afterAssistant = nil
            next?()
        }) {
            Assistant(session: session, book: book, open: { target in
                afterAssistant = { go(target) }
                assistant = false
            }) { entry in
                guard let source = book.active.first(where: { $0.id == entry.sourceId }) else { return }
                afterAssistant = { editing = entry; draft = source }
                assistant = false
            }
        }
        .sheet(item: $draft, onDismiss: { editing = nil; pair = nil; template = nil; settle = nil; planning = nil }) { initial in
            composer(initial)
        }
        .sheet(item: $paying) { row in payment(row) }
        .confirmationDialog(tr("app.resetQ"), isPresented: $resetting, titleVisibility: .visible) {
            Button(tr("common.reset"), role: .destructive) {
                session.demo(reset: true)
                picked = nil
                tab = 0
            }
            Button(tr("common.cancel"), role: .cancel) {}
        } message: { Text(tr("app.resetHint")) }
    }

    private func header(_ statement: Statement) -> some View {
        let values = [statement.balance, statement.income, -statement.expense, statement.income - statement.expense]
        let names = ["balance", "income", "expense", "total"]
        return VStack(spacing: 1) {
            HStack {
                Button { picked = span.shift(-1) } label: { Image(systemName: "chevron.left").frame(width: 44, height: 44) }
                    .accessibilityLabel(arrowLabel(span, -1))
                Button { browsing = true } label: {
                    Text(spanTitle(span)).lineLimit(1).minimumScaleFactor(0.65).font(.headline).frame(minHeight: 44)
                }.accessibilityHint(tr("plate.browseBy"))
                Button { picked = span.shift(1) } label: { Image(systemName: "chevron.right").frame(width: 44, height: 44) }
                    .accessibilityLabel(arrowLabel(span, 1))
                    .disabled(span.last >= Dates.day())
            }
            HStack(spacing: 2) {
                ForEach(names.indices, id: \.self) { i in
                    VStack(spacing: 1) {
                        Text(tr("plate." + names[i])).font(.caption2)
                        Text(money(values[i], plus: i > 0, currency: book.currency)).font(.footnote.weight(.medium))
                            .lineLimit(1).minimumScaleFactor(0.6)
                            .accessibilityLabel(money(values[i], exact: true, currency: book.currency))
                    }.frame(maxWidth: .infinity)
                }
            }.padding(.bottom, 12)
        }.foregroundStyle(Ink.accentFg).buttonStyle(.plain)
    }

    private var island: some View {
        HStack(spacing: 0) {
            ForEach(tabs.indices, id: \.self) { i in
                Button {
                    if i == 2 {
                        if book.useAssistant { assistant = true } else { addOperation() }
                    } else {
                        if i != 0 { editingHome = false }
                        if i == 1 && tab != 1 { feedItem = nil }
                        tab = i
                    }
                } label: {
                    VStack(spacing: 3) {
                        if i == 2 {
                            Image(systemName: book.useAssistant ? "message" : "plus").font(.title2).frame(width: 48, height: 48)
                                .foregroundStyle(Ink.accentFg).background(Ink.accent, in: Circle())
                        } else {
                            Image(systemName: symbols[i]).font(.system(size: 19))
                            Text(tr("nav." + tabs[i])).font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
                        }
                    }.frame(maxWidth: .infinity, minHeight: 48).contentShape(Rectangle())
                }
                .accessibilityLabel(tr(i == 2 ? (book.useAssistant ? "nav.assistant" : "nav.addOperation") : "nav." + tabs[i]))
                .accessibilityAddTraits(tab == i ? .isSelected : [])
                .foregroundStyle(tab == i ? Ink.accent : Ink.fg2)
            }
        }.buttonStyle(.plain).padding(6).background(Ink.surface, in: Capsule())
            .shadow(color: Ink.fg.opacity(0.19), radius: 10).padding(.horizontal, 12).padding(.bottom, 6)
    }

}

struct Tile: View {
    let item: Item
    let plan: Int64
    let amount: Int64
    let currency: String
    let converted: Int64?
    let mainCurrency: String
    let colorOver: Bool
    private var over: Bool { colorOver && item.kind == .expense && amount > plan }

    var body: some View {
        let fill = plan > 0 ? min(1, max(0, CGFloat(amount) / CGFloat(plan))) : 1
        let color = item.kind == .account ? Ink.account : (item.kind == .income ? Ink.income : (over ? Ink.expense : Ink.positive))
        VStack(spacing: 3) {
            Text(item.title).font(.caption2).foregroundStyle(Ink.fg2)
            ZStack(alignment: .bottom) {
                Ink.idle
                color.frame(height: 50 * fill)
                LinearGradient(colors: [.white.opacity(0.23), .clear], startPoint: .top, endPoint: .bottom)
            }
            .frame(width: 50, height: 50).clipShape(Circle())
            .shadow(color: color.opacity(0.28), radius: 5, y: 3)
            .overlay { Image(itemImage(item)).renderingMode(.template).resizable().scaledToFit().frame(width: 24, height: 24)
                .foregroundStyle(item.kind == .account ? Ink.accountInk : Ink.accentFg) }
            Text(money(amount, currency: currency)).font(.footnote.weight(.medium)).minimumScaleFactor(0.6)
                .foregroundStyle(over ? Ink.expenseInk : item.kind.ink)
                .accessibilityLabel(money(amount, exact: true, currency: currency))
            if let converted { Text(money(converted, currency: mainCurrency)).font(.caption2).foregroundStyle(Ink.fg3) }
            if plan > 0 { Text(money(plan, currency: currency)).font(.caption2).foregroundStyle(Ink.fg3) }
        }.lineLimit(1).frame(maxWidth: .infinity)
    }
}

struct PlanList: View {
    @ObservedObject var session: MobileSession
    let book: Book
    let rows: [Entry]
    @State private var selected: Entry?
    var body: some View {
        let items = Dictionary(uniqueKeysWithValues: book.items.map { ($0.id, $0) })
        if rows.isEmpty { Text(tr("feed.empty")) }
        ForEach(rows.indices, id: \.self) { i in
            let row = rows[i]
            let from = items[row.sourceId], to = items[row.targetId]
            let currency = from?.kind == .account ? from?.currency : to?.currency
            VStack {
                Text(row.date + " · " + money(row.amount, exact: true, currency: currency ?? book.currency))
                Text((from?.title ?? "—") + " → " + (to?.title ?? "—")).font(.caption)
                if !row.note.isEmpty { Text(row.note).font(.caption) }
                if book.rules.contains(row.id) { Button(tr("plans.skip")) { selected = row } }
            }.padding(8)
        }
        Color.clear.frame(height: 0)
            .confirmationDialog(tr("mobile.skipConfirm"), isPresented: Binding(get: { selected != nil }, set: { if !$0 { selected = nil } }),
                                titleVisibility: .visible, presenting: selected) { row in
                Button(tr("plans.skip")) { session.modify { api, current in try await api.skip(current, row: row) } }
                Button(tr("common.cancel"), role: .cancel) {}
            } message: { row in Text(row.date + " · " + row.note) }
    }
}

// Островок над нижним меню: «Операция удалена · Отменить». Сам скрывается
private struct Notice: View {
    let toast: Toast
    let close: () -> Void
    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: toast.undo == nil ? "info.circle" : "trash").foregroundStyle(Ink.fg2)
                .frame(width: 32, height: 32).background(Ink.surface2, in: Circle())
            Text(toast.plain ?? tr(toast.text)).frame(maxWidth: .infinity, alignment: .leading)
            if let undo = toast.undo {
                Button {
                    close()
                    undo()
                } label: { Text(tr("app.undo")).padding(.horizontal, 14).frame(minHeight: 40) }
                    .background(Ink.accent, in: Capsule()).foregroundStyle(Ink.accentFg)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(Ink.surface, in: RoundedRectangle(cornerRadius: 24))
        .shadow(color: Ink.fg.opacity(0.19), radius: 10).padding(.horizontal, 12)
        .task(id: toast.id) {
            AccessibilityNotification.Announcement(tr(toast.text)).post()
            try? await Task.sleep(for: .seconds(toast.undo == nil ? 3 : 5))
            // Островок сменили или закрыли раньше — задачу отменили, закрывать нечего
            if !Task.isCancelled { close() }
        }
    }
}

// Свайп влево открывает красную полосу с корзиной; дотянули — операция удаляется
private struct SwipeRow<Content: View>: View {
    let remove: () -> Void
    let content: Content
    @State private var offset: CGFloat = 0

    init(remove: @escaping () -> Void, @ViewBuilder content: () -> Content) {
        self.remove = remove
        self.content = content()
    }

    var body: some View {
        content
            .offset(x: offset)
            .background(alignment: .trailing) {
                if offset < 0 {
                    Image(systemName: "trash").foregroundStyle(Ink.accentFg)
                        .frame(width: -offset).frame(maxHeight: .infinity)
                        .background(Ink.expense, in: RoundedRectangle(cornerRadius: 12))
                }
            }
            .simultaneousGesture(DragGesture(minimumDistance: 24)
                .onChanged { value in
                    guard abs(value.translation.width) > abs(value.translation.height) else { return }
                    offset = min(0, value.translation.width)
                }
                .onEnded { value in
                    let far = value.translation.width < -96 && abs(value.translation.width) > abs(value.translation.height)
                    withAnimation(.snappy) { offset = 0 }
                    if far { remove() }
                })
            .accessibilityAction(named: tr("feed.deleteOperation"), remove)
    }
}

private struct Feed: View {
    let rows: [Entry]
    let book: Book
    let remove: (Entry) -> Void
    let edit: (Entry) -> Void
    // only — статья или счет с плитки главной: лента сразу открыта по ней
    init(rows: [Entry], book: Book, only: String? = nil, remove: @escaping (Entry) -> Void, edit: @escaping (Entry) -> Void) {
        self.rows = rows
        self.book = book
        self.remove = remove
        self.edit = edit
        _only = State(initialValue: only)
    }
    @State private var query = ""
    @State private var type = 0
    // Окно «Поиск и фильтр»: тип, статья или счет, сумма от и до (Feed.tsx)
    @State private var filters = false
    @State private var only: String?
    @State private var from = ""
    @State private var to = ""
    @State private var expanded: Set<Kind> = []

    private func kindOf(_ row: Entry, _ items: [String: Item]) -> Int {
        items[row.sourceId]?.kind == .income ? 2 : (items[row.targetId]?.kind == .expense ? 1 : 3)
    }

    var body: some View {
        let items = Dictionary(uniqueKeysWithValues: book.items.map { ($0.id, $0) })
        let low = amountOf(from) ?? 0, high = amountOf(to) ?? .max
        let filtered = rows.filter { row in
            let kind = kindOf(row, items)
            guard type == 0 || type == kind, only == nil || row.sourceId == only || row.targetId == only,
                  row.amount >= low, row.amount <= high else { return false }
            if query.isEmpty { return true }
            let unit = items[kind == 2 ? row.targetId : row.sourceId]?.currency ?? book.currency
            let fields = [row.note, items[row.sourceId]?.title ?? "", items[row.targetId]?.title ?? "",
                          money(row.amount, exact: true, currency: unit)] + row.tagIds.compactMap { book.tags[$0] }
            return fields.contains { $0.localizedCaseInsensitiveContains(query) }
        }
        let days = Dictionary(grouping: filtered, by: \.date)
        let active = type != 0 || only != nil || !from.isEmpty || !to.isEmpty
        VStack(alignment: .leading) {
            HStack {
                TextField(tr("feed.searchAndFilter"), text: $query).textFieldStyle(.roundedBorder)
                Button { filters = true } label: {
                    Image(systemName: "line.3.horizontal.decrease").frame(width: 40, height: 40)
                        .background(active ? Ink.accentSoft : Ink.surface2, in: Circle()).foregroundStyle(active ? Ink.accent : Ink.fg2)
                }.accessibilityLabel(tr("feed.searchAndFilter"))
            }
            if let only, let item = items[only] {
                Button { self.only = nil } label: {
                    Label(item.title, systemImage: "xmark").labelStyle(.titleAndIcon).font(.footnote)
                        .padding(.horizontal, 10).padding(.vertical, 6).background(Ink.accentSoft, in: Capsule())
                }.accessibilityLabel(tr("feed.removeFilter") + ": " + item.title)
            }
        }.padding().background(Ink.surface, in: RoundedRectangle(cornerRadius: 16)).padding(8)
        .sheet(isPresented: $filters) { filterSheet(items, found: filtered.count) }
        if filtered.isEmpty { Text(tr("feed.empty")).foregroundStyle(Ink.accentFg).padding() }
        LazyVStack {
            ForEach(days.keys.sorted(by: >), id: \.self) { day in
                let group = days[day] ?? []
                LazyVStack(spacing: 14) {
                    if let date = Dates.iso.date(from: day) {
                        Text(date, format: .dateTime.day().month(.wide)).foregroundStyle(Ink.accent)
                    }
                    ForEach(group, id: \.id) { row in
                        if let from = items[row.sourceId], let to = items[row.targetId] {
                            SwipeRow(remove: { remove(row) }) {
                                Button { edit(row) } label: { line(row, from, to) }.buttonStyle(.plain)
                            }
                        }
                    }
                }.padding().background(Ink.surface, in: RoundedRectangle(cornerRadius: 20)).padding(8)
            }
        }
    }

    private func filterSheet(_ items: [String: Item], found: Int) -> some View {
        let counts = rows.flatMap { [$0.sourceId, $0.targetId] }.reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }
        // У расходов — расходы и счета, у переводов — только счета
        let groups: [(Kind, String)] = [(.expense, "home.expenses"), (.income, "home.incomes"), (.account, "home.accounts")]
            .filter { kind, _ in kind == .account || type == 0 || (type == 1 && kind == .expense) || (type == 2 && kind == .income) }
        return NavigationStack {
            Form {
                Section(tr("feed.type")) {
                    Picker(tr("feed.type"), selection: $type) {
                        Text(tr("feed.typeAll")).tag(0)
                        Text(tr("home.expenses")).tag(1)
                        Text(tr("home.incomes")).tag(2)
                        Text(tr("feed.typeTransfer")).tag(3)
                    }.pickerStyle(.segmented)
                }
                ForEach(groups.indices, id: \.self) { index in
                    let (kind, title) = groups[index]
                    let list = book.items.filter { $0.kind == kind && (!$0.archived || counts[$0.id, default: 0] > 0) }
                        .sorted { counts[$0.id, default: 0] > counts[$1.id, default: 0] }
                    let shown = expanded.contains(kind) ? list : Array(list.filter { counts[$0.id, default: 0] > 0 || $0.id == only }.prefix(8))
                    if !list.isEmpty {
                        Section(tr(title)) {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 96), spacing: 6)], alignment: .leading, spacing: 6) {
                                ForEach(shown) { item in
                                    let on = item.id == only
                                    Button { only = on ? nil : item.id } label: {
                                        HStack(spacing: 5) {
                                            Circle().fill(kind == .expense ? Ink.positive : kind == .income ? Ink.income : Ink.account).frame(width: 8, height: 8)
                                            Text(item.title).lineLimit(1)
                                        }.font(.footnote).padding(.horizontal, 10).padding(.vertical, 7).frame(maxWidth: .infinity)
                                            .background(on ? Ink.accentSoft : Ink.surface2, in: Capsule())
                                    }.buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                                }
                                if list.count > shown.count {
                                    Button(tr("feed.more").replacingOccurrences(of: "{{count}}", with: String(list.count - shown.count))) {
                                        expanded.insert(kind)
                                    }.font(.footnote)
                                }
                            }
                        }
                    }
                }
                Section(tr("feed.amount").replacingOccurrences(of: "₽", with: sign(book.currency))) {
                    HStack {
                        TextField(tr("feed.from"), text: $from).keyboardType(.decimalPad).accessibilityLabel(tr("feed.amountFrom"))
                        Text("–")
                        TextField(tr("feed.to"), text: $to).keyboardType(.decimalPad).accessibilityLabel(tr("feed.amountTo"))
                    }
                }
                Section {
                    Button(plural("feed.show", found)) { filters = false }.frame(maxWidth: .infinity)
                    Button(tr("common.reset"), role: .destructive) {
                        type = 0; only = nil; from = ""; to = ""; query = ""; expanded = []
                    }.frame(maxWidth: .infinity)
                }
            }
            .navigationTitle(tr("feed.searchAndFilter")).navigationBarTitleDisplayMode(.inline)
        }
        .presentationDetents([.medium, .large]).tint(Ink.accent)
    }

    private func line(_ row: Entry, _ from: Item, _ to: Item) -> some View {
        let income = from.kind == .income, expense = to.kind == .expense
        // Как в макете: заметки в строке нет, метки — справа внизу
        let tags = row.tagIds.compactMap { book.tags[$0] }
        return HStack {
            VStack(alignment: .leading) {
                Text(income ? from.title : (expense ? to.title : tr("feed.transfer")))
                Text(income ? to.title : (expense ? from.title : from.title + " → " + to.title))
                    .font(.caption).foregroundStyle(Ink.fg2)
            }
            Spacer()
            VStack(alignment: .trailing) {
                Text(money(expense ? -row.amount : row.amount, exact: true, plus: income,
                           currency: income ? to.currency : from.currency))
                    .foregroundStyle(income ? Ink.incomeInk : Ink.fg)
                if let value = row.targetAmount { Text(money(value, exact: true, plus: true, currency: to.currency)) }
                let unit = income ? to.currency : from.currency
                if unit != book.currency,
                   let converted = convert(expense ? -row.amount : row.amount, from: unit, to: book.currency, date: row.date, rates: book.rates) {
                    Text(money(converted, exact: true, plus: income, currency: book.currency)).font(.caption).foregroundStyle(Ink.fg3)
                }
                if !tags.isEmpty { Text(tags.joined(separator: " · ")).font(.caption).foregroundStyle(Ink.fg3).lineLimit(1) }
            }
        }.font(.subheadline).contentShape(Rectangle())
    }
}
