import SwiftUI

@MainActor
final class MobileSession: ObservableObject {
    @Published private(set) var step = AuthStep.login
    @Published private(set) var setupKey: String?
    @Published private(set) var book: Book?
    @Published private(set) var busy = false
    @Published var notice: String?
    // Островок снизу: «Операция удалена · Отменить» и другие короткие сообщения
    @Published var toast: Toast?
    private var api = API()
    @Published var rememberLogin = false
    @Published private(set) var chat = ChatPage()
    private var pending: [ChatRow] = []
    // Код-пароль: у демо и у аккаунта свой; locked — показать экран кода поверх приложения
    let lock = Lock(store: .standard, hash: pinHash)
    @Published var locked = false
    private var leftAt: TimeInterval = 0
    var lockScope: String { book?.demo == false ? "account" : "demo" }
    private let demoStore = UserDefaults.standard

    init() {
        guard let saved = SessionVault.read() else { return }
        locked = lock.has("account")
        run { [self] in
            do { try await api.resume(saved) }
            catch { SessionVault.remove(); throw APIFailure(key: "mobile.sessionError") }
            rememberLogin = true
            step = .ready
            book = try await api.load()
        }
    }

    private func forget() {
        chat = ChatPage()
        pending = []
        rememberLogin = false
        SessionVault.remove()
        lock.remove("account")
        locked = false
    }

    func select(_ next: AuthStep) {
        api = API()
        step = next
        setupKey = nil
        notice = nil
    }

