import Intents
import SwiftUI
import UIKit

/// The share extension's entry point. It hosts the SwiftUI sheet.
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        // The extension owns this controller. Its host app keeps its own appearance.
        overrideUserInterfaceStyle = switch PanelsAppearance.shared {
        case .system: .unspecified
        case .light: .light
        case .dark: .dark
        }
        let inputs = extensionContext?.inputItems as? [NSExtensionItem] ?? []
        let providers = inputs.flatMap { $0.attachments ?? [] }
        // A host app can name what it shares; a link uses that as its title.
        let titles = inputs.flatMap { input in (input.attachments ?? []).map { _ in input.attributedTitle?.string } }
        let intent = extensionContext?.intent as? INSendMessageIntent
        let model = ShareModel(client: SharedServerAddress.read().map { ShareClient(baseURL: $0) },
                               suggestion: intent.map { $0.conversationIdentifier ?? "" }) { [weak self] in
            self?.extensionContext?.completeRequest(returningItems: nil)
        }
        let sheet = ShareSheetView(model: model) { [weak self] in
            ShareFiles.clear()
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        }
        let host = UIHostingController(rootView: sheet)
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        Task { await model.load(providers, titles: titles) }
    }
}
