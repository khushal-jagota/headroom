# Deployment

Deployment is how a commit on `main` becomes the app the live host runs. Publication and installation are separate. Each pull request tests the upgrade and startup cleanup on fictional records and files from the schema versions in the history of `main`. The pull request into main qualifies sealed packages on disposable hosted machines. The main push promotes the packages from that run after it verifies that the Git trees match. Panels downloads that release in the background and checks it, but nothing changes until the owner presses Update. Then Panels installs exactly those bytes itself. The host never builds code, and a push never installs itself.

Linux x86_64 and Apple Silicon are equally supported as full homes. Panels has no default home platform. The release gate upgrades an installed home on each platform. On both, a machine that joined before the upgrade must receive a message with a file and complete an agent turn. The browser must open large inherited Chief, Manager and Ticket conversations and display new messages from their live streams. A failure on either home blocks publication.

```text
staging PR or push → server and web suites
PR into main → candidate packages → native Linux and Apple Silicon boots
                      → previous release → Update → joined machine, file and agent turn
                      → failed trial → previous home restored
merged main tree + passing suites + passing native journeys → publish qualified packages

owner presses Update → copy and check snapshot if required → drain accepted sends → stop
                     → catch snapshot up → select release
                     → start trial → home machine answers → record success → reopen writes
                                   ↳ failed trial → restore data and release → verify previous home
```

The server publishes the installed release and its accepted client versions through one metadata answer. Clients identify their installation and software version. The server retains the last reported version for each device. Older installed manifests without a release number or parts omit those fields.

## What it is made of

The TypeScript Linux builder rebuilds browser assets from source, then removes build tools and unused platform binaries before it seals the archive. The Linux executor uses the same builder. Installation consumes the sealed archive and runs no source build.

- **Publication.** A GitHub workflow on hosted machines. For one commit, one machine builds the Linux app once and seals the archive. It then admits the archive against its runtime contract, and boots and stops it through its real launcher. Another machine builds and proves the Linux executor archive. A native Mac machine builds and proves separate Mac executor and home artifacts. A last machine checks every proof against the build, reads the committed [iOS review](ios-compatibility.md), and writes the receipt. The workflow publishes the checked archives, manifest, and evidence as GitHub Release assets that do not expire. Panels offers only complete publications. Server publications never replace the desktop Release as GitHub’s latest release. The publication workflow requires the suites and the installed upgrade on each platform. It checks that the merged tree passed qualification on the PR into main.
- **The sealed release.** Archives plus a manifest that names the server, the built screens, and the machine code for each system. The manifest records identities from the checked packages. Each machine identity comes from its payload files, executable permissions, links, and fixed dependency inputs. Release provenance stays separate. The signed Darwin launcher and Node distribution are checked external inputs. Their bytes remain part of the machine identity. The server archive holds the TypeScript server with its Node packages and native libraries, the built browser app, and the agent backends' Node packages. The packaged Node runtime starts the home and its installer. Sealed builds use locked Claude Code and Codex packages and record the versions they check. Which packages, state folders, files, and admission commands that means come from the backend drivers' manifests, not from lists in the release tooling. Once sealed, the archive never changes.
- **Machine compatibility.** Before publication succeeds, native checks prove that the oldest supported machine updates through the real channel. They also prove that the previous build leases, runs a turn, and delivers its result to the candidate server. Wire checks protect compatible changes, and the update channel stays at version 1. Independent builds must produce the same machine identity. Retained archives define the supported floor. The [baseline procedure](../ops/machine-release-baselines.md) describes their custody.
- **The live tree.** The service enters the selected release through `app`. Immutable release directories share a filesystem with that link. Data, logs and credentials stay outside the release.
- **The installer.** The independent service runs the installer and Node from the pinned previous release. Its request and journal live outside the release.
- **The attempt record.** One small file beside the live data, outside the database and its backups. It says what one press of Update is doing and how it ended, with the time of each step. The update card and the deployment status that the iOS app shows read it. It is the one file that crosses versions, so every version ignores what it does not know and keeps it when it writes.

Pull requests into main qualify the Mac launcher with ad-hoc signatures on the hosted Mac. The test installs the public predecessor and re-signs its installed launcher copy. It checks the executable code and bundle identifier before it exercises the update. On main, the signer uses the qualified launcher executable, signs it with the Developer ID, and submits it for Apple notarization. It compares the executable with its signature removed, swaps the signed app with the previous public launcher in a disposable installation, and starts a worker through it. The signed archive must preserve every other payload byte except the signature and the build ID that covers it. The signer adds a signing proof to the Mac package, which names the signed archive and build. Before publication, the last machine gives that exact signed package to the home's real Mac preparation, and the release fails if the home refuses it. Pull request qualification only sees unsigned packages, so this is the one place the signed bytes meet the home. Linux packages and the Mac home package go to publication as the exact qualified archives.

