import SwiftUI

// Плитку держат и ведут на другую: доход → счет, счет → расход или другой счет — откроется новая операция.
// Подержать плитку секунду, не двигая, — режим правки: карандаш, крестик и перенос внутри папки
@MainActor
final class HomeDrag: ObservableObject {
    @Published var item: Item?
    @Published var point: CGPoint = .zero
    var tiles: [String: CGRect] = [:]
    // Видимая часть главной и все ее содержимое на экране: у края плитку везут, лента едет сама
    var viewport: CGRect = .zero
    var content: CGRect = .zero
    func under(_ point: CGPoint, except: String) -> String? {
        tiles.first { $0.key != except && $0.value.contains(point) }?.key
    }
}

// Содержимое главной: к нему прокручивает автопрокрутка
let homeContent = "home-content"

// Куда можно перетащить: как в вебе — доход на счет, счет на расход или счет
func dropPair(_ from: Item, _ to: Item) -> Bool {
    guard from.id != to.id else { return false }
    switch from.kind {
    case .income: return to.kind == .account
    case .account: return to.kind == .expense || to.kind == .account
    case .expense: return false
    }
}

// Новое место плитки внутри папки
func moveTile(_ ids: [String], _ from: String, _ to: String) -> [String] {
    guard ids.contains(from), let index = ids.firstIndex(of: to) else { return ids }
    var next = ids.filter { $0 != from }
    next.insert(from, at: min(index, next.count))
    return next
}

struct Folder: View {
    let kind: Kind
    let book: Book
    let statement: Statement
    let fold: String
    @ObservedObject var drag: HomeDrag
    let editing: Bool
    let toggle: () -> Void
    let select: (Item) -> Void
    let hold: () -> Void
    let drop: (Item, CGPoint) -> Void
    let edit: ((Item) -> Void)?
    let remove: ((Item) -> Void)?
    let add: (() -> Void)?

    var body: some View {
        let behind = kind == .income ? Ink.accent : (kind == .account ? Ink.infoSoft : Ink.warnSoft)
        let folded = !fold.isEmpty && fold != kind.rawValue
        let tiles = book.active.filter { $0.kind == kind }
        VStack(alignment: .leading, spacing: 0) {
            // Вкладка папки: открыть всю папку, нажать еще раз — вернуть все в ряд
            Button(action: toggle) {
                Text(kind.title).font(.caption.weight(.medium)).foregroundStyle(kind.ink)
                    .frame(width: 115, height: 24)
                    .background(kind.paper, in: UnevenRoundedRectangle(topLeadingRadius: 12, topTrailingRadius: 24))
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(fold == kind.rawValue ? [.isSelected, .isButton] : .isButton)
            VStack(alignment: .leading, spacing: 8) {
                if folded {
                    ScrollView(.horizontal) {
                        HStack(spacing: 3) { ForEach(tiles) { tile($0).frame(width: 84) } }.padding(.horizontal, 4)
                    }.scrollIndicators(.hidden)
                } else {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 3), count: 4), spacing: 15) {
                        ForEach(tiles) { tile($0) }
                    }.padding(.horizontal, 4)
                }
                if editing, let add {
                    Button("+ " + tr("home.add." + kind.rawValue), action: add).padding(.horizontal, 12)
                }
            }
            .padding(.vertical, 13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(kind.paper, in: UnevenRoundedRectangle(topTrailingRadius: 20))
        }.background(behind)
    }

    private func tile(_ item: Item) -> some View {
        HomeTile(item: item, book: book, statement: statement, drag: drag, editing: editing, select: select, hold: hold, drop: drop,
                 edit: edit, remove: remove)
    }
}

private struct HomeTile: View {
    let item: Item
    let book: Book
    let statement: Statement
    @ObservedObject var drag: HomeDrag
    let editing: Bool
    let select: (Item) -> Void
    let hold: () -> Void
    let drop: (Item, CGPoint) -> Void
    let edit: ((Item) -> Void)?
    let remove: ((Item) -> Void)?
    @State private var wobble = false
    @State private var pressed: Date?
    @State private var moving = false

    var body: some View {
        let unit = item.kind == .account ? item.currency : book.currency
        let value = statement.value(item)
        let converted = unit == book.currency ? nil
            : convert(value, from: unit, to: book.currency, date: statement.span.last, rates: book.rates)
        Tile(item: item, plan: statement.span.plan(item.plan), amount: value, currency: unit, converted: converted,
             mainCurrency: book.currency, colorOver: book.colorOver)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
            .opacity(drag.item?.id == item.id ? 0.35 : 1)
            .rotationEffect(.degrees(editing && wobble ? 1.5 : editing ? -1.5 : 0))
            .animation(editing ? .easeInOut(duration: 0.14).repeatForever(autoreverses: true) : .default, value: wobble)
            .onAppear { wobble = editing }
            .onChange(of: editing) { _, on in wobble = on }
            .background(GeometryReader { proxy in
                Color.clear
                    .onAppear { drag.tiles[item.id] = proxy.frame(in: .named("home")) }
                    .onChange(of: proxy.frame(in: .named("home"))) { _, frame in drag.tiles[item.id] = frame }
                    .onDisappear { drag.tiles[item.id] = nil }
            })
            .onTapGesture { if editing { edit?(item) } else { select(item) } }
            .gesture(
                LongPressGesture(minimumDuration: 0.5)
                    .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("home")))
                    .onChanged { value in
                        guard case let .second(true, change) = value else { return }
                        if pressed == nil {
                            pressed = Date()
                            // Секунда от касания: держат, не двигая, — режим правки
                            if !editing {
                                Task { @MainActor in
                                    try? await Task.sleep(nanoseconds: 500_000_000)
                                    if pressed != nil && !moving { hold() }
                                }
                            }
                        }
                        guard let change else { return }
                        if !moving && hypot(change.translation.width, change.translation.height) > 10 {
                            moving = true
                            drag.item = item
                        }
                        if moving { drag.point = change.location }
                    }
                    .onEnded { value in
                        // Точка в drag.point: пока лента ехала под неподвижным пальцем, ее сдвигала автопрокрутка
                        if moving, case .second(true, _) = value { drop(item, drag.point) }
                        pressed = nil
                        moving = false
                        drag.item = nil
                    }
            )
            .overlay(alignment: .topLeading) {
                if editing, let edit { corner("pencil", tr("assistant.edit") + " " + item.title) { edit(item) } }
            }
            .overlay(alignment: .topTrailing) {
                if editing, let remove { corner("xmark", tr("common.delete") + " " + item.title) { remove(item) } }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction(named: tr(editing ? "assistant.edit" : "nav.feed")) { if editing { edit?(item) } else { select(item) } }
    }

    private func corner(_ symbol: String, _ name: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).font(.caption2.weight(.bold)).foregroundStyle(Ink.fg2)
                .frame(width: 26, height: 26).background(Ink.surface, in: Circle()).shadow(radius: 2)
        }.buttonStyle(.plain).accessibilityLabel(name)
    }
}

// Плитка под пальцем, пока ее ведут
struct Ghost: View {
    let item: Item
    let book: Book
    let statement: Statement
    var body: some View {
        let unit = item.kind == .account ? item.currency : book.currency
        Tile(item: item, plan: statement.span.plan(item.plan), amount: statement.value(item), currency: unit, converted: nil,
             mainCurrency: book.currency, colorOver: book.colorOver)
            .frame(width: 84).scaleEffect(1.1).shadow(radius: 8).allowsHitTesting(false)
    }
}