    private func run(_ work: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            do { try await work() }
            catch let error as APIFailure {
                ended(error)
                notice = tr(error.key) == error.key ? "auth.genericError" : error.key
            } catch is URLError { notice = "app.noServer" }
            catch { notice = "auth.genericError" }
        }
    }

    // Вход больше не действует: на экран входа
    @discardableResult private func ended(_ error: APIFailure) -> Bool {
        guard ["app.sessionEnded", "errors.auth.login_token_invalid"].contains(error.key) else { return false }
        book = nil
        forget()
        select(.login)
        return true
    }

    // Поиск по всей переписке на сервере. Не через run: не занимает экран, новый запрос отменяет прежний.
    // Сбой — nil и сообщение
    func findChat(_ search: ChatSearch, before: ChatRow? = nil) async -> ChatPage? {
        do { return try await api.chatPage(before: before, search: search) }
        catch is CancellationError { return nil }
        catch {
            if Task.isCancelled { return nil }
            if let failure = error as? APIFailure, ended(failure) { notice = failure.key } else { notice = "assistant.find.failed" }
            return nil
        }
    }

    func signIn(login: String, password: String, code: String) {
        run { [self] in
            let previous = step
            (step, setupKey) = try await api.authenticate(step, login: login, password: password, code: code)
            if previous == .reset { notice = "auth.passwordChanged" }
            if step == .ready {
                if rememberLogin {
                    do { try SessionVault.save(await api.credentials()) }
                    catch { notice = "mobile.sessionError" }
                }
                book = try await api.load()
            }
        }
    }

    private func saveDemo(_ journal: [Entry]) throws {
        demoStore.set(try JSONEncoder().encode(journal), forKey: "demo-v1")
        book = demoBook(journal)
    }

    // Демо на устройстве: порядок плиток, память помощника и настройки — свои, журнал — в demo-v1
    private func demoBook(_ journal: [Entry]) -> Book {
        let order = demoStore.stringArray(forKey: "demo-order") ?? []
        func rank(_ index: Int, _ item: Item) -> Int { order.firstIndex(of: item.id) ?? order.count + index }
        var positions: [Kind: Int] = [:]
        let items = demoItems.enumerated().sorted { rank($0.offset, $0.element) < rank($1.offset, $1.element) }.map { pair in
            var item = pair.element
            item.position = positions[item.kind, default: 0]
            positions[item.kind] = item.position + 1
            return item
        }
        var next = Book(items: items, entries: journal)
        let saved = demoStore.data(forKey: "demo-memories").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [Fields] }
        next.memories = saved?.compactMap(memoryOf) ?? demoMemories(tr)
        return next.withSettings(demoSettings())
    }

    private func demoSettings() -> Fields {
        demoStore.data(forKey: "demo-settings").flatMap { try? JSONSerialization.jsonObject(with: $0) as? Fields } ?? [:]
    }

    func demo(reset: Bool = false) {
        select(.login)
        if reset { clearDemo() }
        do {
            if !reset, let saved = demoStore.data(forKey: "demo-v1") {
                try saveDemo(JSONDecoder().decode([Entry].self, from: saved))
            } else { try saveDemo(demoEntries(Dates.day())) }
        } catch { notice = "auth.genericError" }
        let rows = demoStore.data(forKey: "demo-chat").flatMap { try? JSONSerialization.jsonObject(with: $0) as? [Fields] } ?? []
        chat = ChatPage(rows: rows.map { ChatRow(raw: $0) })
        locked = lock.has("demo")
    }

    // «Восстановить демо»: настройки, память, порядок плиток и переписка — как в начале
    private func clearDemo() {
        for key in ["demo-settings", "demo-memories", "demo-order", "demo-chat"] { demoStore.removeObject(forKey: key) }
    }

    // Свернули приложение — запомнить время; вернулись позже трех минут или без «3 минуты без кода» — спросить код
    func away() { if book != nil { leftAt = max(1, ProcessInfo.processInfo.systemUptime) } }
    func back() {
        let scope = lockScope
        defer { leftAt = 0 }
        guard book != nil, leftAt > 0, lock.has(scope) else { return }
        if !lock.grace(scope) || (ProcessInfo.processInfo.systemUptime - leftAt) * 1000 > Double(Lock.graceMs) { locked = true }
    }
    func unlock() { locked = false }
    // «Забыли код?»: в демо код сбрасывается, в аккаунте — выход
    func forgotPin() {
        lock.remove(lockScope)
        locked = false
        if book?.demo == false { logout() }
    }

    // Настройка: на сервере или в демо на устройстве
    func preference(_ key: String, _ value: Any, done: @escaping () -> Void = {}) {
        guard let current = book else { return }
        if current.demo {
            var settings = demoSettings()
            settings[key] = value
            if let data = try? JSONSerialization.data(withJSONObject: settings) { demoStore.set(data, forKey: "demo-settings") }
            book = current.withSettings(settings)
            done()
        } else { modify({ api, _ in try await api.preference(key, value) }, then: done) }
    }

    // Память помощника: сохранить и забыть; в демо — на устройстве
    func memories(save: [MemoryEntry], forget: [String] = [], done: @escaping () -> Void = {}) {
        guard let current = book else { return }
        if !current.demo { return modify({ api, value in try await api.memories(value, save: save, forget: forget) }, then: done) }
        let next = applyMemories(current.memories, save: save, forget: forget)
        if let data = try? JSONSerialization.data(withJSONObject: next.map(memoryFields)) { demoStore.set(data, forKey: "demo-memories") }
        var updated = current
        updated.memories = next
        book = updated
        done()
    }

    // Новый порядок плиток одного вида: на сервер уходят только сдвинутые
    func reorder(_ kind: Kind, _ ids: [String]) {
        guard let current = book else { return }
        let moved = current.items.filter { $0.kind == kind }
        let ordered = ids.compactMap { id in moved.first { $0.id == id } } + moved.filter { !ids.contains($0.id) }
        var positions: [String: Int] = [:]
        let placed = ordered.enumerated().map { index, item in
            var next = item
            if item.position != index { positions[item.id] = index }
            next.position = index
            return next
        }
        var updated = current
        updated.items = Kind.allCases.flatMap { k in k == kind ? placed : current.items.filter { $0.kind == k } }
        if current.demo {
            demoStore.set(updated.items.map(\.id), forKey: "demo-order")
            book = updated
        } else if !positions.isEmpty {
            book = updated
            modify { api, value in try await api.reorder(value, positions) }
        }
    }

    // Помощник в демо: ответ правилами на устройстве, операция — в журнал демо, магазин — в память
    func demoTalk(_ phrase: String) {
        guard let current = book, current.demo else { return }
        let text = phrase.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        let names = Dictionary(current.items.map { ($0.id, $0.title) }) { first, _ in first }
        let words = DemoWords(text: tr, plural: plural, money: { money($0, exact: $1, currency: $2) }, lang: tr("mobile.lang"))
        let result = demoReply(current, names: names, history: chat.rows, text: text, today: Dates.day(), words: words)
        if let entry = result.entry {
            do { try saveDemo(current.entries + [entry]) } catch { notice = "auth.genericError"; return }
        }
        if let learned = result.learned, let now = book {
            let (save, forget) = saveMemory(now.memories, learned)
            memories(save: save, forget: forget)
        }
        demoChat(chat.rows + [ChatRow.new("me", ["text": text]), ChatRow.new("bot", result.body)])
    }

    // Переписка демо: на устройстве, последние 200 сообщений
    private func demoChat(_ rows: [ChatRow]) {
        let kept = Array(rows.suffix(200))
        chat = ChatPage(rows: kept)
        if let data = try? JSONSerialization.data(withJSONObject: kept.map(\.raw)) { demoStore.set(data, forKey: "demo-chat") }
    }

    func logout() {
        run { [self] in
            if step == .ready { forget() }
            book = nil
            chat = ChatPage()
            locked = false
            step = .login
            setupKey = nil
            try await api.logout()
        }
    }

    func refresh() {
        run { [self] in
            book = try await api.load(book?.id)
            notice = "app.updated"
        }
    }

    private func reloadAfterWrite(_ id: String) async throws {
        do { book = try await api.load(id) }
        catch { book = nil; throw error }
    }

    func update(_ change: CatalogChange, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            try await api.update(current, change)
            done()
            try await reloadAfterWrite(current.id)
        }
    }

    // Несколько правок одним окном: имя метки и ее статья
    func updateAll(_ changes: [CatalogChange], done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            for change in changes { try await api.update(current, change) }
            done()
            if !changes.isEmpty { try await reloadAfterWrite(current.id) }
        }
    }

    func applyBase() {
        guard let current = book else { return }
        run { [self] in
            try await api.applyBase(current)
            try await reloadAfterWrite(current.id)
        }
    }

    // Администратор ли вошедший — для строки «Доступ» в настройках; без связи строки просто нет
    func isAdmin() async -> Bool {
        guard book?.demo == false else { return false }
        return (try? await api.isAdmin()) ?? false
    }

    func fetch<T>(_ work: @escaping (API) async throws -> T, then: @escaping (T) -> Void) {
        guard book?.demo == false else { return }
        run { [self] in then(try await work(api)) }
    }

    func modify(_ work: @escaping (API, Book) async throws -> Void, then: @escaping () -> Void = {}) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            try await work(api, current)
            then()
            try await reloadAfterWrite(current.id)
        }
    }

    // «Запланировано»: сохранить или удалить строку; record — сразу записать операцию сегодня с отметкой даты.
    // text — что показать после: «Запланировано. Запишется 22 декабря в 09:00», «Повтор удален»
    func plan(_ change: PlanChange, text: String, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            if change.delete { try await api.deletePlan(current, change.plan) }
            else { try await api.savePlan(current, change.plan, old: change.old, tags: change.tags) }
            if let record = change.record { try await api.write(current, record) }
            done()
            toast = Toast(text: "common.saved", plain: text)
            try await reloadAfterWrite(current.id)
        }
    }

    // «Пропустить» у напоминания: ближайшей становится следующая дата, разовое уходит из списка
    // «Отменить» возвращает прежнюю дату; разовое напоминание ушло из списка — вернется новой строкой
    func skipPlan(_ plan: Plan) {
        modify({ api, current in try await api.skip(current, row: plan.entry()) }) { [weak self] in
            self?.toast = Toast(text: "plans.skipped") { [weak self] in
                self?.modify { api, current in
                    if let now = current.planned.first(where: { $0.id == plan.id }) { try await api.savePlan(current, plan, old: now) }
                    else {
                        var again = Plan(id: UUID().uuidString.lowercased(), sourceId: plan.sourceId, targetId: plan.targetId, amount: plan.amount,
                                         date: plan.date)
                        again.targetAmount = plan.targetAmount
                        again.note = plan.note
                        again.tagIds = plan.tagIds
                        again.mode = plan.mode
                        again.before = plan.before
                        again.repeatRule = plan.repeatRule
                        again.time = plan.time
                        try await api.savePlan(current, again, old: nil)
                    }
                }
            }
        }
    }

    // Платеж по кредиту или займу: проценты и долг одной записью вместе с отметкой даты.
    // Один платеж в конце срока: вернули часть — напоминание остается до остатка
    func payInterest(_ row: InterestPlan, _ parts: [PayPart], done: @escaping () -> Void) {
        let closes = row.terms?.method != "end" || row.date <= Dates.day()
        modify({ api, current in
            try await api.settleAll(current, parts, Settle(kind: closes ? "interest" : "partial", id: row.account.id, date: row.date))
        }) { [weak self] in
            done()
            self?.toast = Toast(text: row.scheduled ? "acc.pay.saved" : "plans.paymentSaved")
        }
    }

    // «Пропустить» у процентов и платежа из карточки счета: следующее — со следующего дня платежа
    func skipInterest(_ row: InterestPlan, done: @escaping () -> Void = {}) {
        modify({ api, current in try await api.interestDone(current, account: row.account.id, date: row.date) }) { [weak self] in
            done()
            self?.toast = Toast(text: "plans.skipped")
        }
    }

    func loadChat(older: Bool = false) {
        guard book?.demo == false else { return }
        run { [self] in
            if !pending.isEmpty {
                try await api.saveChat(pending)
                pending = []
                chat.pending = false
            }
            let first = older ? chat.rows.first : nil
            let page = try await api.chatPage(before: first)
            if first == nil { chat = page }
            else {
                let ids = Set(chat.rows.map(\.id))
                chat.rows.insert(contentsOf: page.rows.filter { !ids.contains($0.id) }, at: 0)
                chat.more = page.more
            }
        }
    }

    func talk(_ command: ChatCommand, accepted: @escaping () -> Void = {}) {
        guard let current = book, !current.demo, pending.isEmpty else { return }
        run { [self] in
            let changes = try await api.talk(current, chat.rows, command)
            for item in changes {
                if let index = chat.rows.firstIndex(where: { $0.id == item.id }) { chat.rows[index] = item }
                else { chat.rows.append(item) }
            }
            pending = changes
            chat.pending = true
            accepted()
            do {
                try await api.saveChat(changes)
                pending = []
                chat.pending = false
            } catch let error as APIFailure where error.key == "app.sessionEnded" { throw error }
            catch { notice = "mobile.chatPending" }
            try await reloadAfterWrite(current.id)
        }
    }

    func mutate(_ change: Change, done: @escaping () -> Void) {
        guard let current = book else { return }
        run { [self] in
            let entry = change.entry
            // В демо повторов нет: удалить повтор можно только в рабочей книге
            if current.demo && change.dropRepeat == nil {
                var rows = current.entries
                if change.delete { rows.removeAll { $0.id == entry.id } }
                else if change.edit {
                    guard let index = rows.firstIndex(where: { $0.id == entry.id }) else { return }
                    rows[index] = entry
                } else { rows.append(entry) }
                try saveDemo(rows)
            } else { try await api.write(current, change) }
            done()
            if change.dropRepeat != nil { toast = Toast(text: "app.repeatDeleted") }
            else if change.delete { toast = Toast(text: "app.operationDeleted") }
            if !current.demo { try await reloadAfterWrite(current.id) }
        }
    }

    // Свайп в ленте: удалить сразу, «Отменить» возвращает ту же операцию с ее повтором
    func remove(_ entry: Entry) {
        guard let current = book else { return }
        run { [self] in
            if current.demo {
                guard let index = current.entries.firstIndex(where: { $0.id == entry.id }) else { return }
                var rows = current.entries
                rows.remove(at: index)
                try saveDemo(rows)
                toast = Toast(text: "app.operationDeleted") { [weak self] in self?.restoreDemo(entry, at: index) }
                return
            }
            let rev = try await api.delete(current, entry)
            toast = Toast(text: "app.operationDeleted") { [weak self] in self?.restore(entry.id, rev: rev) }
            try await reloadAfterWrite(current.id)
        }
    }

    private func restoreDemo(_ entry: Entry, at index: Int) {
        guard let current = book, current.demo, !current.entries.contains(where: { $0.id == entry.id }) else { return }
        var rows = current.entries
        rows.insert(entry, at: min(index, rows.count))
        do {
            try saveDemo(rows)
            toast = Toast(text: "app.operationRestored")
        } catch { notice = "auth.genericError" }
    }

    private func restore(_ id: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.restore(current, id, rev: rev)
            toast = Toast(text: "app.operationRestored")
            try await reloadAfterWrite(current.id)
        }
    }

    // «Удалить» статью: она уходит с главной в архив, история операций остается. Возврат — из архива
    func archive(_ item: Item, done: @escaping () -> Void) {
        update(.archive(item)) { [weak self] in
            done()
            self?.toast = item.archived
                ? Toast(text: "archive.restored", plain: tr("archive.restored").replacingOccurrences(of: "{{name}}", with: item.title))
                : Toast(text: "app.removedFromHome")
        }
    }

    // Повтор после обрыва связи — с тем же идентификатором операции, сервер не запишет перенос дважды
    private var closing: (account: String, target: String, operation: String)?

    // Непустой счет: остаток или долг сегодня уходит на target, счет — в архив; уже в архиве — только остаток
    func closeAccount(_ account: Item, to target: Item, done: @escaping () -> Void) {
        guard book?.demo == false else { return }
        run { [self] in try await closeNow(account, to: target, done: done) }
    }

    private func closeNow(_ account: Item, to target: Item, done: @escaping () -> Void) async throws {
        guard let current = book else { return }
        let rest = restOf(current, account)
        let operation = closing.flatMap { $0.account == account.id && $0.target == target.id ? $0.operation : nil }
            ?? UUID().uuidString.lowercased()
        closing = (account.id, target.id, operation)
        let note = tr(account.archived ? "archive.note" : "remainder.note").replacingOccurrences(of: "{{name}}", with: account.title)
        let rev = try await api.close(current, account: account.id, target: target.id, operation: operation, rest: rest,
                                      date: Dates.day(), note: note)
        closing = nil
        done()
        toast = Toast(text: account.archived ? "archive.zeroed" : rest > 0 ? "remainder.done" : "remainder.doneDebt") { [weak self] in
            self?.undoClose(account.id, operation: operation, rev: rev)
        }
        try await reloadAfterWrite(current.id)
    }

    // Экран счета, как AccountScreen.tsx. Операция сегодня не по графику: дату напоминания не закрывает (withMove)
    func accountMove(_ entry: Entry, text: String, done: @escaping () -> Void = {}) {
        modify({ api, current in try await api.write(current, Change(entry: entry, settled: true)) }) { [weak self] in
            done()
            self?.toast = Toast(text: text)
        }
    }

    // Досрочно: сумма сверх платежа гасит долг; payment — новый платеж, если уменьшают его, а не срок
    func prepaid(_ account: Item, _ entry: Entry, payment: Int64?, done: @escaping () -> Void) {
        modify({ api, current in
            try await api.write(current, Change(entry: entry, settled: true))
            if let payment, var interest = account.interest {
                interest["payment"] = payment
                try await api.patchItem(current, account.id, ["interest": interest])
            }
        }) { [weak self] in
            done()
            self?.toast = Toast(text: "acc.early.done")
        }
    }

    // Новая стоимость вложений: разница — доход или расход «Вложения», дата обновления — сегодня (withValue)
    func updateValue(_ account: Item, now: Int64, papers: [Paper]?, id: String, done: @escaping () -> Void) {
        modify({ api, current in
            let today = Dates.day()
            let diff = now - balanceOn(current, account, today)
            var terms = account.terms ?? [:]
            terms["valued"] = today
            if let papers {
                terms["papers"] = papers.map { paper -> [String: Any] in
                    ["id": paper.id, "name": paper.name, "icon": paper.icon, "put": paper.put, "now": paper.now]
                }
            }
            try await api.patchItem(current, account.id, ["terms": terms])
            guard diff != 0 else { return }
            let system = diff > 0 ? "growth" : "loss"
            let kind: Kind = diff > 0 ? .income : .expense
            let tile = try await api.systemItem(current, system: system, name: tr("interest.growth"),
                                                color: defaultColor(kind, current.items.filter { $0.kind == kind }.count))
            var book = current
            book.items = current.items.filter { $0.id != tile.id } + [tile]
            let entry = Entry(sourceId: diff > 0 ? tile.id : account.id, targetId: diff > 0 ? account.id : tile.id, amount: abs(diff),
                              date: today, id: id, forId: account.id)
            try await api.write(book, Change(entry: entry, settled: true))
        }) { [weak self] in
            done()
            self?.toast = Toast(text: "acc.invest.updatedToast")
        }
    }

    // Не вернут: остаток — расход за этот счет, счет — в архив (withLoss и withArchived)
    func writeOff(_ account: Item, tile: String, sum: Int64, id: String, done: @escaping () -> Void) {
        modify({ api, current in
            if sum > 0 {
                let entry = Entry(sourceId: account.id, targetId: tile, amount: sum, date: Dates.day(), id: id, forId: account.id)
                try await api.write(current, Change(entry: entry, settled: true))
            }
            try await api.patchItem(current, account.id, ["archived": true, "interest": NSNull()])
        }) { [weak self] in
            done()
            self?.toast = Toast(text: "acc.screen.done")
        }
    }

    // Вклад закрыли раньше срока: потеря процентов — расход, остаток — на счет, вклад — в архив с «Отменить»
    func closeEarly(_ account: Item, to target: Item, tile: String?, lost: Int64, id: String, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            if lost > 0, let tile {
                let entry = Entry(sourceId: account.id, targetId: tile, amount: lost, date: Dates.day(), id: id, forId: account.id)
                try await api.write(current, Change(entry: entry, settled: true))
                try await reloadAfterWrite(current.id)
            }
            try await closeNow(account, to: target, done: done)
        }
    }

    // Вклад закончился, а деньги остались на нем: проценты больше не начисляются (withoutInterest)
    func dropInterest(_ account: Item, done: @escaping () -> Void) {
        modify({ api, current in try await api.patchItem(current, account.id, ["interest": NSNull(), "terms": NSNull()]) }) { [weak self] in
            done()
            self?.toast = Toast(text: "acc.end.kept")
        }
    }

    private func undoClose(_ account: String, operation: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.undoClose(current, account: account, operation: operation, rev: rev)
            toast = Toast(text: "remainder.undone")
            try await reloadAfterWrite(current.id)
        }
    }

    // Метка снимается с операций; «Отменить» возвращает ее на те же операции и повторы
    func removeTag(_ id: String, count: Int, done: @escaping () -> Void) {
        guard let current = book, !current.demo else { return }
        run { [self] in
            let rev = try await api.deleteTag(current, id)
            done()
            toast = Toast(text: "tags.deleted", plain: plural("tags.deleted", count)) { [weak self] in self?.restoreTag(id, rev: rev) }
            try await reloadAfterWrite(current.id)
        }
    }

    private func restoreTag(_ id: String, rev: Int64) {
        guard let current = book else { return }
        run { [self] in
            try await api.restoreTag(current, id, rev: rev)
            toast = Toast(text: "tags.restored")
            try await reloadAfterWrite(current.id)
        }
    }

    // «Удалить только повтор» из ленты: операция остается
    func dropRepeat(_ entry: Entry) {
        guard let id = entry.repeatRuleId else { return }
        modify({ api, current in try await api.deleteRepeat(current, id) }) { [weak self] in
            self?.toast = Toast(text: "app.repeatDeleted")
        }
    }
}

