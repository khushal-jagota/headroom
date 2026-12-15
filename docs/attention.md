# Historical attention

Historical attention shows where the owner spent recorded attention between two dates. Chief uses it to compare Projects, then look at the work behind one, before discussing another commitment. A separate thread reads a snapshot so that the server can answer other requests during the calculation. It does not report what is waiting now, and it does not forecast capacity. [Review](review.md) and [Notifications](notifications.md) use the word "attention" for what is waiting on the owner now. This page is the history.

## What it counts

For a date range, Panels groups three things by Project, Manager, or Ticket, and can scope the answer to one of them or to Chief:

- **Owner messages.** Prompts the owner sent.
- **Owner approvals.** Explicit acceptances by the owner. Automatic acceptance and agent approval do not count.
- **Approval waits.** Elapsed time that a Ticket sat at an open gate.

Backlog closes an approval wait. Resume opens a new interval if the owner still holds the proposal. Earlier recorded activity stays in history.

Panels counts each Ticket with activity in the selected period once. An owner message, proposal approval, answer to a Review question, or permission decision counts as owner involvement in that period. Answers and permission decisions leave the message and proposal approval totals unchanged.

Each group also shows the preceding period of equal length, the difference, its share of the total, and the share of active Tickets with no owner involvement. Dates are inclusive and follow the time zone selected at home installation. Homes without a saved choice use Europe/Berlin. Today is partial.

## Where the facts come from

```
 owner accepts a proposal ───────► approval event ──┐
 a Ticket opens or leaves a gate ► gate interval ───┼─► calculator ─► summary
 prompts with senders and owner answers ────────────┘
```

Approval events and gate intervals are written when they happen, in the same transaction as the action. Messages are read from conversation events, where the authenticated sender decides whether a prompt is the owner's. Agent prompts and replays are not.

## Decisions that shape it

- **No estimate of owner time.** Panels sees messages and decisions, not reading time or work outside Panels. A gate wait is an elapsed delay, not hours of attention, so waits are never summed into a time figure. Chief asks the owner about the rest.
- **Unknown is not zero.** Older history can lack approvals, gates, or senders. A figure says what it covers and what it cannot know.
- **Totals are stable.** Paging and sorting never change totals or shares.

## Where it shows up

Only through `panels attention summary` and `GET /api/attention/summary`. No screen reads it. The same daily figures can also be retained as [measures](measures.md), so a page chart can bind them. A setup command creates that collection source and gives its daily measures and datasets the same time zone. The time of day for the collection job follows the host clock.

## Code

`server/attention/`: history capture, the calculator in `logic/`, the CLI, and the collection setup.

_Last verified: 2026-12-16._
