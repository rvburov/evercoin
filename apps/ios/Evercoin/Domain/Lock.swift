import Foundation

// Код-пароль на устройстве, как apps/web/src/lock.ts: PBKDF2-SHA256, 100 000 раундов, соль 16 байт.
// Пять попыток без паузы, дальше пауза 30 с, она удваивается каждые пять ошибок.
// Код у демо и у аккаунта свой; при выходе из аккаунта код стирается.
// Хеш считает приложение (CommonCrypto), здесь — счет попыток и хранение
final class Lock {
    static let freeTries = 5
    static let pauseMs: Int64 = 30_000
    // Вышли ненадолго — код не спрашивают
    static let graceMs: Int64 = 3 * 60_000

    struct Check: Equatable {
        var ok: Bool
        var left = 0
        var pause: Int64 = 0
    }

    private let store: UserDefaults
    private let hash: (String, Data) -> Data
    private let now: () -> Int64

    init(store: UserDefaults, hash: @escaping (String, Data) -> Data,
         now: @escaping () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) }) {
        self.store = store
        self.hash = hash
        self.now = now
    }

    private func key(_ scope: String, _ name: String) -> String { "lock-v1." + scope + "." + name }

    func has(_ scope: String) -> Bool { store.data(forKey: key(scope, "hash")) != nil }
    // Числа и флаги читаются через NSNumber: так одинаково на iPhone и в тестах на Linux
    func grace(_ scope: String) -> Bool { (store.object(forKey: key(scope, "grace")) as? NSNumber)?.boolValue ?? true }
    func bio(_ scope: String) -> Bool { store.bool(forKey: key(scope, "bio")) }
    func setGrace(_ scope: String, _ on: Bool) { store.set(on, forKey: key(scope, "grace")) }
    func setBio(_ scope: String, _ on: Bool) { store.set(on, forKey: key(scope, "bio")) }

    @discardableResult
    func set(_ scope: String, _ pin: String) -> Bool {
        guard pin.count == 4, pin.allSatisfy({ $0.isASCII && $0.isNumber }) else { return false }
        var random = SystemRandomNumberGenerator()
        let salt = Data((0..<16).map { _ in UInt8.random(in: .min ... .max, using: &random) })
        store.set(salt, forKey: key(scope, "salt"))
        store.set(hash(pin, salt), forKey: key(scope, "hash"))
        store.removeObject(forKey: key(scope, "fails"))
        store.removeObject(forKey: key(scope, "until"))
        return true
    }

    func remove(_ scope: String) {
        for name in ["hash", "salt", "fails", "until", "grace", "bio"] { store.removeObject(forKey: key(scope, name)) }
    }

    func pauseLeft(_ scope: String) -> Int64 {
        max(0, ((store.object(forKey: key(scope, "until")) as? NSNumber)?.int64Value ?? 0) - now())
    }

    func check(_ scope: String, _ pin: String) -> Check {
        let pause = pauseLeft(scope)
        if pause > 0 { return Check(ok: false, pause: pause) }
        guard let salt = store.data(forKey: key(scope, "salt")), let saved = store.data(forKey: key(scope, "hash")) else {
            return Check(ok: false)
        }
        if same(hash(pin, salt), saved) {
            store.removeObject(forKey: key(scope, "fails"))
            store.removeObject(forKey: key(scope, "until"))
            return Check(ok: true)
        }
        let failures = store.integer(forKey: key(scope, "fails")) + 1
        let rounds = failures / Lock.freeTries
        let wait: Int64 = failures % Lock.freeTries == 0 ? Lock.pauseMs << Int64(min(rounds - 1, 20)) : 0
        store.set(failures, forKey: key(scope, "fails"))
        if wait > 0 { store.set(NSNumber(value: now() + wait), forKey: key(scope, "until")) }
        return Check(ok: false, left: Lock.freeTries - failures % Lock.freeTries, pause: wait)
    }

    // Сравнение без раннего выхода: время не подсказывает, сколько байтов совпало
    private func same(_ a: Data, _ b: Data) -> Bool {
        guard a.count == b.count else { return false }
        return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
    }
}
