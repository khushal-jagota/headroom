# Mac runtime archives

The update host gives archive work its own `FilesService` instance.
The existing worker serializes archive extraction, later requests, and stop cleanup on one async chain.

`extract_runtime` checks the approved size, digest, and revision, then publishes under `updates/releases/<revision>-<sha256>`.
The ordinary Node package contains `mac-runtime.json`, executable `node/bin/node`, and `server/executor/mac/entrypoint.ts`.
Regular files, directories, and contained relative symlinks use the existing bounded TAR parser.
A first gzip pass checks the member graph. A second writes through retained directory descriptors into a private stage.
Files and directories flush before the stage replaces the release entry. Failed stages receive descriptor-relative cleanup.
Existing releases with the matching manifest and required executable files can be reused.

The producer format excludes hardlinks, alias-parent members, cycles, special modes, and backslash member names.
The shared parser's limits and refusals remain unchanged. VPS archive inspection does not change.
Darwin ABI and native durability still require the later Mac check.

`MachineUpdateController` consumes the latest lease offer without delay to the lease loop.
Each apply and prefetch owns a dedicated update HTTP session with only the executor-ID header.
A target does nothing here until the home activates it. Workers keep running through the download.
A newer target replaces a download in progress, and a newer release replaces a prefetch in progress.
Activation reuses a prefetched runtime. If the home advertises trial authorization, the executor asks for it after archive verification. An accepted request lets the executor record the pending selection and handoff, then request supervisor exit. The handoff names the new incarnation.
That exit is an ordinary host stop, so the home recovers interrupted turns as after any executor restart.
`host/entry.ts` keeps the update exit code when cleanup fails and forces the exit after `SHUTDOWN_HARD_SECONDS`.
The candidate confirms the exact pending request with a fresh lease. The supervisor must select it before the candidate reports current.
The host supplies explicit runtime settings and stops the controller before its separate files worker.
