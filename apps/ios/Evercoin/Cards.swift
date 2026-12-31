import SwiftUI

// Карточка ответа помощника, как CardBody и CardFoot в apps/web/src/AssistantCard.tsx:
// статус, итог, «Как понял», строки на объект или шаги, выбор, варианты ответа, кнопки
private let rowsShown = 5

private func tone(_ name: String) -> Color { name == "plus" ? Ink.incomeInk : name == "minus" ? Ink.expenseInk : Ink.fg }

// Плашка статуса: зеленая — сделано и предложение, желтая — ждет и уточняю, серая — отменено, красная — не сделаю
private func statusColors(_ status: String) -> (Color, Color) {
    switch status {
    case "ask", "wait": return (Ink.warnSoft, Ink.warnInk)
    case "deleted", "cancelled", "undone": return (Ink.surface, Ink.fg2)
    case "refused": return (Ink.expense.opacity(0.15), Ink.expenseInk)
    default: return (Ink.accentSoft, Ink.positiveInk)
    }
}

private func chatDate(_ at: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: at) ?? ISO8601DateFormatter().date(from: at)
}

private func monthName(_ month: Int) -> String {
    let formatter = DateFormatter()
    formatter.locale = locale()
    return formatter.standaloneMonthSymbols[max(0, min(11, month - 1))].lowercased()
}

private func locale() -> Locale { Locale(identifier: tr("mobile.lang") == "en" ? "en_GB" : "ru_RU") }

// Операция строкой, как в ленте: круг статьи, статья, «счет · дата», сумма
private struct OpLine {
    let kind: String
    let main: Item?
    let name: String
    let sub: String
    let sum: String
    let tone: Color

    init(_ entry: Entry, _ book: Book, day: String) {
        let source = book.items.first { $0.id == entry.sourceId }
        let target = book.items.first { $0.id == entry.targetId }
        kind = source?.kind == .income ? "income" : target?.kind == .expense ? "expense" : "transfer"
        main = kind == "expense" ? target : source
        let via = kind == "income" ? target : source
        let value = money(entry.amount, exact: true, currency: via?.currency ?? book.currency)
        var parts = [kind == "transfer" ? (source?.title ?? "") + " → " + (target?.title ?? "") : via?.title ?? ""]
        if entry.date != day, let date = Dates.iso.date(from: entry.date) {
            let formatter = DateFormatter()
            formatter.locale = locale()
            formatter.dateFormat = "d MMM"
            parts.append(formatter.string(from: date))
        }
        name = kind == "transfer" ? tr("feed.transfer") : main?.title ?? ""
        sub = parts.joined(separator: " · ")
        sum = kind == "income" ? "+" + value : kind == "expense" ? "−" + value : value
        tone = kind == "income" ? Ink.incomeInk : kind == "expense" ? Ink.expenseInk : Ink.fg
    }
}

private struct Mark: View {
    let item: Item?
    var glyph = ""
    var body: some View {
        if let item { ItemCircle(item: item, color: item.kind == .account ? Ink.account : nil, size: 30) }
        else {
            Text(glyph == "tag" ? "#" : glyph == "ask" ? "?" : glyph == "fx" ? "¤" : "").foregroundStyle(Ink.accentFg)
                .frame(width: 30, height: 30).background(Ink.idle, in: Circle())
        }
    }
}

private struct Bar: View {
    let share: Double
    let color: Color
    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Ink.surface)
                Capsule().fill(color).frame(width: proxy.size.width * min(1, max(0, share)))
            }
        }.frame(height: 6).padding(.top, 4)
    }
}

// План статьи за месяц полосой: «Кафе за ноябрь 14 950 из 12 000 ₽»
private struct PlanBar: View {
    let item: Item
    let month: String
    let book: Book
    var body: some View {
        if item.plan > 0, item.kind != .account, month.count == 7, let first = Dates.iso.date(from: month + "-01") {
            let spent = Statement(items: book.items, entries: book.entries, month: month, currency: book.currency, rates: book.rates).value(item)
            let over = item.kind == .expense && spent > item.plan
            let name = monthName(Dates.calendar.component(.month, from: first))
            VStack(spacing: 0) {
                HStack {
                    Text(tr("assistant.card.barLabel").replacingOccurrences(of: "{{name}}", with: item.title)
                        .replacingOccurrences(of: "{{month}}", with: name)).font(.footnote).foregroundStyle(Ink.fg2)
                    Spacer()
                    Text(tr("assistant.card.barValue")
                        .replacingOccurrences(of: "{{spent}}", with: String(money(spent, currency: book.currency).dropLast(sign(book.currency).count + 1)))
                        .replacingOccurrences(of: "{{plan}}", with: money(item.plan, currency: book.currency)))
                        .font(.footnote.weight(.medium))
                }
                Bar(share: Double(spent) / Double(item.plan), color: over ? Ink.expense : item.kind == .income ? Ink.income : Ink.positive)
            }.padding(.vertical, 6)
        }
    }
}

