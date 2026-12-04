import SwiftUI
import UIKit

/// The share extension's entry point. It hosts the SwiftUI sheet.
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let model = ShareModel(client: SharedServerAddress.read().map { ShareClient(baseURL: $0) }) { [weak self] in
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
        Task { await model.load(providers) }
    }
}
