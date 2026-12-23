import Foundation
import Security

enum SessionVault {
    private static var key: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: (Bundle.main.bundleIdentifier ?? "Evercoin") + ".session.v1",
         kSecAttrAccount as String: "current"]
    }
    // A Keychain record can outlive an uninstall. A fresh install ignores stale credentials.
    private static let marker = "remember-session-v1"
    static func remove() {
        UserDefaults.standard.removeObject(forKey: marker)
        SecItemDelete(key as CFDictionary)
    }
    static func save(_ data: Data) throws {
        remove()
        var fields = key
        fields[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        fields[kSecValueData as String] = data
        guard SecItemAdd(fields as CFDictionary, nil) == errSecSuccess else { throw APIFailure(key: "mobile.sessionError") }
        UserDefaults.standard.set(true, forKey: marker)
    }
    static func read() -> Data? {
        guard UserDefaults.standard.bool(forKey: marker) else { return nil }
        var fields = key
        fields[kSecReturnData as String] = true
        fields[kSecMatchLimit as String] = kSecMatchLimitOne
        var data: CFTypeRef?
        guard SecItemCopyMatching(fields as CFDictionary, &data) == errSecSuccess else { return nil }
        return data as? Data
    }
}