private struct Chips: View {
    let values: [String]
    let mark: String
    var body: some View {
        if !values.isEmpty {
            ScrollView(.horizontal) {
                HStack(spacing: 6) {
                    Text(mark).foregroundStyle(Ink.fg3)
                    ForEach(values, id: \.self) { value in
                        Text(value).font(.footnote).foregroundStyle(Ink.fg2).padding(.horizontal, 8).padding(.vertical, 3)
                            .background(Ink.surface, in: RoundedRectangle(cornerRadius: 10))
                    }
                }
            }.scrollIndicators(.hidden).padding(.vertical, 4)
        }
    }
}

// Что делает человек с карточкой: ответ, подтверждение, переход
struct CardActions {
    let act: (String, Fields) -> Void
    let option: (Fields) -> Void
    let open: (String) -> Void
    let edit: (Entry) -> Void
}

struct Bubble: View {
    let row: ChatRow
    @ObservedObject var session: MobileSession
    let book: Book
    let actions: CardActions
    @State private var all = false
    @State private var chosen: [String: String] = [:]
    // «Другое…»: все статьи или счета этого вида
    @State private var picking: Fields?

    var body: some View {
        if row.who == "me" {
            HStack {
                Spacer(minLength: 28)
                VStack(alignment: .leading, spacing: 4) {
                    let file = row.body.child("file")
                    if !file.isEmpty {
                        Text(file.string("name").isEmpty ? tr("assistant.file.word") : file.string("name")).font(.footnote).foregroundStyle(Ink.fg2)
                    }
                    if !row.body.string("text").isEmpty { Text(row.body.string("text")) }
                }.padding(12).background(Ink.accentSoft, in: RoundedRectangle(cornerRadius: 18))
            }.padding(.vertical, 5)
        } else { card }
    }

