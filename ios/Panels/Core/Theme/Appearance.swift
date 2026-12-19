import SwiftUI

enum PanelsAppearance: String, CaseIterable {
    case system, light, dark

    static let key = "panels.appearance"

    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }

    // The share extension has separate defaults. Use the same channel as its saved portraits.
    static var shared: Self {
        guard let data = SharedServerAddress.data(for: key) else { return .system }
        return Self(rawValue: String(decoding: data, as: UTF8.self)) ?? .system
    }

    func publish() {
        if self != Self.shared { SharedServerAddress.write(Data(rawValue.utf8), for: Self.key) }
    }
}

extension Color {
    /// Keep the pair dynamic in both SwiftUI and UIKit (including attributed text).
    init(dark: Color, light: Color) {
        let darkColor = UIColor(dark), lightColor = UIColor(light)
        self.init(uiColor: UIColor { traits in
            (traits.userInterfaceStyle == .dark ? darkColor : lightColor).resolvedColor(with: traits)
        })
    }

    init(dark: UInt32, light: UInt32) {
        self.init(dark: Color(hex: dark), light: Color(hex: light))
    }
}

/// Colors shared by the app and its share sheet, from assets/tokens.css.
enum PanelsTheme {
    static let lift = Color(dark: 0xffffff, light: 0x282014)
    static let ink = Color(dark: 0x111318, light: 0xfaf9f6)
    static let accent = Color(dark: 0x9aadd2, light: 0x4c67a6)

    enum Web {
        static let surface = Color(dark: 0x121212, light: 0xfaf9f6)
        static let surface2 = Color(dark: 0x1a1a1a, light: 0xf2f0ea)
        static let composer = Color(dark: 0x2a2a2a, light: 0xffffff)
        static let strong = Color(dark: 0xececec, light: 0x1f1e1c)
        static let text = Color(dark: 0xdadada, light: 0x34322e)
        static let secondary = Color(dark: 0xa7a7a7, light: 0x625e57)
        static let tertiary = Color(dark: 0x8c8c8c, light: 0x716c64)
        static let border = lift.opacity(0.08)
        static let errorSurface = Color(dark: 0x382226, light: 0xf6e2df)
        static let errorText = Color(dark: 0xf0c9c6, light: 0xb2483f)
        static let error = Color(dark: 0xc97c77, light: 0xb2483f)
        static let accent = PanelsTheme.accent
    }
}
