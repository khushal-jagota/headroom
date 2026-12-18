# Signed desktop update proof

Dispatch **Desktop app** for the Ticket branch with `private_feed_url` set to `http://127.0.0.1:18769/`. The workflow creates signed, notarized builds A, B, and C. It publishes no release. The ZIP serves updates and the DMG serves first installation.

The signed proof uses one disposable hosted Mac for each case. It starts A with an isolated loopback feed and a test peer that serves the Update API. The peer keeps the same bridge requirement and controls when the server and machine report success.

- **Combined.** Let A check a feed with no newer release. Publish C while A remains open. Open Update from the sidebar and confirm. Check that the app waits for the server and then the selected machine. Reload the progress screen in between. Check that the app installs and relaunches directly into C.
- **Quit.** Start a second copy of A while the selected machine updates. Check that the second process exits. Quit the original copy. Reopen A and check that it waits for the same machine.
- **Late.** Confirm with no Mac offer. Publish C while the machine updates.
- **Quit and late.** Lose the server reply after acceptance. Exit A and reopen it while the server is unavailable. Restore contact and publish C during the machine step. In all three cases check for one server install request and a restart into C.
- **Disconnect.** Close the socket before the response headers. Check that A reads status without a second install request. Repeat the quit and late release checks.
- **Mac-only.** Verify B with no server offer, then publish C. Check that Update relaunches the app into C without a server install request.
- **iPhone.** Start A with no Mac release and an unsaved draft in its session. Record a confirmed attempt on the test peer, as a press on the iPhone does, and publish C. Check that A leaves the workspace alone while the server and machine update. Then check that A takes the window to the update page without a press, writes the draft copy to IndexedDB, and restarts directly into C. The peer must receive no install request.
- **Failed verification.** Offer a modified C ZIP with a matching manifest checksum. Check that A stays installed and running. Restore signed C and choose Try again. Check that the app restarts directly into C.

The jobs upload the confirmation and progress or failure screens, app versions, native install events, and the before and after process IDs. The server and machine receipts in this proof come from the test peer. The installed release checks exercise the server and machine installers separately.

If GitHub refuses to dispatch the workflow from the branch, give the Chief the commit and request a hosted signing and proof run. Use a private feed and an isolated Mac. Keep Mac 1 for headless checks within its existing limits.

## Installer proof on Mac 1

Nothing can appear in front of Khushal. Do not open Finder or show a dialog. Mount the DMG with `hdiutil attach -readonly -nobrowse`, check its contents and signatures, and copy the app with `ditto`. Preserve the existing installed app. Use a separate test location for the copy. Detach the image after the check.

The move offer tests use a stubbed dialog. They cover acceptance, decline, failure, and startup without an offer for installed or development copies. If a real app launch is needed, use the approved background method from the desktop window Ticket, with `orderBack` and no dialog. Never launch a changed copy of the signed app. macOS checks the bundle before any app code runs, and a copy with changed files makes macOS show a "damaged" dialog. `orderBack` and in-app hooks hide only the app's own windows, not dialogs from macOS. Before you launch a signed `Panels.app` or any release bundle, run `spctl --assess --type execute -vv` on that exact bundle. If the check fails, do not launch it. To test released code, unpack the release's app files and run stock Electron at the release's Electron version against them. Do not copy or change `Panels.app` for this test. `spctl` rejects stock npm Electron as an ad hoc build, and that is expected. Instead, check three things before the launch: Electron has no `com.apple.quarantine` attribute, it is an unchanged npm install at the release's version, and it runs a plain app folder.

The real browser download, Finder drag installation, and move offer dialog remain Khushal's check after the first DMG release. Include a launch from Applications without translocation and the notification banner with Focus off. This Ticket does not publish that release.