## What a release needs from the host

A release brings its own Node packages, so installation never runs a package installer.

Linux supplies the glibc loader and the system libraries listed in the runtime contract. The host supplies credentials and media tools such as `ffprobe`. Credentials live in the host's service environment and agent homes, so replacing the app never replaces them. Each release states its needs in a versioned runtime contract, and Panels checks the host against it before it offers the release. Panels accepts only version 2, the Node release.

An update checks a new release the way a normal installer does: against what the release says about itself, never against what the running version expects. The archive must match the receipt, the unpacked tree must match its own manifest, contract and inventory, its launch files must exist, and the host must meet its contract. The running version does not run release code before the swap. The installer's health check after the swap, with rollback, proves that the release runs. The heavier probe, which loads every server dependency and runs the backend tools, belongs to publication, where it checks a release that the same code built. On Linux and Mac, that probe first resolves the server entrypoints’ static runtime imports inside the package without application execution.

Claude, Codex and Antigravity conversations use owner-maintained CLIs outside the release. App installation does not change those versions. SDK dependencies keep their API pins, while CLI qualification checks the protocol that Panels uses instead of an exact version number. These checks cannot guarantee compatibility with every future CLI update. See [Conversations](conversations.md) for the owner update controls.

The platform adapter owns service identity, independent installer launch, and installer source. Linux uses a separate systemd unit. A Mac home uses a separate LaunchAgent in the graphical login session. Both launch the coordinator from the retained release. The same coordinator selects the new version, checks the trial and restores the previous version on failure.

The previous published updater reads permanent GitHub Releases. The release tag retains the package revision from qualification. Its receipt records the main run that published those bytes, and its audit records the pull request and main commit. Older homes that only read GitHub Actions need a retained intermediate release while its artifacts are available. Attempts that already name Actions artifacts retain their original source and expiration.

## How an install happens

**Getting ready.** When clients read update status, the server checks GitHub at most once every 15 minutes without a token, or once a minute with one. It looks for the newest successful publication from a push to `main`. It orders stable server publications from every page of GitHub Releases by publication time, newest first, with the source revision and proof from `publish-typescript-release.yml` in its own repository. It does not need the original Actions artifacts or run records. For a release it is not running, it streams the archive to disk, checks its fingerprint against the receipt once, and unpacks it beside the live app on the same disk. It checks that the unpacked release names itself as the receipt does and that the host meets the release's runtime contract, and keeps the matching Mac runtime. A release accepts a database at its own schema revision or at an earlier revision on its own step chain (the Python baseline's last revision, or an earlier TypeScript schema step). An older revision, or an unknown, ahead, or divergent one, is refused, and a backup does not change that. Only then does the card show **Update available**. After a failed release check, the screen shows that it could not check for updates. Discovery retries on its next pass. Only one waiting release is kept.

**The press.** One owner action selects the target release. A repeated press for the same active target returns its attempt. The server has one write gate. The press closes it to new sends at once and gives accepted messages 30 seconds to reach their agents. The update then closes ordinary writes and continues. Only the holder of a pause reopens it, so an update cannot reopen a server move. Update status exposes whether writes are admitted and what holds them. The app covers its screens during an update and reads status until writes reopen and compatible screens start. If a write crosses the pause, an explicit refusal before admission preserves its input for recovery. An uncertain network outcome never triggers an automatic repeat. The restarted home drops undelivered messages from the queue and shows their outcome in the conversation. A running turn uses the ordinary interruption and recovery path.

An update treats running work as a restart does. The service stop ends every agent that the server runs itself (the Chief, the Managers and other conversations), because each group sits inside the service group. systemd bounds that stop: it kills what remains after the unit's stop limit. Startup then gives each interrupted Chief or Manager conversation one recovery prompt, each interrupted Ticket a resume step, and each lost background task its notice ([Conversations](conversations.md)). Tickets run through machine code, including the Tickets of the server's own machine, so their agents keep their processes and deliver results after the home returns. The first start of the release that moved the server's Tickets to machine code stops their old local processes through the process record and resumes their steps the same way.

Before that first start, `panels legacy-agents dry-run --database-path <PATH>` reports proven old Panels processes and unproven records. It reads process state without signals, and copies the database with SQLite's online backup from a read-only connection. That copy never writes the database or its WAL. Like any reader, it can set a read mark in the shared `-shm` index. SQLite inspects the private temporary copy, which the command removes afterward.

