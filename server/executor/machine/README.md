# TypeScript machine executor

This is the machine code for every external machine, Linux and macOS. Names that say Mac here are about macOS only: launchd, the signed launcher, Darwin process probes, and the macOS packaging.

`host/service.ts` composes the standalone machine invocation, including its shared child owners,
runner, mailbox, gateway, HTTP, lease, live sender, durable sender, skills, catalog, and storage.
It reads a planned handoff before the journal and HTTP identity, then fences commands until replay completes.
Each producer receives the original absolute stop deadline. Actual joins precede file workers, journal, and the spool lock.
`inputs.ts` downloads verified prompt files and removes temporary entries through a retained directory capability.
`host/entry.ts` supplies the production update, provider, catalog, and Darwin process bindings plus signal ownership.
The packaged `../mac/entrypoint.ts` reuses the ordinary CLI. Installed machines start from that path, so it stays outside this folder. `run.ts` binds parent mode to the fixed runtime supervisor and child mode to the host.

Mac Worker supervision records one launchd job per launch in `run/worker-processes`.
The private record retains the executor's login domain and a unique job label before bootstrap.
New jobs use those identities for stop and restart, rather than recorded process numbers.
The proxy selects the fixed signed app when its executable contains the Worker mode marker.
That mode keeps the signed launcher alive and spawns the selected release Node and Worker entrypoint with the original environment.
The launcher forwards TERM, INT, HUP, and QUIT to its exact Node child, reaps it, and preserves its exit status.
Both processes retain the existing launchd process group and priority.
The executor and console routes use the same retained launcher, with their fixed supervisor command.
Missing, old, or unusable launchers retain the bare Node route with one warning per launch.
Entry waits for explicit proxy admission before provider spawn. An unsuccessful app attempt
must stop under the record lock before one bare Node attempt with fresh transport.
There is no fallback after provider admission.
The app-launcher path has one start budget, `APP_LAUNCHER_START_SECONDS` (30 s) in `platform_runtime/darwin/launchd/configuration.ts`.
Every timer on the path derives from it, so the inner process fails first. The proxy has the budget until admission.
The app attempt has half of it, and bare Node fallback has the rest. The entry has a smaller slice after admission.
The executor waits for the budget, the entry slice and a margin. Each process counts on its own monotonic clock.
A failed proxy writes its reason and the step under way into the record before it revokes the launch.
The proxy and the entry record each launch step with a wall-clock time. The executor puts the steps in the refusal and its log.
The app is separate from runtime updates. Its owner update procedure preserves bundle and signing identity.
Provider input and output cross a private local bridge because launchd does not return child pipes.
Plist generation omits environment entries with XML-forbidden control characters and logs only their names.
The job does not restart a crashed Worker automatically. Recovery removes its retained job before a new launch.
After confirmed job absence, a best-effort sweep reads same-user environments through `KERN_PROCARGS2`.
Only an exact `PANELS_WORKER_JOB=<label>` match permits TERM and then KILL.
Each signal requires a fresh marker, user, and birth check. The sweep never supplies liveness authority.
Cleared environments cannot identify a leftover. Notices explain that limit and any sweep or transport cleanup errors.
Once the job is absent, these cleanup notices never fence stop or restart.
Historical PID records still require exact incarnation evidence. A changed birth retires an old PID record even if its numeric existence probe returns EPERM.
Cross-user birth checks use `KERN_PROC_PID`. A different owner alone does not prove absence.
Startup runs the one-time legacy cleanup pass before modern reconciliation and a cleanup snapshot.
Starts serialize per owner: each Ticket, the Chief, each Manager, and each other conversation. Cleanup inspection and its fence apply only to a Ticket's start, and unresolved cleanup fences only the affected Ticket.
Explicit cleanup commands check the exact historical source. Leases copy the cached evidence.
The slow lease maintenance task refreshes that evidence without delaying a lease request.
It reads local Ticket states in pages of 64 and uses the earliest returned home clock for cleanup.
Shutdown retains this task until its filesystem work settles.

`../../command_runs/machine.ts` runs command runs. The mailbox queue admits a run before the journal finishes its command with an owed output, then starts it. The journal replay hands owed run outputs back to it: a run that this process does not hold reports "interrupted", or sends the result that its run record holds. A run uses the Worker supervisor with a record keyed by the run, not by the Ticket. Its process gets a child ID and capability for the gateway. The gateway lets one request through from it, the credential read at `/api/command-runs/credential`, which it sends to the home's `/api/executor/command-runs/credential` as that run. It refuses every other request. The run keeps each value it read in memory, and `redaction.ts` writes `[redacted:NAME]` in its place in `output.md` and `log.txt` before either is written. The lease says `command_runs: true`. Quiescence for an update counts running commands. A run that arrives while admission is sealed reports "interrupted" at once.
On macOS, the launchd proxy's exit status and the run's output pipes are not proven by a test yet.

