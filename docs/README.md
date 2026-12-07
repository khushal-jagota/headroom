# Headroom

Headroom is the workspace where the owner directs agents, reviews what they propose, and keeps the work that is actually committed. The app and the `panels` command still carry the old Panels name.

These pages are a top-level view of each system: what it is for, how it works, and roughly how. Read the page that owns your question, then go to the code for the details. [`AGENTS.md`](AGENTS.md) holds the rules for editing them.

The word list lives in [`CONTEXT.md`](../CONTEXT.md), the engineering rules in [`PRINCIPLES.md`](../PRINCIPLES.md), and the visual rules in [`DESIGN.md`](../DESIGN.md). Step-by-step procedures live under [`ops/`](../ops/). Historical ticket plans live under `orchestration/tickets/` and are not this manual.

## Start here

- [The product](product.md) — what Headroom is for, and how a piece of work moves through it.
- [Decisions that must stay put](invariants.md) — the cross-cutting rules a later change has to respect on purpose.

## The work

- [Ticket lifecycle](tickets.md) — one bounded piece of work, its stages, proposals, and the ceiling that decides who must look.
- [Worker types](worker-types.md) — the workflows Headroom ships, and where each one pulls a person in.
- [Worker steps](worker-steps.md) — how a ready Ticket receives its next prompt.
- [Skills](skills.md) — the instructions an agent actually reads, and who may change them.

## People, attention, and screens

- [Managers and Chief](managers.md) — shared direction, child Tickets, and the conversations that supervise them.
- [Needs and the mover](needs.md) — the follow-ups a change calls for, and the one loop that carries them out.
- [Review](review.md) — the pass through everything waiting on the owner.
- [Measures](measures.md) — dated numbers, the sources that collect them, and datasets.
- [Historical attention](attention.md) — where the owner's recorded involvement went between two dates.
- [Projects](projects.md) — the catalog that classifies work and points at a folder.
- [Design](design.md) — how the visual principles show up, and the shared page kit.
- [Live screens](live-updates.md) — why an open screen moves after a write.
- [Usage](usage.md) — allowance, recorded spend, and backend setup.
- [Notifications](notifications.md) — which events can reach a phone.
- [The desktop app](desktop.md) — the Mac app: the screens inside Electron, and how they reach one server.
- [Native iOS compatibility](ios-compatibility.md) — how the server refuses unsupported app builds.
- [Who may act](authority.md) — the rule behind every guarded call.

## Talking to an agent

- [Conversations](conversations.md) — the only path into an agent, its notebook, and honest send fates.
- [Credentials](credentials.md) — named API keys that scripts use without a secret reaching an agent.
- [Extra machines](executor.md) — Mac and Linux executors run Workers while the home keeps the record.
- [The command line](cli.md) — how people and Workers act through `panels`.

## Operating a host

- [Environments](environments.md) — live, staging, Ticket, and local servers on one user account.
- [Deployment](deployment.md) — how a push to `main` becomes a sealed release, and how the owner installs it.
- [Backups](backups.md) — verified snapshots and the stopped restore.
- [Previews](previews.md) — one tailnet link to a Ticket's own dev server.
- [Diagnostics](vps.md) — home machine measurements.
- [Measuring speed](../ops/runbooks/measuring-speed.md) — the scripts that time reads, stalls and clicks, and how to run them.

_Last verified: 2026-11-04._

_This line was added by a dogfood test Ticket._

A dogfood smoke test passed on the fixed head.