    @ViewBuilder private var card: some View {
        let card = row.card
        let day = chatDate(row.at).map { Dates.iso.string(from: $0) } ?? ""
        let opId = card.string("op").isEmpty ? row.entry : card.string("op")
        let entry = book.entries.first { $0.id == opId } ?? book.plans.first { $0.id == opId }
        let status = !card.string("status").isEmpty ? card.string("status") : entry != nil && row.state.isEmpty ? "recorded" : ""
        let line = entry.map { OpLine($0, book, day: day) }
        let rows = card.rows("rows")
        let single = status != "wait" && status != "idea" && (line != nil ||
            (rows.count == 1 && !rows[0].string("op").isEmpty && card["feed"] == nil && card["steps"] == nil))
        let sms = row.id.hasPrefix("sms-")
        let recorded = line.map { tr("assistant.recorded." + $0.kind) + (sms ? " " + tr("assistant.card.fromSms") : "") }
        let statusLine = status == "recorded" && recorded != nil ? recorded!
            : single && !card.string("title").isEmpty ? card.string("title")
            : !status.isEmpty ? tr("assistant.card.status." + status) : ""
        let faded = ["deleted", "cancelled", "undone"].contains(status)
        let title = single ? "" : !card.string("title").isEmpty ? card.string("title")
            : card["total"] != nil || card["rank"] != nil ? "" : row.title
        let textFirst = status == "ask" || status == "refused"
        let say = row.reply.string("text")
        let open = !row.kind.isEmpty && row.state.isEmpty
        VStack(alignment: .leading, spacing: 6) {
            if !statusLine.isEmpty {
                let colors = statusColors(status)
                Text(statusLine).font(.footnote.weight(.medium)).foregroundStyle(colors.1)
                    .padding(.horizontal, 10).padding(.vertical, 4).background(colors.0, in: RoundedRectangle(cornerRadius: 10))
            }
            if !title.isEmpty {
                Text(title + (card.string("sum").isEmpty ? "" : " · " + card.string("sum"))).font(.headline)
            }
            if !card.child("total").isEmpty {
                let total = card.child("total")
                HStack(alignment: .lastTextBaseline) {
                    Text(total.string("label")).foregroundStyle(Ink.fg2)
                    Spacer()
                    Text(total.string("value")).font(.title3.weight(.medium)).foregroundStyle(tone(total.string("tone")))
                }
            }
            if !card.string("note").isEmpty { Text(card.string("note")).font(.footnote).foregroundStyle(Ink.fg2) }
            if textFirst && !say.isEmpty { Text(say) }
            if !card.rows("plate").isEmpty {
                HStack(spacing: 2) {
                    ForEach(card.rows("plate").indices, id: \.self) { index in
                        let cell = card.rows("plate")[index]
                        VStack(spacing: 1) {
                            Text(cell.string("label")).font(.caption2).foregroundStyle(Ink.fg2)
                            Text(cell.string("value")).font(.footnote.weight(.medium)).foregroundStyle(tone(cell.string("tone")))
                        }.lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity)
                    }
                }
            }
            Chips(values: card["cond"] as? [String] ?? [], mark: "⚲")
            if let line, let entry {
                Button { actions.edit(entry) } label: {
                    HStack(spacing: 10) {
                        Mark(item: line.main)
                        VStack(alignment: .leading) {
                            Text(line.name).lineLimit(1).foregroundStyle(Ink.fg)
                            Text(line.sub).font(.caption).foregroundStyle(Ink.fg2).lineLimit(1)
                        }
                        Spacer()
                        Text(line.sum).font(.body.weight(.medium)).foregroundStyle(line.tone)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
                if line.kind != "transfer" && !faded, let main = line.main { PlanBar(item: main, month: String(entry.date.prefix(7)), book: book) }
            }
            if let item = book.items.first(where: { $0.id == card.child("bar").string("item") }) {
                PlanBar(item: item, month: card.child("bar").string("month"), book: book)
            }
            // Запись уже не найти в книге — прежние строки «ключ: значение»
            if status == "recorded" && line == nil && rows.isEmpty {
                ForEach(Array((row.body["facts"] as? [[String]] ?? []).enumerated()), id: \.offset) { _, pair in
                    HStack(spacing: 4) {
                        Text((pair.first ?? "") + ":").foregroundStyle(Ink.fg2)
                        Text(pair.count > 1 ? pair[1] : "").foregroundStyle(tone(pair.count > 2 ? pair[2] : ""))
                    }
                }
            }
            if !card.child("rank").isEmpty { rank(card.child("rank")) }
            let shown = all ? rows : Array(rows.prefix(rows.count > rowsShown + 1 ? rowsShown : rows.count))
            ForEach(shown.indices, id: \.self) { index in rowLine(shown[index], faded: faded) }
            if !card.string("rest").isEmpty { Text(card.string("rest")).font(.footnote).foregroundStyle(Ink.fg2) }
            if rows.count > shown.count { Button(plural("assistant.card.more", rows.count - shown.count)) { all = true } }
            ForEach(card.rows("diff").indices, id: \.self) { index in
                let diff = card.rows("diff")[index]
                HStack(spacing: 4) {
                    Text(diff.string("label")).font(.footnote).foregroundStyle(Ink.fg2)
                    if !diff.string("was").isEmpty { Text(diff.string("was")).strikethrough().foregroundStyle(Ink.fg3); Text("→").foregroundStyle(Ink.fg3) }
                    Text(diff.string("now")).font(.body.weight(.medium))
                }
            }
            ForEach(card.rows("steps").indices, id: \.self) { index in
                let step = card.rows("steps")[index]
                HStack(alignment: .top, spacing: 10) {
                    Text(String(index + 1)).font(.caption).foregroundStyle(Ink.accent).frame(width: 22, height: 22)
                        .background(Ink.accentSoft, in: Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text(step.string("title") + (step.string("sum").isEmpty ? "" : " · " + step.string("sum"))).font(.body.weight(.medium))
                        if !step.string("sub").isEmpty { Text(step.string("sub")).font(.footnote).foregroundStyle(Ink.fg2) }
                        if let move = step["move"] as? [String], move.count == 2 {
                            Text(name(move[0]) + " → " + name(move[1])).font(.footnote).foregroundStyle(Ink.fg2)
                        }
                    }
                }
            }
            if open && row.kind == "confirm" { choose }
            if !textFirst && !say.isEmpty { Text(say) }
            Chips(values: card["basis"] as? [String] ?? [], mark: "∑")
            if !row.options.isEmpty && status != "cancelled" && row.state.isEmpty { options }
            let learned = (card["learned"] as? [String] ?? []).compactMap { id in book.memories.first { $0.id == id } }
            if !learned.isEmpty && !faded {
                Button(tr("memory.learned") + " " + learned.map { $0.name + " — " + ($0.itemId.map(name) ?? "") }.joined(separator: ", ")) {
                    actions.open("memory")
                }.font(.footnote)
            }
            if open && row.kind == "confirm" {
                HStack {
                    Button(card.string("button").isEmpty ? tr("assistant.confirm") : card.string("button")) {
                        actions.act("confirm", chosen.isEmpty ? [:] : ["choices": chosen])
                    }
                    .buttonStyle(.borderedProminent).tint(card["danger"] as? Bool == true ? Ink.expense : Ink.accent)
                    .disabled(session.busy || !row.choices.allSatisfy { chosen[$0.string("key")] != nil })
                    Button(tr(sms || card["skip"] as? Bool == true ? "assistant.card.noRecord" : "common.cancel")) { actions.act("cancel", [:]) }
                        .disabled(session.busy)
                }
            }
            if open && row.kind == "ask" { Button(tr("common.cancel")) { actions.act("cancel", [:]) }.disabled(session.busy) }
            if open && row.kind == "file" { ExportButton(session: session, book: book, format: "csv", action: row.key) }
            if card["stats"] != nil { Button(tr("assistant.card.stats")) { actions.open("stats") } }
            if !card.child("open").isEmpty {
                let target = card.child("open").string("to")
                Button(tr(target == "archive" ? "assistant.card.openArchive" : target == "memory" ? "assistant.card.openMemory"
                          : "assistant.card.openHome")) { actions.open(target) }
            }
            // Низ: «Изменить», «Отменить до …» и время
            HStack(spacing: 12) {
                if let entry, status != "undone", book.entries.contains(where: { $0.id == entry.id }) {
                    Button(tr("assistant.edit")) { actions.edit(entry) }
                }
                if open && row.kind == "undo" {
                    Button(tr("assistant.undo")) { actions.act("undo", [:]) }.disabled(session.busy)
                    if entry == nil, let date = chatDate(row.at), let until = Dates.calendar.date(byAdding: .day, value: 7, to: date) {
                        Text(tr("assistant.card.until").replacingOccurrences(of: "{{date}}", with: until.formatted(.dateTime.day().month(.twoDigits))))
                            .font(.caption).foregroundStyle(Ink.fg3)
                    }
                }
                if !row.state.isEmpty {
                    Text(tr(row.state == "cancelled" ? "assistant.stateCancelled" : row.state == "undone" ? "assistant.stateUndone" : "assistant.stateConfirmed"))
                        .font(.caption).foregroundStyle(Ink.fg2)
                }
                Spacer()
                if let date = chatDate(row.at) {
                    Text(date.formatted(date: .omitted, time: .shortened)).font(.caption2).foregroundStyle(Ink.fg3)
                }
            }.font(.subheadline)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Ink.surface2, in: RoundedRectangle(cornerRadius: 18))
        .padding(.vertical, 5)
    }

    private func name(_ id: String) -> String { book.items.first { $0.id == id }?.title ?? tr(id) }

    @ViewBuilder private func rank(_ rank: Fields) -> some View {
        HStack {
            Text(rank.string("label")).foregroundStyle(Ink.fg2)
            Spacer()
            Text(rank.string("total")).font(.body.weight(.medium))
        }
        let ranked = rank.rows("rows")
        let top = ranked.map { ($0["share"] as? NSNumber)?.doubleValue ?? 0 }.max().flatMap { $0 > 0 ? $0 : nil } ?? 1
        ForEach(ranked.indices, id: \.self) { index in
            let one = ranked[index]
            let share = (one["share"] as? NSNumber)?.doubleValue ?? 0
            let item = book.items.first { $0.id == one.string("item") }
            HStack(spacing: 10) {
                Mark(item: item, glyph: "tag")
                VStack(alignment: .leading, spacing: 2) {
                    Text(one.string("name")).lineLimit(1)
                    Bar(share: share / top, color: item?.kind == .account ? Ink.account : item.map { Ink.of($0.color) } ?? Ink.idle)
                    HStack {
                        Text(one.string("sum")).font(.footnote)
                        Spacer()
                        Text((share * 100).formatted(.number.precision(.fractionLength(1)).locale(locale())) + "%").font(.caption).foregroundStyle(Ink.fg2)
                    }
                }
            }
        }
        if !rank.string("rest").isEmpty { Text(rank.string("rest")).font(.footnote).foregroundStyle(Ink.fg2) }
    }

    @ViewBuilder private func rowLine(_ one: Fields, faded: Bool) -> some View {
        let item = book.items.first { $0.id == one.string("item") }
        let op = book.entries.first { $0.id == one.string("op") }
        let content = VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Mark(item: item, glyph: one.string("glyph"))
                VStack(alignment: .leading, spacing: 1) {
                    Text(one.string("name")).lineLimit(2).foregroundStyle(one["muted"] as? Bool == true || faded ? Ink.fg3 : Ink.fg)
                    if !one.string("sub").isEmpty { Text(one.string("sub")).font(.caption).foregroundStyle(Ink.fg2).lineLimit(1) }
                }
                Spacer()
                if !one.string("tag").isEmpty {
                    let tag = one.string("tag")
                    Text(tr(tag == "delete" ? "assistant.card.tag.delete" : tag == "archive" ? "assistant.card.tag.archive" : "assistant.card.tag.choose"))
                        .font(.caption).foregroundStyle(Ink.warnInk)
                } else if !one.string("now").isEmpty {
                    VStack(alignment: .trailing, spacing: 0) {
                        if !one.string("was").isEmpty { Text(one.string("was")).font(.caption).strikethrough().foregroundStyle(Ink.fg3) }
                        Text(one.string("now")).font(.body.weight(.medium))
                    }
                } else if !one.string("sum").isEmpty {
                    VStack(alignment: .trailing, spacing: 0) {
                        Text(one.string("sum")).font(.body.weight(.medium)).foregroundStyle(tone(one.string("tone")))
                        if !one.string("alt").isEmpty { Text(one.string("alt")).font(.caption2).foregroundStyle(Ink.fg3) }
                    }
                }
            }
            if let bar = one["bar"] as? NSNumber {
                Bar(share: bar.doubleValue, color: one["over"] as? Bool == true ? Ink.expense : one["limit"] as? Bool == true ? Ink.account : Ink.positive)
            }
        }
        if let op, !faded {
            Button { actions.edit(op) } label: { content.contentShape(Rectangle()) }.buttonStyle(.plain)
        } else { content }
    }

    @ViewBuilder private var choose: some View {
        ForEach(row.choices.indices, id: \.self) { index in
            let ask = row.choices[index]
            let key = ask.string("key")
            VStack(alignment: .leading, spacing: 6) {
                Text("⚠ " + ask.string("text")).font(.body.weight(.medium))
                ForEach(ask.rows("groups").indices, id: \.self) { g in
                    let group = ask.rows("groups")[g]
                    if !group.string("title").isEmpty { Text(group.string("title")).font(.caption).foregroundStyle(Ink.fg2) }
                    Flow {
                        ForEach(group.rows("options").indices, id: \.self) { o in
                            let option = group.rows("options")[o]
                            let value = option.string("value").isEmpty ? option.string("label") : option.string("value")
                            let on = chosen[key] == value
                            Button {
                                if on && key.hasPrefix("review:") { chosen[key] = nil } else { chosen[key] = value }
                            } label: {
                                Text((on ? "✓ " : "") + option.string("label")).font(.subheadline)
                            }.buttonStyle(.bordered).tint(on ? Ink.accent : Ink.fg2)
                        }
                    }
                }
            }
            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(Ink.warnSoft, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    @ViewBuilder private var options: some View {
        Flow {
            ForEach(row.options.indices, id: \.self) { index in
                let option = row.options[index]
                Button {
                    if option["pick"] != nil { picking = option } else { actions.option(option) }
                } label: {
                    HStack(spacing: 6) {
                        if let item = book.items.first(where: { $0.id == option.string("item") }) { ItemCircle(item: item, size: 20) }
                        Text(option.string("label")).font(.subheadline)
                    }
                }.buttonStyle(.bordered).disabled(session.busy)
            }
        }
        if let other = picking {
            let kind = other.string("pick")
            Flow {
                ForEach(book.active.filter { $0.kind.rawValue == kind || (kind == "source" && $0.kind != .expense) }) { item in
                    Button(item.title) {
                        picking = nil
                        actions.option(["label": item.title, "item": item.id])
                    }.buttonStyle(.bordered).font(.subheadline).disabled(session.busy)
                }
            }
        }
    }
}

// Кнопки в несколько строк: сколько влезет в ширину
struct Flow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width { x = 0; y += line + spacing; line = 0 }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX { x = bounds.minX; y += line + spacing; line = 0 }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}