Managed starts use the shared Ticket workspace preparation and repository selector.
An unmapped executor-default start creates a plain work folder.
The Chief and each Manager start in their own home: the server's `data/files/chief` and `data/files/sprint-items/<id>` on the server's own machine code, otherwise `chief/` and `managers/<id>/` under the executor root. A Manager's home always has `artifacts/`, and outside the server's folder it gets the same home files the server writes. Any other conversation keeps the workspace its start names.
The runner registers the physical identity before provider creation and checks that identity again under the workspace lock.
Registration waits release that lock so another Ticket can prepare its own folder.
Cleanup uses the same lock and the shared `stop_and_publish` owner before physical retirement.
Unsettled commands, source work, or unpublished outputs retain the folder.
The existing safe-removal platform limits still apply.

## Unix CLI client

`ipc/gateway.ts` owns the private Unix listener and admitted CLI publications.
`ipc/outbox.ts` appends through the real spool, notes the Ticket's activity for the file sync, and retains receipt waiters.
The sender calls `notify_confirmed` after its durable acknowledgement callback.
`storage/envelopes.ts` supplies the shared row-to-envelope and receipt projections.
The host supplies runner admission, catalog settlement, presence, reads, and exit.
It joins gateway and runner cleanup before storage. A response timeout never cancels publication.
The runner facade seals admission before reversible catalog settlement and quiescence.

`ipc_client.ts` connects only to the configured root's Unix socket. It validates
and frames each request through the shared wire codec before emission. It sends
the OS monotonic deadline, so a service in another process can compare that clock.
One absolute timeout covers connect, write, and response, including the transport reserve.
The client joins socket closure before it returns. It never retries a write.
After possible emission, a transport or response-validation failure means unknown
acceptance for write/retry. A valid reply retains its original submission identity.
The existing CLI owns output and exit codes. `run` retains the parent interrupt exit code and joins its child and file owners.
`permissions` previews lexical workspace/output scopes and touches them only with `--check`.
Its explicit check reads one directory entry and writes, reads, closes, and removes one temporary output file.
The retained checks compare message meaning, exit codes, and cleanup. Actual macOS consent remains a later Mac check.

The Mac executor uses `FilesService` for byte copies, hashes, directory creation, and durable flushes.
Each caller owns its service instance and must pass the shared absolute shutdown deadline to `stop()`.
The host retains separate file services for conversation transfers and runtime updates.

`MachineHttpClient.ensure_credential(path)` asks the home for its pending credential before it uses a saved credential.
The private credential file uses exclusive mode-0600 creation, atomic rename, and file and directory flushes.
The client saves a changed grant before it sends authenticated requests. Expected bootstrap failures retain a valid saved credential.
Session shutdown joins credential file work, and a replaced session refuses further bootstrap requests.
Update reports and archive downloads obtain current authentication headers for each request.
Host startup obtains the credential before it starts authenticated work loops.

The public methods return promises:

- `file_digest(path)` and `verified_version(path, sha256, byte_count)` read regular files.
- `copy_verified(source, target, sha256, byte_count)` creates an exclusive destination inode.
- `install_verified(source, target, sha256, byte_count)` publishes a verified temporary inode through atomic rename.
- `fsync_directory(path)` flushes a retained directory.
- `open_directory(path, {create})` returns an opaque capability owned by that service.
- `copy_verified_at` and `install_verified_at` take that capability as their second argument.
- `close_directory(capability)` releases it. Shutdown also releases every retained capability.

No caller receives a raw file descriptor. A capability from another service is refused.
Streaming transfers use `open_transfer`, bounded `read_transfer` or `write_transfer`,
`finish_transfer`, and `close_transfer`. The worker retains the opened inode and parent,
computes the digest, and performs the full flush. Upload reads accept the remaining byte limit.
An ordinary transfer/directory close failure seals admission and faults the host.
The worker retains failed close capabilities and stays alive for a later `stop()` retry.
Its actual join retains the first failure after successful cleanup.
The private synchronous implementation refuses import on the main thread.
The lightweight `safe_component`, `contained_path`, and `file_version` helpers perform validation or metadata observations only.
They do not hash or copy bytes.

One lazy worker processes admitted file operations in order.
An ordinary filesystem error rejects only its operation. Later operations remain usable.
Stop closes admission before its first wait and queues cleanup after previously admitted work.
It does not interrupt an active copy. A shutdown deadline failure does not imply that the worker stopped.
`settled()` waits for the actual worker exit. A stopped service cannot create another worker.
After exit, a retained fatal transport or worker cleanup failure rejects that actual join. Ordinary file-operation refusals do not.
Fatal JavaScript errors release retained directory capabilities through the worker's exit hooks.
A failed message send seals the service and requests the same cleanup. A failed stop send remains retryable.

The worker uses no inherited command-line flags. Supported Node 22.18+ and Node 24 execute its `.ts` entry directly.
This prevents a parent's eval, `--input-type`, or test-loader arguments from changing the file-backed worker entry.
It does not change the existing usage worker or its runtime policy.

## Native operations and containment