// text — ключ перевода; plain — уже готовый текст с именем или числом
struct Toast: Identifiable {
    let id = UUID()
    let text: String
    var plain: String? = nil
    var undo: (@MainActor () -> Void)? = nil
}

struct AccountRoot: View {
    @StateObject private var session = MobileSession()
    @Environment(\.scenePhase) private var phase
    // Смена языка в настройках перестраивает экран целиком
    @AppStorage(Language.key) private var language = ""
    var body: some View {
        Group {
            if let book = session.book {
                Dashboard(session: session, book: book).id(book.id)
                    .accessibilityHidden(session.locked)
                    .overlay { if session.locked { LockScreen(session: session) } }
            } else { SignIn(session: session) }
        }
        .id(language)
        .environment(\.locale, Locale(identifier: tr("mobile.lang") == "en" ? "en_GB" : "ru_RU"))
        .tint(Ink.accent)
        .modifier(SessionStatus(session: session))
        .onChange(of: phase) { _, next in
            if next == .background { session.away() }
            if next == .active { session.back() }
        }
    }
}

struct SessionStatus: ViewModifier {
    @ObservedObject var session: MobileSession
    func body(content: Content) -> some View {
        content.disabled(session.busy).overlay {
            if session.busy { ProgressView().padding().background(Ink.surface, in: Capsule()) }
        }
        .alert(tr(session.notice ?? "auth.genericError"), isPresented: Binding(
            get: { session.notice != nil }, set: { if !$0 { session.notice = nil } }
        )) { Button(tr("common.close")) { session.notice = nil } }
    }
}

