#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[ -d web/node_modules ] || (cd web && npm ci)
build=$(mktemp -d "${TMPDIR:-/tmp}/panels-offline-tests.XXXXXX")
trap 'status=$?; rm -rf "$build" || true; exit $status' EXIT
touch "$build/.metadata_never_index"
mkdir -p "$build/Sources/Panels" "$build/Tests/PanelsTests"
cp ios/Panels/Core/Networking/APIClient.swift ios/Panels/Core/Networking/ServerConnection.swift ios/Panels/Core/Networking/ResourceVersions.swift ios/Panels/Core/Networking/ResourceOwner.swift ios/Panels/Core/Networking/ResourceRead.swift ios/Panels/Core/Networking/LiveSocket.swift ios/Panels/Core/State/AppStore.swift ios/Panels/Core/Navigation/*.swift ios/Panels/Core/Persistence/*.swift ios/Panels/Models/*.swift \
  ios/Panels/Features/Conversation/Models/*.swift ios/Panels/Features/Conversation/Networking/*.swift \
  ios/Panels/Features/Conversation/Logic/*.swift ios/Panels/Features/Conversation/Video/VideoImport.swift ios/MessageSending/*.swift ios/PanelsShare/ShareModel.swift ios/PanelsShare/ShareClient.swift ios/PanelsShare/ShareItems.swift ios/Panels/Features/Conversation/State/ConversationModel.swift ios/Panels/Features/Review/ReviewAPI.swift \
  ios/Panels/Features/Review/ReviewDecision.swift ios/Panels/Features/Review/ReviewMessageDecision.swift ios/Panels/Features/Review/ReviewAskDecision.swift ios/Panels/Features/Review/ReviewSession.swift ios/Panels/Features/Review/ReviewSkips.swift ios/Panels/Features/Review/ReviewChiefMessageModel.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Pages/Models/*.swift ios/Panels/Features/Pages/Logic/*.swift ios/Panels/Features/Pages/Networking/*.swift ios/Panels/Features/Pages/State/*.swift ios/Panels/Features/Artifacts/Logic/ArtifactTarget.swift ios/Panels/Features/Artifacts/Networking/ArtifactReader.swift ios/Panels/Features/Notifications/NotificationContracts.swift ios/Panels/Features/Notifications/LiveActivityTokens.swift ios/LiveActivity/ReviewActivityContentState.swift ios/Panels/Features/Notifications/NotificationController.swift ios/Panels/Features/Notifications/Networking/NativePushAPI.swift ios/Panels/Features/Notifications/Logic/*.swift "$build/Sources/Panels/"
cp ios/Panels/Features/More/Updates/UpdateModels.swift ios/Panels/Features/More/Updates/UpdateAPI.swift ios/Panels/Features/More/Settings/SettingsModels.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Chief/ChiefAPI.swift ios/Panels/Features/Ticket/Networking/TicketAPI.swift ios/Panels/Features/Ticket/Models/TicketLifecycle.swift ios/Panels/Features/Ticket/Logic/TicketPresentation.swift "$build/Sources/Panels/"
cp ios/Panels/Features/Orchestrator/RecapAPI.swift ios/Panels/Features/Orchestrator/Logic/WorkerGroups.swift ios/Panels/Features/Artifacts/Logic/ArtifactMarkdown.swift "$build/Sources/Panels/"
cp ios/Panels/App/AppRoute.swift "$build/Sources/Panels/"
cp ios/PanelsTests/VideoPreparationTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/UpdateTests.swift "$build/Tests/PanelsTests/"
cp ios/PanelsTests/NotificationTests.swift ios/PanelsTests/ArtifactLogicTests.swift ios/PanelsTests/WorkerScreenTests.swift ios/PanelsTests/PageTests.swift ios/PanelsTests/NavigationViewTests.swift ios/PanelsTests/ResourceRefreshTests.swift ios/PanelsTests/LiveSocketTests.swift ios/PanelsTests/ReviewMessageTests.swift ios/PanelsTests/ReviewChiefMessageTests.swift ios/PanelsTests/ReviewDecisionTests.swift ios/PanelsTests/ReviewQueueTests.swift ios/PanelsTests/ReviewSkipsTests.swift ios/PanelsTests/OfflineTests.swift ios/PanelsTests/ReviewSavedWorkTests.swift ios/PanelsTests/ConversationTests.swift ios/PanelsShareTests/ShareRetryTests.swift "$build/Tests/PanelsTests/"
cp -R ios/PanelsTests/Fixtures "$build/Tests/PanelsTests/"
# The skip rule cases that the server and web tests share, at the path the test reads them from.
mkdir -p "$build/server/review_skips" && cp server/review_skips/skip_rule_cases.json "$build/server/review_skips/"
cat > "$build/Package.swift" <<'SWIFT'
// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "PanelsOfflineTests", platforms: [.macOS(.v15)], products: [.library(name: "Panels", targets: ["Panels"])], targets: [.target(name: "Panels"), .testTarget(name: "PanelsTests", dependencies: ["Panels"], resources: [.copy("Fixtures")])])
SWIFT
node ios/scripts/page-parity.cjs "$build/page-parity.json"
PANELS_PAGE_PARITY_PATH="$build/page-parity.json" PANELS_STORE_DIRECTORY="$build/store" swift test --package-path "$build" --scratch-path "$build/.build" --jobs 4 "$@"