If the database or WAL changes during the snapshot, the command refuses it. Retry the command after that refusal. An unproven record gives a nonzero exit status and requires review before the change-over.

The trial marker keeps ordinary writes closed. The new server receives fresh credentialed leases on the local executor socket. Until the enrolled machine completes the exchange, the trial health endpoint stays unavailable. The installer checks the candidate SHA and attempt ID before it records success and reopens writes.

The independent installer owns acceptance and rollback under its lifetime lock. Reading update status cannot settle an attempt from its age or the running SHA.

**The installer.** Before it stops the home, the update checks capacity for a required snapshot. While the home still serves, it copies the database into the backup folder and runs SQLite's full integrity check on the copy. If that check fails, the update stops there and raises a Backup failed alert, the home keeps running, and the update card names the failure. After the stop, the installer brings that copy up to the quiet database, selects the candidate, runs its schema steps and starts its trial. Each schema step runs in one transaction. Before its commit, the installer checks the foreign keys of the tables that the step touched, and of the tables that point at them. After the commit, it runs SQLite's integrity check on those tables and the schema. SQLite's own plan for each statement, and the schema before and after the step, name the touched tables. A failure rolls the update back to the snapshot. The staged copy's check already read the whole file before the stop, so the step checks do not read it again. Their cost grows with what the step touched, not with the database. Damage outside the touched tables during a step is not caught before the home serves. That includes pages of other tables that SQLite moves to make room for a new table or index. After the new home passes health, the installer checks the whole snapshot again. If that check fails, it raises a Backup failed alert that names the earlier snapshot to restore. See [Backups](backups.md). The next nightly backup's check finds other damage and raises the same alert. On the first conversion from a real app directory it atomically exchanges directory entries to pin the old release. Later selection replaces one symbolic link with a rename.

A new database starts from the release's complete schema seed. A release refuses a database at a revision its own history does not contain.

A Mac home selects the separate home artifact for its operating system and architecture. Its installer checks the exact installation and stops its home and backup jobs before replacement. It starts the backup job again after home health passes. The service definitions and attempt record stay outside the selected app. Release jobs use fixed executable search paths. The first-install command selects one sealed release for the server and the machine code on its own machine. It starts separate services, connects them through the local executor link, and checks server health and an accepted machine connection. Provider logins stay with the machine code. A failed installation stops only its new services and removes only its own files. See the [Mac procedure](../ops/mac-home/installation.md).

Every Mac trial takes that snapshot, including a trial with no schema change. Rollback restores it before the previous home starts. The press writes a first deadline at once. It allows for preparation and the longest install, so a page that loses the server during preparation still shows Updating. The exact deadline replaces it before the installer starts, and it allows for the snapshot, the steps, and a possible restore. A release with schema steps is therefore down for longer, by the time to bring the snapshot up to date: one read of the database file.

## What can be undone

- **Before the stop.** A refusal leaves the running app untouched and the attempt failed with a plain reason. A snapshot that fails leaves the app unchanged, and the installer starts it again.
- **During the trial.** If the candidate fails, the installer stops it, restores the required snapshot, selects the previous release and checks its health. A failed recovery leaves writes closed and records the reason.
- **After commit.** The database is never restored automatically. A later code rollback is a new install and does not rewind data. A previous app refuses to start on a database at a different revision, so going back after a schema step needs that update's backup restored while the service is stopped, and data written after the step is lost.

If the installer is interrupted before acceptance, its service manager can restart it to reconcile the saved attempt under the lock. It restores the previous selection and any required snapshot. After acceptance it preserves the newly committed data. Diagnose failed rollback from the installer journal and retain both releases and the snapshot.

