import CommonCrypto
import LocalAuthentication
import SwiftUI

// PBKDF2-SHA256, 100 000 раундов, 32 байта — как apps/web/src/lock.ts
func pinHash(_ pin: String, _ salt: Data) -> Data {
    var out = Data(count: 32)
    let password = Array(pin.utf8)
    let status = out.withUnsafeMutableBytes { target in
        salt.withUnsafeBytes { source in
            CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), password.map { CChar(bitPattern: $0) }, password.count,
                                 source.bindMemory(to: UInt8.self).baseAddress, salt.count,
                                 CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 100_000,
                                 target.bindMemory(to: UInt8.self).baseAddress, 32)
        }
    }
    return Int(status) == kCCSuccess ? out : Data()
}

// Face ID или Touch ID: системное окно, своих данных приложение не хранит
func biometricReady() -> Bool {
    LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
}

func biometric(_ done: @escaping @MainActor (Bool) -> Void) {
    let context = LAContext()
    context.localizedCancelTitle = tr("common.cancel")
    guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil) else {
        Task { @MainActor in done(false) }
        return
    }
    context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: tr("lock.faceId")) { ok, _ in
        Task { @MainActor in done(ok) }
    }
}

// Четыре точки и цифры; слева внизу — Face ID, справа — стереть
private struct Keypad: View {
    let code: String
    let enabled: Bool
    let bio: (() -> Void)?
    let type: (String) -> Void

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 16) {
                ForEach(0..<4, id: \.self) { i in
                    Circle().fill(Ink.accentFg.opacity(i < code.count ? 1 : 0.3)).frame(width: 14, height: 14)
                }
            }
            .padding(18)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(tr("lock.entered").replacingOccurrences(of: "{{count}}", with: String(code.count)))
            let keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", bio == nil ? "" : "bio", "0", "erase"]
            ForEach(0..<4, id: \.self) { row in
                HStack(spacing: 18) {
                    ForEach(keys[row * 3 ..< row * 3 + 3], id: \.self) { key in
                        if key.isEmpty { Color.clear.frame(width: 72, height: 72) }
                        else {
                            Button {
                                switch key {
                                case "bio": bio?()
                                case "erase": type(String(code.dropLast()))
                                default: if code.count < 4 { type(code + key) }
                                }
                            } label: {
                                Group {
                                    switch key {
                                    case "bio": Image(systemName: "faceid").font(.title2)
                                    case "erase": Image(systemName: "delete.left").font(.title2)
                                    default: Text(key).font(.system(size: 28))
                                    }
                                }
                                .frame(width: 72, height: 72)
                                .background(Ink.accentFg.opacity(0.14), in: Circle())
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(Ink.accentFg)
                            .accessibilityLabel(key == "bio" ? tr("lock.faceId") : key == "erase" ? tr("common.erase") : key)
                            .disabled(!enabled)
                        }
                    }
                }
            }
        }
    }
}

// Экран «Evercoin закрыт»: код, Face ID, «Забыли код?» — в демо сбросить код, в аккаунте выйти
struct LockScreen: View {
    @ObservedObject var session: MobileSession
    @State private var code = ""
    @State private var note = ""
    @State private var pause: Int64 = 0
    @State private var checking = false
    @State private var forgot = false

    private var bio: (() -> Void)? {
        guard session.lock.bio(session.lockScope), biometricReady() else { return nil }
        return { biometric { if $0 { session.unlock() } } }
    }

    private func type(_ value: String) {
        if pause <= 0 && !value.isEmpty { note = "" }
        guard value.count == 4 else { code = value; return }
        code = ""
        checking = true
        let lock = session.lock
        let scope = session.lockScope
        Task.detached(priority: .userInitiated) {
            let result = lock.check(scope, value)
            await MainActor.run {
                checking = false
                if result.ok { session.unlock() }
                else if result.pause > 0 { pause = result.pause }
                else { note = plural("lock.wrong", max(0, min(4, result.left))) }
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            Text(tr("lock.closed")).foregroundStyle(Ink.accentFg.opacity(0.8)).multilineTextAlignment(.center).padding(.horizontal, 24)
            Text(tr("lock.enter")).font(.title2).foregroundStyle(Ink.accentFg).padding(.top, 12)
            Text(note).foregroundStyle(Ink.accentFg).multilineTextAlignment(.center).frame(minHeight: 40).padding(8)
                .accessibilityAddTraits(.updatesFrequently)
            Keypad(code: code, enabled: !checking && pause <= 0, bio: bio, type: type)
            Button(tr("lock.forgot")) { forgot = true }.foregroundStyle(Ink.accentFg).padding()
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Ink.accent.ignoresSafeArea())
        .onAppear {
            pause = session.lock.pauseLeft(session.lockScope)
            bio?()
        }
        .task(id: pause > 0) {
            while pause > 0 {
                note = tr("lock.pause").replacingOccurrences(of: "{{seconds}}", with: String((pause + 999) / 1000))
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                pause = session.lock.pauseLeft(session.lockScope)
            }
            if note.hasPrefix(tr("lock.pause").components(separatedBy: "{{").first ?? "") { note = "" }
        }
        .alert(tr("lock.forgot"), isPresented: $forgot) {
            Button(tr(session.lockScope == "demo" ? "lock.resetCode" : "lock.signOut"), role: .destructive) { session.forgotPin() }
            Button(tr("common.cancel"), role: .cancel) {}
        }
    }
}

// «Придумайте код» → «Повторите код»; не совпали — заново
struct PinPage: View {
    @ObservedObject var session: MobileSession
    let change: Bool
    let done: () -> Void
    @State private var first: String?
    @State private var code = ""
    @State private var mismatch = false
    @State private var saving = false

