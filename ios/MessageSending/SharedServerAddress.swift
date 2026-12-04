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
    private static func query() -> [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: account]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    static func read() -> URL? {
        var request = query()
        request[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data, let text = String(data: data, encoding: .utf8) else { return nil }
        return URL(string: text)
    }

    /// Writes only a changed address.
    static func publish(_ url: URL) {
        guard read() != url else { return }
        let data = Data(url.absoluteString.utf8)
        guard SecItemUpdate(query() as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecItemNotFound else { return }
        var item = query()
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }
}