The installer records success before it reopens writes. On failure it records the cause and the outcome of restoring the previous version. The update screen names the current step and the time since the press. The server reports both on the attempt. If the connection stays down past the deadline, the screen says that the update is taking longer than usual. The attempt record determines success or failure. Once the server, compatible screens and selected machines are ready, the screen shows “Updated.” and hands back. If a machine needs more time or fails, the browser hands back without that notice. The sidebar offers a retry for failed machines and shows “Updated” for eight seconds once all targets for this attempt are current. A confirmed Mac update also waits for the [Mac app](desktop.md#app-updates) to finish.

## The server and each machine

The server keeps its own update attempt. Each registered machine keeps a separate state and retry. A home checks that a Mac package's signing proof names the archive and build in the receipt, and refuses any other extra file. The previous home prepares machine packages before it installs, so a new home prepares once more a package that earlier home code refused. A new offer does not erase a failed machine's retry. The server compares machine content identities and skips unchanged builds and their downloads. A known target build requires a matching machine identity. Older publications without machine build identities use the machine’s reported application revision to recognize completion.

The machine channel retains targets for absent machines. Changed machines activate only after the server succeeds. A machine failure leaves its previous runtime available. Each machine keeps two runtimes: when its supervisor accepts a new one, it deletes all but that one and the one it replaced. The home keeps two packages for each machine platform: each preparation deletes all but the prepared package and the one in use. Linux archive readiness survives a server restart through validation of the retained archive.

The sidebar offers one Update button. The confirmation dialog explains the restart and shows any agent interruption or affected device warning. After a failed server update, the full-screen view shows the recorded failure and offers to retry or continue when Panels is available. A machine failure shows the name of one machine or a count of failures. One action retries all failed machines that have a retry target. A newer offer leaves those retries accessible.

The server builds the words and machine summaries in `server/environments/updates/logic/card.ts`. Browser, desktop and iPhone use them. Older clients still use the earlier card fields and actions. A server older than the card still uses the existing client fallback. See the [update API](../server/environments/updates/README.md) and [Extra-machine updates](executor.md#updates-and-health).

## The desktop app

The macOS desktop app has its own workflow, separate from the home's publication. On a push to staging or `main`, or a manual run, a GitHub-hosted Mac builds it, signs it with the Developer ID of the Blue Door Labs team and the hardened runtime, and sends it to Apple for notarization. Then it staples Apple's ticket to the app and checks the result with Apple's own tools, so that a Mac opens the download with no warning. The signing certificate and the notarization key are repository secrets, set once ([steps](../ops/desktop/signing.md)). The run keeps the signed zip as the `panels-desktop-mac` artifact for 30 days. The CI run number sets its version, `0.0.<run>`.

A push to `main` that touches the app's paths also publishes the signed shell and updater metadata as a public desktop release. The app prepares Mac updates in the background. The Mac app's Update button can include the verified Mac build and restart into it after the selected server and machine updates finish. A manual run produces private proof builds and publishes no release.

The screens follow a separate route: the app takes them directly from its selected server. The server names its installed digest and serves the matching files, independently of publication metadata or GitHub Releases. The app verifies each copy and reloads only after the server and installed bridge fit it. See [The desktop app](desktop.md) for screen trust, recovery, and the bundled baseline.

## The private route

Publication never changes Tailscale Serve. A separate manual workflow restores the private route if it is lost.

## Decisions that shape it

- Build once, prove those bytes, install the same bytes.
- A push publishes. Installation requires a separate action by the owner or the Chief on the owner’s behalf.
- Running work never blocks, pauses, or delays an update. An update is a restart, and restart recovery resumes the work.
- Do the slow work before the press: download, check, and unpack while Panels keeps working.
- The installer depends on nothing it replaces: host Node, its own copy of its code, and its own service job.
- Data is restorable only until the new app is proven.
- Every attempt ends, and nothing waits for another machine.

## Development checkouts

Development dependencies and runtime state stay separate from the installed app. `scripts/dev` launches npm without a filesystem safety scan.

The archive digest detects damage after a write. If a write reaches the installed tree, leave it in place and report it. Never clean the installed tree to force an install through.

## Code

- `.github/workflows/publish-typescript-release.yml`: publication. `recover-private-route.yml`: route repair.
- `.github/workflows/desktop.yml`, `desktop/`: the desktop app, its checks and its signed build. `ops/desktop/signing.md`: its Apple secrets.
- `server/environments/release/`: building, sealing, runtime admission, the boot proof, and the receipt.
- `server/environments/updates/provider.ts`: reading publications and streaming downloads. `service.ts`, `routes.ts`: getting ready, the press, and the update status. `logic/card.ts`: the card's words. `failure_notice.ts`: the owner push for a failed update.
- `server/environments/updates/attempts.ts`: the attempt record. `installation.ts`: the installer's start. `server/environments/updates/installer/`: the standalone installer.
- `server/environments/updates/machine/`: updates for external machines, Linux and macOS, and their progress. `updates/darwin/`: Mac home updates.
- `web/src/components/ShellStatus.svelte`, `web/src/lib/updates/`, `ios/Panels/Features/More/Updates/` and `desktop/server_update_page/`: the clients that draw the card.
- `scripts/dev`: the npm launcher for development.
- `ops/panels-environments/`: user units.

_Last verified: 2026-12-05._
