import Foundation
import Observation
#if canImport(UIKit)
import UIKit
#endif
import UserNotifications

@MainActor @Observable final class NotificationController {
    static let shared = NotificationController()
    var authorization: UNAuthorizationStatus = .notDetermined
    var pendingOpen: NotificationOpen?
    var routingError: String?
    var registrationMessage = "Server delivery is not connected yet."
    var requestingPermission = false
    private var deviceToken: String?
    private var registeredDevice: NativePushRegistration?
    private var registeredServer: URL?
    private var registering = false
    private var liveActivityTokens = LiveActivityTokens()
    private var registrationVersion: Int?
    private var reportScope = UUID()
    private var reports = ReviewActivityReports()
    private var reporting = false
    private var observedGeneration = 0
    var refreshInventory: ((Int) -> Void)?
    private var client: APIClient?
    private let notificationAuthorization: () async -> UNAuthorizationStatus
    private let bundleIdentifier: () -> String?
    private let registrationEnabled: Bool
    private let environment: String
    private let replyOutbox: Outbox
    private let selectedServer: () -> URL?
    private let postLocalNotification: (UNNotificationRequest) async -> Void

    init(registrationEnabled: Bool = (Bundle.main.object(forInfoDictionaryKey: "PanelsAPNsRegistrationEnabled") as? String) == "YES",
         environment: String = Bundle.main.object(forInfoDictionaryKey: "PanelsAPNsEnvironment") as? String ?? "development",
         replyOutbox: Outbox? = nil,
         notificationAuthorization: @escaping () async -> UNAuthorizationStatus = {
             await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
         },
         bundleIdentifier: @escaping () -> String? = { Bundle.main.bundleIdentifier },
         selectedServer: @escaping () -> URL? = { AppStore.configuredBaseURL },
         postLocalNotification: @escaping (UNNotificationRequest) async -> Void = { request in
             try? await UNUserNotificationCenter.current().add(request)
         }) {
        self.notificationAuthorization = notificationAuthorization
        self.bundleIdentifier = bundleIdentifier
        self.registrationEnabled = registrationEnabled
        self.environment = environment
        self.replyOutbox = replyOutbox ?? .shared
        self.selectedServer = selectedServer
        self.postLocalNotification = postLocalNotification
    }

    private var permissionAllowsDelivery: Bool {
        if authorization == .authorized || authorization == .provisional { return true }
#if canImport(UIKit)
        if authorization == .ephemeral { return true }
#endif
        return false
    }

    func refresh(using client: APIClient) async {
        if self.client?.baseURL != client.baseURL {
            reportScope = UUID()
            registrationVersion = nil
            reports = ReviewActivityReports()
            observedGeneration = 0
        }
        self.client = client
        refreshInventory?(observedGeneration)
        authorization = await notificationAuthorization()
        if permissionAllowsDelivery {
#if canImport(UIKit)
            UIApplication.shared.registerForRemoteNotifications()
#endif
            await registerTokenIfPossible()
            await reportLiveActivityIfPossible()
        } else if registrationEnabled, !registering, let registeredDevice, let registeredServer {
            // Remove the last successful registration when permission is revoked.
            // Use its original server, even if Settings selected another one.
            registering = true
            defer { registering = false }
            do {
                try await NativePushAPI(client: APIClient(baseURL: registeredServer, session: client.session)).unregister(registeredDevice)
                self.registeredDevice = nil
                self.registeredServer = nil
                self.registrationVersion = nil
                self.reportScope = UUID()
                self.reports = ReviewActivityReports()
                registrationMessage = "This device is disconnected from notifications."
            } catch { registrationMessage = "Could not disconnect this device: \(error.localizedDescription)" }
        }
    }

    func requestPermission() async {
        guard !requestingPermission else { return }
        requestingPermission = true
        defer { requestingPermission = false }
        do {
            _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
            if let client { await refresh(using: client) }
        } catch { registrationMessage = error.localizedDescription }
    }

    /// A launch with no scene, such as the one a push-to-start causes, has no foreground refresh.
    /// Register the device against the selected server, as a notification reply reaches it.
    func resumeWithoutScene() async {
        guard registrationEnabled, client == nil, let selected = selectedServer() else { return }
        client = APIClient(baseURL: selected)
        authorization = await notificationAuthorization()
#if canImport(UIKit)
        if permissionAllowsDelivery { UIApplication.shared.registerForRemoteNotifications() }
#endif
    }

