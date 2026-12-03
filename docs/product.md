# The product

Headroom is a workspace for owners who direct agents. The owner gives work, answers questions, and approves results from a browser or an app. Priorities, conversations, plans, and approvals are available in one place. The installation and its command still carry the old name, Panels.

## Who is in it

- **Owner**, the person who directs the workspace. The owner stands above everything.
- **Chief**, the top-level agent. It also stands above everything, creates and routes work, and sets [goals](goals.md).
- **Managers**, agents that each hold one direction and the Tickets that serve it. See [Managers and Chief](managers.md).
- **Workers**, one agent per Ticket, doing that Ticket's work.
- **Goal agents**, one per goal, keeping its page current.

Every agent is a [conversation](conversations.md) running Codex, Claude Code or Antigravity. What may act on what is one rule: you may act on anything strictly below you. See [Who may act](authority.md).

## A piece of work, from first thought to done

```text
Ticket under Chief or a Manager
      │
      ├─ Brief, then the stages of its Worker type
      ├─ the Worker proposes the text of each stage
      │     below the ceiling: it settles and advances
      │     at the ceiling: it waits for a person
      ├─ the Worker's only input is its conversation
      └─ Consequences, then Done

Review shows what waits on the owner.
Waits addressed to Chief or a Manager arrive in that agent's conversation.
```

A possibility that is not yet work is a note the Chief keeps in its home folder. Panels does not store it. A [Ticket](tickets.md) is the committed unit: one piece of work for one Worker, with a ladder of stages that its [Worker type](worker-types.md) declares. People, Chief, and Managers create Tickets.

When a Ticket is ready, the [worker-step loop](worker-steps.md) sends the Worker one prompt and stops watching. The Worker answers by filing a proposal for the current stage. The Ticket's ceiling decides whether that proposal settles on its own or waits for a person. [Review](review.md) is the queue of proposals and messages that need the owner. When a workflow includes Consequences, the last approved decision authorizes its follow-through and the ceiling holder reviews the report. A workflow can omit Consequences. Its final approval moves the Ticket directly to Done. The owner installs releases. Done ends the ladder.

## Where it runs

One home holds the SQLite database, the server, and the loops that start work. The home runs on Linux x86_64 or Apple Silicon. Agents use the provider logins on the machine where they run. An extra machine can run a Ticket while the home keeps the record. See [Extra machines](executor.md).

The server answers every request on one event loop, so work there holds up every request. A request's database work, and that of a worker step the readiness loop starts, therefore runs on a worker thread. A write that waits on the database lock, or a long read, then delays only its own request or step. Live conversation state stays on the loop, because it belongs to the loop. A few small reads inside routes that also talk to a conversation still run on the loop. A read does not wait on the write lock, so these stay short.

The browser is the main surface: the Workspace with Chief, Managers, and Tickets; Review; and the pages for goals, measures, and settings. The `panels` command reaches the same records over HTTP, for the owner and the agents. [Notifications](notifications.md) report new items that need the owner.

## Decisions that shape it

- **The person's involvement is an explicit setting on each Ticket.** The ceiling says how far the work may go before someone looks, so different kinds of work stop at different points. See [Ticket lifecycle](tickets.md).
- **Gates are workflow, not a sandbox.** They govern the work record. They do not confine an agent's process, files, network, or credentials.
- **Headroom uses existing subscriptions.** It runs the agents' own command-line tools under the logins already on the machine. It does not replace them.

The cross-cutting rules are listed in [Decisions that must stay put](invariants.md).

## Code

- `server/`: the TypeScript server, grouped by system (`tickets/`, `managers/`, `runtime/`, `conversation/`, and others). `server/main.ts` starts it.
- `web/`: the browser app.
- `server/cli/`: the `panels` command.

_Last verified: 2026-11-22._
