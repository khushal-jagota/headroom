import Foundation
import Security

/// The home address that the app saved, kept where the share sheet can read it.
/// Both targets list the same keychain access group, named in their Info.plist.
enum SharedServerAddress {
    private static let service = "Panels home address"
    private static let account = "baseURL"

    private static var accessGroup: String? {
        Bundle.main.object(forInfoDictionaryKey: "PanelsKeychainGroup") as? String
    }
    private static func query(_ key: String) -> [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: key]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    static func read() -> URL? {
        guard let data = data(for: account), let text = String(data: data, encoding: .utf8) else { return nil }
        return URL(string: text)
    }

    static func data(for key: String) -> Data? {
        var request = query(key)
        request[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return data
    }

    /// Writes only a changed address.
    static func publish(_ url: URL) {
        guard read() != url else { return }
        write(Data(url.absoluteString.utf8), for: account)
    }

    static func write(_ data: Data, for key: String) {
        guard SecItemUpdate(query(key) as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecItemNotFound else { return }
        var item = query(key)
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }
}