The Manager permits the branch's existing Koffi bridge only to OS libc or libSystem.
Native filesystem calls reside in `platform.ts`. The shared flock binding resides in `core/locks/flock.ts`.
An absent library or symbol refuses the operation.
There is no path-based fallback.
The module refuses startup if `O_NOFOLLOW`, `O_DIRECTORY`, `O_CREAT`, `O_EXCL`, or `O_NONBLOCK` is absent or nonpositive.
`O_RDONLY` legitimately equals zero.

Directory walks retain each opened inode and use `openat` with `O_DIRECTORY`, `O_NOFOLLOW`, and close-on-exec.
Libc opens and closes own these descriptors. Node retains its normal tracking for descriptors that its own APIs open.
Files use no-follow and nonblocking opens, followed by a regular-file check.
A FIFO therefore cannot block the worker before the file-type refusal.
Destination creation, removal, and rename use retained parents. Swapped ancestor symlinks cannot redirect those operations.
An ordinary hardlink source is allowed. This code does not determine whether another hardlink exists outside the root.
Replacement of an ancestor with another real directory is not detected as an identity violation.
A retained capability continues to name its original inode if that directory moves.
This is a symlink defense. It is not a sandbox against arbitrary same-user changes.

`contained_path` is a preflight check. Later byte operations do not trust its result without descriptor-relative opens.
`file_version` uses a metadata-only, path-based `lstat` observation.
Nanosecond file versions use BigInt rather than rounded JavaScript numbers.

The spool lock uses `core/locks/flock.ts` on its retained-parent, no-follow descriptor.
The executor retains responsibility for lock-file creation and contention handling.
The exposed executor lock modes are nonblocking exclusive acquisition and unlock. No blocking acquisition mode exists.

A regular-file flush calls plain libc `fsync`, then strict Darwin `fcntl(F_FULLFSYNC)` with an explicit variadic `int` zero.
Failure of the second call propagates. The code does not substitute libuv's full-flush fallback policy.
Post-rename publication calls plain directory `fsync`.
Directory creation uses a stricter parent-flush sequence.

Normal failure cleanup removes each private `.tmp-` entry through its retained directory.
This file helper does not perform a startup sweep after process death.
`OutboxStore` deletes the old spool blobs at startup. Nothing writes them now.
No blanket crash-cleanup claim applies to those directories.

## Native checks still required

Linux checks do not prove Darwin argument layout, filesystem behavior, signing, or the installed arm64 addon.
The separate native session must check each native boundary below with synthetic state and the new installation only.

| Call or boundary                                 | Required Mac check                                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openat(int, const char *, int, ...)`            | Koffi variadic declaration passes the create mode as promoted `int`. Create a new file and verify mode 0600. Check no-follow and close-on-exec.                           |
| `mkdirat(int, const char *, mode_t)`             | Check fixed `mode_t` width: `uint16_t` on Darwin and 32-bit `unsigned int` on Linux. Create mode-0700 directories through retained parents and refuse symlink components. |
| `renameat(int, const char *, int, const char *)` | Swap a parent symlink before publication. Confirm that only the retained destination changes.                                                                             |
| `unlinkat(int, const char *, int)`               | Confirm failed-copy and temporary-file cleanup through a retained parent.                                                                                                 |
| `flock(int, int)`                                | A second descriptor refuses nonblocking acquisition while the first holds it, then succeeds after unlock.                                                                 |
| `fsync(int)`                                     | Confirm plain directory flush after rename and the parent flush after directory creation.                                                                                 |
| `fcntl(int, int, ...)` with `F_FULLFSYNC = 51`   | Confirm the variadic ABI, success on a regular file, and propagation of an injected failure without fallback.                                                             |
| `getpwnam(const char *)` and Darwin `passwd`     | Check named-user expansion with the native field layout, including `pw_change`, `pw_class`, `pw_expire`, and `pw_fields`.                                                 |
| Native flags                                     | Check Darwin values, including `O_NONBLOCK`, `O_DIRECTORY`, `O_NOFOLLOW`, and `O_CLOEXEC`.                                                                                |
| Packaged Koffi                                   | Verify that the package contains and loads its arm64 Darwin addon, with no external native library beyond the OS library.                                                 |

The shared `server/skills/sources.ts` publisher remains outside this platform module.
Its `openat` declaration is variadic and passes an explicit promoted `int` mode argument.

The TypeScript default state directory is `~/Library/Application Support/Panels/executor-typescript`.
Explicit configuration refuses the earlier executor root, `~/Library/Application Support/Panels/executor`, and its descendants, including symlink aliases.
`packaging/build.ts` produces the runtime archive and unsigned app and LaunchAgent assets.
The [installation document](../../../ops/mac-executor/typescript-installation.md) records the exact paths and owner procedure.

The Apple Silicon job URL bootstraps the shared machine link. The executor root keeps the current
address, server identity, and highest move number outside the versioned runtime. A restart uses
that saved address. The shared `executor server-address --url` command checks and saves a manual
address change. See [the transport seam](transport/README.md) for authority checks and move behavior.