    private func type(_ value: String) {
        guard value.count == 4 else { code = value; return }
        code = ""
        if first == nil { first = value; mismatch = false; return }
        if first != value { first = nil; mismatch = true; return }
        saving = true
        let lock = session.lock
        let scope = session.lockScope
        // Хеш — сотни миллисекунд: не на главном потоке
        Task.detached(priority: .userInitiated) {
            let saved = lock.set(scope, value)
            await MainActor.run {
                session.toast = Toast(text: !saved ? "passcode.saveFailed" : change ? "passcode.changed" : "passcode.set")
                done()
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Text(tr(first != nil ? "passcode.repeat" : change ? "passcode.new" : "passcode.create"))
                .font(.title2).foregroundStyle(Ink.accentFg)
            Text(tr(mismatch ? "passcode.mismatch" : first != nil ? "passcode.repeatHint" : "passcode.createHint"))
                .foregroundStyle(Ink.accentFg).multilineTextAlignment(.center).padding(12)
            Keypad(code: code, enabled: !saving, bio: nil, type: type)
        }
        .padding(.vertical, 24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(Ink.accent.ignoresSafeArea())
        .navigationTitle(tr(change ? "passcode.change" : "passcode.setButton"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

// Настройки → «Код-пароль»
struct PasscodePage: View {
    @ObservedObject var session: MobileSession
    @State private var version = 0
    @State private var pin: Bool?

    var body: some View {
        let scope = session.lockScope
        let lock = session.lock
        let _ = version
        List {
            if !lock.has(scope) {
                Section {
                    Button(tr("passcode.setButton")) { pin = false }
                } header: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(tr("passcode.notSetTitle")).font(.title3).foregroundStyle(Ink.fg)
                        Text(tr("passcode.notSetHint")).font(.subheadline).foregroundStyle(Ink.fg2)
                    }.textCase(nil).padding(.bottom, 8)
                }
            } else {
                Section {
                    Button(tr("passcode.change")) { pin = true }
                    Toggle(isOn: Binding(get: { lock.grace(scope) }, set: { lock.setGrace(scope, $0); version += 1 })) {
                        SettingText(tr("passcode.grace"), tr("passcode.graceHint"))
                    }
                    let ready = biometricReady()
                    Toggle(isOn: Binding(get: { ready && lock.bio(scope) }, set: { on in
                        if !on { lock.setBio(scope, false); version += 1 }
                        else {
                            biometric { ok in
                                if ok { lock.setBio(scope, true) }
                                session.toast = Toast(text: ok ? "passcode.bioOn" : "passcode.bioFailed")
                                version += 1
                            }
                        }
                    })) {
                        SettingText(tr("passcode.bio"), tr(ready ? "passcode.bioHint" : "passcode.bioUnavailable"))
                    }.disabled(!ready)
                } header: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(tr("passcode.on")).font(.title3).foregroundStyle(Ink.fg)
                        Text(tr("passcode.onHint")).font(.subheadline).foregroundStyle(Ink.fg2)
                    }.textCase(nil).padding(.bottom, 8)
                }
                Section {
                    Button(tr("passcode.off"), role: .destructive) {
                        lock.remove(scope)
                        session.toast = Toast(text: "passcode.turnedOff")
                        version += 1
                    }
                }
            }
        }
        .navigationTitle(tr("settings.passcode.title"))
        .navigationDestination(isPresented: Binding(get: { pin != nil }, set: { if !$0 { pin = nil } })) {
            PinPage(session: session, change: pin == true) { pin = nil; version += 1 }
        }
    }
}

// Строка настройки: название и подсказка под ним
struct SettingText: View {
    let title: String
    let hint: String
    init(_ title: String, _ hint: String = "") {
        self.title = title
        self.hint = hint
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).foregroundStyle(Ink.fg)
            if !hint.isEmpty { Text(hint).font(.footnote).foregroundStyle(Ink.fg2) }
        }
    }
}