    /// The Review Live Activity's tokens changed. They reach the server once this device is registered.
    func liveActivityTokensChanged(_ tokens: LiveActivityTokens) {
        liveActivityTokens = tokens
        observedGeneration = max(observedGeneration, max(tokens.observedGeneration, tokens.activities.compactMap(\.generation).max() ?? 0))
        reports.append(tokens, observedGeneration: observedGeneration)
        Task { await reportLiveActivityIfPossible() }
    }

    private func reportLiveActivityIfPossible() async {
        guard !reporting else { return }
        reporting = true
        defer { reporting = false }
        while registrationEnabled, let client, let device = registeredDevice,
              registeredServer == client.baseURL, let version = registrationVersion,
              let report = reports.next() {
            let scope = reportScope
            do {
                let response = try await NativePushAPI(client: client).reportLiveActivity(device, report.snapshot,
                    registrationVersion: version, revision: report.revision, observedGeneration: report.observedGeneration)
                guard scope == reportScope else { continue }
                reports.finish(success: true)
                if response.generation > observedGeneration {
                    observedGeneration = response.generation
                    // This must enumerate ActivityKit again, including when its last snapshot was empty.
                    refreshInventory?(observedGeneration)
                }
            } catch {
                guard scope == reportScope else { continue }
                reports.finish(success: false)
                break // Explicit refresh retries. No concurrent request can overtake this one.
            }
        }
    }

    func receivedDeviceToken(_ token: Data) {
        let next = token.map { String(format: "%02x", $0) }.joined()
        if next != deviceToken {
            reportScope = UUID()
            registrationVersion = nil
            reports = ReviewActivityReports()
        }
        deviceToken = next
        Task { await registerTokenIfPossible() }
    }

    func registrationFailed(_ error: Error) {
        registrationMessage = registrationEnabled
            ? "Apple could not register this device. Check your connection and try again."
            : "Server delivery is not connected yet."
    }

    func receivedTap(_ open: NotificationOpen?) {
        guard let open else {
            routingError = "This notification has no supported Panels destination. Open Review or Workspace to find the item."
            return
        }
        // Retained until the shell exists, including a launch from a terminated app.
        pendingOpen = open
    }

    func receivedReply(_ reply: NotificationReply?, text: String, notificationID: String) async {
        guard let reply else {
            await reportUnsentReply("This notification cannot receive a reply. Open the conversation in Panels.", notificationID: notificationID)
            return
        }
        // A text response launches the app without requiring a SwiftUI scene.
        // Read the same selected server that an ordinary launch uses.
        guard let selected = selectedServer() else {
            await reportUnsentReply("Connect to your Panels home before you reply.", notificationID: notificationID)
            return
        }
        let api = client.flatMap { LocalStore.server($0.baseURL) == LocalStore.server(selected) ? $0 : nil }
            ?? APIClient(baseURL: selected)
        do {
            try replyOutbox.enqueueNotificationReply(reply, text: text, notificationID: notificationID, api: api)
        } catch {
            await reportUnsentReply("Reply was not sent: \(error.localizedDescription)", notificationID: notificationID)
            return
        }
        // Persist first. iOS grants a short action-handling window, not a
        // repeating background worker. The foreground drainer resumes leftovers.
        await withTaskGroup(of: Void.self) { group in
            group.addTask { await self.replyOutbox.drain(api: api) }
            group.addTask { try? await Task.sleep(for: .seconds(NotificationActions.backgroundAttemptSeconds)) }
            _ = await group.next()
            group.cancelAll()
        }
    }

    private func reportUnsentReply(_ error: String, notificationID: String) async {
        routingError = error
        let content = UNMutableNotificationContent()
        content.title = "Reply not sent"
        content.body = "Your reply was not sent. Open Panels to reply."
        content.sound = .default
        // A tap opens the selected server's Review. Do not reuse an invalid or
        // different-server payload, and never place reply text or errors here.
        if let selected = selectedServer() {
            content.userInfo = ["server_url": selected.absoluteString, "route": "/#/review"]
        }
        let request = UNNotificationRequest(identifier: notificationID + ".reply-not-sent", content: content, trigger: nil)
        await postLocalNotification(request)
    }