private struct SignIn: View {
    @ObservedObject var session: MobileSession
    @State private var login = ""
    @State private var password = ""
    @State private var confirmation = ""
    @State private var code = ""

    var body: some View {
        let step = session.step
        let creating = step == .register || step == .reset
        VStack(alignment: .leading) {
            Text("Evercoin").font(.title).foregroundStyle(Ink.accentFg).padding(24)
            ScrollView {
                VStack(spacing: 16) {
                    if step == .ready {
                        Button(tr("settings.sync"), action: session.refresh)
                        Button(tr("lock.signOut"), action: session.logout)
                    } else {
                        if step != .totp {
                            TextField(tr("auth.login"), text: $login).textContentType(.username)
                                .textInputAutocapitalization(.never).autocorrectionDisabled()
                            SecureField(tr(creating ? "auth.newPassword" : "auth.password"), text: $password)
                                .textContentType(creating ? .newPassword : .password)
                            if creating { SecureField(tr("password.repeat"), text: $confirmation) }
                        }
                        if let key = session.setupKey {
                            Text(tr("auth.connectTotp"))
                            Text(key).font(.body.monospaced()).privacySensitive()
                        }
                        if step == .totp {
                            SecureField(tr("auth.totpCode"), text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                        } else if creating {
                            TextField(tr(step == .register ? "auth.inviteCode" : "auth.resetCode"), text: $code)
                                .textInputAutocapitalization(.characters).autocorrectionDisabled()
                        }
                        if step == .login || step == .register {
                            Toggle(tr("mobile.session"), isOn: $session.rememberLogin)
                        }
                        Button {
                            if creating && password != confirmation { session.notice = "password.mismatch" }
                            else { session.signIn(login: login, password: password, code: code) }
                        } label: {
                            Text(tr(step == .register ? "auth.createAccount" : step == .reset ? "auth.changePassword" : "auth.signIn"))
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }.buttonStyle(.borderedProminent)
                        .disabled((step != .totp && (login.isEmpty || password.isEmpty)) || (step != .login && code.isEmpty))
                        if step == .login {
                            Button(tr("auth.haveInvite")) { session.select(.register) }
                            Button(tr("auth.forgot")) { session.select(.reset) }
                            Button(tr("auth.viewDemo")) { session.demo() }.buttonStyle(.bordered)
                        } else { Button(tr("common.back")) { session.select(.login) } }
                    }
                }.textFieldStyle(.roundedBorder).controlSize(.large).padding(22)
            }.frame(maxWidth: .infinity)
                .background(Ink.surface, in: UnevenRoundedRectangle(topLeadingRadius: 24, topTrailingRadius: 24))
        }.background(Ink.accent.ignoresSafeArea())
            .onChange(of: session.step) { _, _ in password = ""; code = ""; confirmation = "" }
    }
}
