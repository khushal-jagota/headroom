# Measures

A measure is a dated number that belongs to a Project: monthly revenue, events per day, hours logged. Measures exist so that page charts read one shared, retained set of numbers instead of each asking a provider or an agent. [Managers and Chief](managers.md) describes what a page does with them: charts, headlines, and manual controls.

## What it is made of

- **Measures.** A name, unit, Project, and timezone. Kind (reading, running total, period count) and period are descriptive. They do not restrict arithmetic.
- **Sources.** A saved JavaScript script that collects values for a Project, run on a schedule or on request. A source belongs to the Chief, a Manager or a Ticket. Its owner and anyone above it can edit and run it. A transfer requires authority over both the current and new assignments. A Worker can build a source under its Ticket until a Manager takes it over. A queued request checks the requester’s authority again before it runs.
- **Datasets.** A retained table owned by a source: rows by date, with category dimensions and numeric fields. A measure is one number per date. A dataset is a breakdown, such as events by team. A dataset reports every day or every week, which sets the smallest bar its charts offer. Page charts read both. A dataset can also feed a page table.
- **Credentials.** Named API keys that scripts look up by name. [Credentials](credentials.md) owns how they are stored and requested.

## Three kinds of measure

```
 source script ───────────────► taken ─────┐
 formula over other measures ─► assembled ─┼─► retained dated values ─► page charts
 direct entry         ────────► manual ────┘
```

- **Taken.** Collected by a source script. Each value points to the run that wrote it.
- **Assembled.** Calculated from other measures: constants, references with day offsets, arithmetic, minimums and maximums, elapsed days, date-based phases, and daily sums over a day, week, or month. It reads retained values only, never a provider, and cycles are refused. Chart expectation lines use the same evaluator.
- **Manual.** A Manager owns the manual measures it creates and can enter values. The owner and Chief can enter values for any manual measure. If the Manager is deleted, the measure belongs to Panels.

## How collection works

A source runs its script as a JavaScript module in its own Node child process, with a filtered environment and a scratch folder. The owner chose trusted scripts and simple secrets over a sandbox. The script has files and network access. Naming credentials by key avoids embedding secrets in code, and is not a security boundary.

A script names a credential, and `request()` adds its header. For an API that needs a signed or exchanged token, the script reads a named-fields credential with `credential_fields()`, makes the token, and passes it as a header. The guidance has an App Store Connect example.

The script emits dated values through runtime helpers. Printed output creates nothing. Panels checks only that numbers are finite, dates valid, and outputs owned by the source. Meaning belongs to the script: signs, units, and whether a period is finished.

A source can call `agent_activity()` for agent hours, distinct active agents, and counts that include observed direct subagents. The script chooses the date range, timezone, and week start. Weekly counts use distinct agents across the whole week. See `panels measure-source runtime` for the query shape.

For daily work counts, a source can fetch `GET /api/work-activity` with [a dedicated credential](authority.md#reads-and-requests). If a Worker starts one or more work turns on a UTC day, its Ticket counts once for that day. Agent runs count every work turn that a Worker, Manager or the Chief starts. A batch of prompts counts once. Extra instructions during a turn and automatic compaction add no runs.

Both reads use retained conversations across the home’s machines. They report gaps in history and credit past work to the [current Project](projects.md#how-work-is-classified). The script decides which rows to retain.

A source runs daily or on request. Daily schedules use the server’s local clock in 24-hour `HH:MM` format with digits `0`–`9`. After downtime, Panels catches up only the latest fresh occurrence for each source. Older missed occurrences stay skipped.

A test run returns candidates without changing anything. When a provider refuses a request and the run fails, the run record keeps the start of the reply, with credential values removed. A collection run overwrites each date it supplies, including corrections to past dates, and keeps all other dates.

A failed collection keeps the prior values and notifies the responsible agent or, for a Ticket, its current supervisor. The agent can fix the script and rerun, or ask the owner for information or a new key. Only a successful collection clears it.

## Missing and partial

A missing value stays missing. A script can say a provider has no history, and Panels never turns that into zero. A period count also records whether the queried interval covers the whole day, week, or month: complete, partial, or unknown. This is a fact about the data. A partial value still compares against targets. Formulas never turn partial or unknown inputs into complete ones.

## Where it shows up

There is no measures screen. Values appear on Chief and Manager pages, and manual controls sit on page charts. Agents use `panels measure`, `panels dataset`, `panels measure-source`, and `panels credential`. Each `schema` subcommand prints accepted request shapes, so agents read it before a write. [Attention](attention.md) retains its daily figures through this runtime. See [CLI](cli.md).

## Decisions that shape it

- Another provider needs a script and configuration, not a deployment.
- Trusted scripts, not a sandbox.
- Retained values are the one thing charts read. Reads never reach providers.
- Missing is never zero.
- Measures and datasets follow their source. Measures without one owner belong to Panels. Displaying a chart grants no authority over its data.

## Code

- `server/measures/`: definitions, formulas, coverage, manual writes.
- `server/measure_sources/`: sources, the script runtime, scheduling, failure notices.
- `server/datasets/` and `server/credentials/`.

_Last verified: 2026-12-16._
