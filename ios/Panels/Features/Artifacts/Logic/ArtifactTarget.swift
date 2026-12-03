import Foundation

/// A managed file's real owner can differ from the catalog it was linked from.
struct ArtifactTarget: Hashable, Identifiable, Sendable {
    let owner: ArtifactOwner
    let path: String
    let title: String
    var id: String { "\(owner.kind.rawValue):\(owner.id):\(path)" }

    static func isSafePath(_ path: String) -> Bool {
        !path.isEmpty && !path.contains("\\") &&
        path.range(of: "%25|%2e|%2f|%5c", options: [.regularExpression, .caseInsensitive]) == nil &&
        !path.split(separator: "/", omittingEmptySubsequences: false).contains { $0.isEmpty || $0 == "." || $0 == ".." }
    }

    static func isRetiredGoalURL(_ url: URL, baseURL: URL) -> Bool {
        guard url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port else { return false }
        if url.path.hasPrefix("/files/goals/") { return true }
        guard let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
              let preview = URLComponents(string: fragment), preview.path == "/preview" else { return false }
        return preview.queryItems?.contains { $0.name == "source" && $0.value == "goal" } == true
    }

    static func from(_ url: URL, baseURL: URL, title: String? = nil) -> Self? {
        guard url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port else { return nil }
        if let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
           let preview = URLComponents(string: fragment), preview.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == "preview" {
            let query = preview.queryItems ?? []
            func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
            let source = value("source")
            let kind: ArtifactOwner.Kind = source == "ticket" ? .ticket : .manager
            let ownerKey = source == "ticket" ? "ticket" : source == "sprint-item" ? "item" : "manager"
            guard ["ticket", "manager", "sprint-item"].contains(source ?? ""),
                  let id = value(ownerKey), isSafePath(id), !id.contains("/"),
                  let path = value("path"), isSafePath(path) else { return nil }
            return Self(owner: .init(kind: kind, id: id), path: path, title: title ?? (path as NSString).lastPathComponent)
        }
        let parts = url.path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count >= 5, parts[1] == "files",
              let kind = ["tickets": ArtifactOwner.Kind.ticket, "managers": .manager, "sprint-items": .manager][String(parts[2])] else { return nil }
        let id = String(parts[3])
        let path = parts.dropFirst(4).joined(separator: "/")
        guard isSafePath(id), !id.contains("/"), isSafePath(path) else { return nil }
        return Self(owner: .init(kind: kind, id: id), path: path, title: title ?? url.lastPathComponent)
    }

    static func from(entry: ArtifactEntry, owner: ArtifactOwner, baseURL: URL) -> Self? {
        if let href = entry.href {
            guard let url = URL(string: href, relativeTo: baseURL)?.absoluteURL else { return nil }
            return from(url, baseURL: baseURL, title: entry.label)
        }
        return nil
    }

    func previewURL(baseURL: URL) -> URL {
        var preview = URLComponents()
        preview.path = "/preview"
        preview.queryItems = [URLQueryItem(name: "source", value: owner.kind.rawValue),
                              URLQueryItem(name: owner.kind.rawValue, value: owner.id),
                              URLQueryItem(name: "path", value: path)]
        var result = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        result.percentEncodedFragment = preview.string
        return result.url!
    }
    var kind: ArtifactKind { ArtifactKind(path: path) }
}

/// Where a link from an artifact goes. Pages on the Panels server stay in the viewer, as in
/// a browser. Outside web pages go to Safari; email, phone and app links go to the system.
enum ArtifactLink {
    /// Schemes a page uses for its own content, including its saved copy's `panels-artifact`.
    private static let pageSchemes: Set<String> = ["about", "data", "blob", "javascript", "panels-artifact"]

    /// True when the link leaves the viewer for Safari or another app.
    static func leavesViewer(_ url: URL, baseURL: URL) -> Bool {
        let scheme = url.scheme?.lowercased() ?? ""
        if isWeb(url) { return !sameServer(url, baseURL) }
        return !scheme.isEmpty && !pageSchemes.contains(scheme)
    }

    enum Route: Equatable { case stay, outside, blocked }

    /// What the web view does with a navigation. `inPage` is the page itself or a new window,
    /// not a frame inside the page. Only a tap opens an app, email or phone link; a script
    /// cannot. An outside web page goes to Safari, but a frame keeps its outside content.
    static func route(_ url: URL, baseURL: URL, inPage: Bool, tapped: Bool) -> Route {
        guard leavesViewer(url, baseURL: baseURL) else { return .stay }
        if isWeb(url) { return inPage ? .outside : .stay }
        return tapped ? .outside : .blocked
    }

    static func isWeb(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased() ?? "") }

    /// The app screen that a link to a Panels page names, such as `/#/workspace/<ticket>`.
    /// A link written `#/workspace/<ticket>` resolves against the artifact's own address,
    /// so only the fragment counts.
    static func screen(_ url: URL, baseURL: URL) -> NotificationDestination? {
        guard sameServer(url, baseURL),
              let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
              fragment.hasPrefix("/") else { return nil }
        return NotificationRouting.destination("#" + fragment)
    }

    private static func sameServer(_ url: URL, _ baseURL: URL) -> Bool {
        url.scheme?.lowercased() == baseURL.scheme?.lowercased()
            && url.host?.lowercased() == baseURL.host?.lowercased() && port(url) == port(baseURL)
    }
    /// `https://host:443` and `https://host` are the same server.
    private static func port(_ url: URL) -> Int? {
        url.port ?? ["https": 443, "http": 80][url.scheme?.lowercased() ?? ""]
    }
}

enum ArtifactKind: Equatable, Sendable {
    case html, markdown, image, text, file
    init(path: String) {
        switch (path as NSString).pathExtension.lowercased() {
        case "html", "htm", "svg": self = .html
        case "md", "markdown": self = .markdown
        case "png", "jpg", "jpeg", "heic", "heif", "webp", "bmp", "avif": self = .image
        case "txt", "json", "jsonl", "csv", "tsv", "log", "yaml", "yml", "swift", "py", "css", "js": self = .text
        default: self = .file
        }
    }
    var symbol: String {
        switch self {
        case .html: "chevron.left.forwardslash.chevron.right"
        case .markdown, .text: "doc.text"
        case .image: "photo"
        case .file: "doc"
        }
    }
}