    func consumeOpen(for serverURL: URL) -> NotificationDestination? {
        guard let open = pendingOpen else { return nil }
        pendingOpen = nil
        guard NotificationRouting.origin(serverURL.absoluteString) == open.serverURL else {
            routingError = "This notification belongs to another Panels server. Select that server in Settings, then find the item in Review or the Sidebar."
            return nil
        }
        return open.destination
    }

    private func registerTokenIfPossible() async {
        guard registrationEnabled else {
            registrationMessage = "Server delivery is not connected yet."
            return
        }
        guard let deviceToken, let client, !registering,
              permissionAllowsDelivery else { return }
        guard ["development", "production"].contains(environment), let bundleID = bundleIdentifier() else {
            registrationMessage = "Push configuration is incomplete."
            return
        }
        let device = NativePushRegistration(deviceToken: deviceToken, bundleId: bundleID, environment: environment)
        guard device != registeredDevice || client.baseURL != registeredServer || registrationVersion == nil else { return }
        registering = true
        registrationMessage = "Connecting this device…"
        do {
            let version = try await NativePushAPI(client: client).registerForLiveActivity(device)
            guard self.deviceToken == device.deviceToken, self.client?.baseURL == client.baseURL, permissionAllowsDelivery else {
                registering = false
                await registerTokenIfPossible()
                return
            }
            reportScope = UUID()
            registrationVersion = version
            reports = ReviewActivityReports()
            reports.append(liveActivityTokens, observedGeneration: observedGeneration)
            registeredDevice = device
            registeredServer = client.baseURL
            registrationMessage = "This device is registered for notifications."
            registering = false
            await reportLiveActivityIfPossible()
        } catch {
            registering = false
            registrationMessage = "Could not register this device: \(error.localizedDescription)"
        }
        // A token or server may change while registration is in flight. Refresh
        // that new pair, but leave failures to the explicit retry/next foreground.
        if self.deviceToken != device.deviceToken || self.client?.baseURL != client.baseURL {
            await registerTokenIfPossible()
        }
    }
}

#if canImport(UIKit)
final class PanelsNotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let reply = UNTextInputNotificationAction(identifier: NotificationActions.reply, title: "Reply",
            options: [.authenticationRequired], textInputButtonTitle: "Send", textInputPlaceholder: "Reply")
        center.setNotificationCategories([UNNotificationCategory(identifier: NotificationActions.messageCategory,
            actions: [reply], intentIdentifiers: [])])
        // A push-to-start can launch the app with no scene. The tokens must reach the server then too.
        NotificationController.shared.refreshInventory = { ReviewLiveActivityController.shared.refreshInventory(minimumGeneration: $0) }
        ReviewLiveActivityController.shared.watch { NotificationController.shared.liveActivityTokensChanged($0) }
        Task { await NotificationController.shared.resumeWithoutScene() }
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationController.shared.receivedDeviceToken(deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationController.shared.registrationFailed(error)
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                           withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void) {
        Task { @MainActor in completionHandler([.banner, .list, .sound]) }
    }
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                           withCompletionHandler completionHandler: @escaping @Sendable () -> Void) {
        let isDefaultTap = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        // Decode before crossing actors; UNNotificationResponse stays on its
        // callback executor. UIKit's response completion must run on main too:
        // the async protocol bridge completed off-main and crashed on resume.
        let userInfo = response.notification.request.content.userInfo
        let open = isDefaultTap ? NotificationRouting.parse(userInfo) : nil
        let text = response.actionIdentifier == NotificationActions.reply ? (response as? UNTextInputNotificationResponse)?.userText : nil
        let reply = text == nil ? nil : NotificationRouting.reply(userInfo)
        let notificationID = response.notification.request.identifier
        Task { @MainActor in
            if isDefaultTap { NotificationController.shared.receivedTap(open) }
            if let text { await NotificationController.shared.receivedReply(reply, text: text, notificationID: notificationID) }
            completionHandler()
        }
    }
}
#endif
