# Managers and Chief

A Manager is an agent that holds one direction and the Tickets that serve it. It exists so a line of work has a stable home and a supervisor: someone who commissions Workers, reads their results, decides the proposals addressed to it, and keeps a short status a person can read. Chief is the top-level agent above all of them.

## What a Manager is made of

- **A goal**: the sentence that says why this Manager exists. It is plain text on the Manager.
- **A recap**: the current status line. Each new recap replaces the old one. The server refuses a recap that is longer than 80 characters or that names an internal ID. See [Tickets](tickets.md).
- **A page document**: the overview that the Manager keeps for the owner, with text, checklists, charts, layouts, Tickets, and an optional headline.
- **An optional project.** A Manager's project is also the effective project of its Tickets.
- **Child Tickets**: the Tickets assigned to it.
- **Artifacts** and **its own conversation**, on the ordinary [conversation system](conversations.md).
- **A launch setup**: the backend, model, and reasoning its conversation uses.
- **An avatar** combines a colour, a felt character and a pair of eyes. The owner and Chief can change all three together. The server stores each Manager’s defaults at creation. It chooses the least used character and eyes. It assigns the first of 13 colours that no active Manager or Chief uses. If all colours are in use, it chooses the least shared one. Managers can share a colour. Changes to a Project or another Manager leave these defaults alone. Reset restores them. The avatar leads the Manager's name in the sidebar, its hover card, its page title and the top line of its Tickets and Review cards. The title avatar opens the editor, whose draft shows everywhere until Done saves it or Cancel restores the saved one. `GET /api/avatars` reads every avatar and its colour, and `PATCH /api/managers/<id>` with `avatar` and `colour` sets or clears the choices. An avatar edit leaves the Manager's `updated_at` alone. The web app draws and moves avatars in `web/src/lib/avatars/`: `felt.ts` paints a pose, and `motion.ts` alone owns the timing. The iPhone app paints the same artwork, still, in `ios/Panels/Features/Avatars/`: in the sidebar, the Settled list, the page titles and the Ticket top line. Its editor is a sheet with the same colour, character and eyes choices. It has no hover card, and its Review names no owner, so neither shows an avatar.

The sidebar follows one saved Manager order across web, desktop, and iPhone. The owner or Chief can move a Manager with `panels manager order <MANAGER_ID> --before <MANAGER_ID>` or `--after <MANAGER_ID>`. New Managers go last. A settled Manager retains its place for reactivation. Chief stays above Managers, and the Settled list keeps its recent-first order.

## Manager identity

Each Manager conversation and the Chief run through the machine code of their machine, as Tickets do. At install that machine is the server's machine, and a new conversation keeps the machine of the one it replaces. Each child receives its own credential from that machine code. `PLAN_ACTOR=manager` and `PLAN_MANAGER_ID` describe its role and workspace, but do not establish authority. The server resolves the Manager from its canonical conversation association. The CLI sends each request through machine code automatically, including through `panels api` for an operation without a dedicated command.

A Manager's home is its files folder on its machine. Each new Manager conversation sets it up the same way as a Ticket folder: a `logs/` folder where the Manager notes problems, an empty `rules/` folder for how this Manager works, and a CLAUDE.md and an AGENTS.md. The two files hold the same short router: that the Manager's job is in the `panels-manager` skill, where things go in the home, and what to read next. The Manager's start prompt says only to load the skills, and where the repositories are. Panels writes each of these only when it is missing, and never changes it after that. The home is the Manager's own, and the Manager keeps its router current. Panels publishes Manager files under `/files/managers/`. Existing links still open. The Chief's home has its own [read-only address](conversations.md). Historical migration backfills remain isolated from current navigation writes.

Manager IDs begin with `m_`. An upgrade from the preparation release replaces the old IDs and moves the served folders. Panels resolves old API and file addresses to the current Manager before it checks access. The same Manager receives the action. The prepared installer restores the original folders and database if the trial fails.

## Chief

Chief is the special case. It is a global principal that stands above everything, with its own retained conversation and settings. Tickets can be assigned to Chief directly. Chief is not stored as an ordinary Manager, has no goal field, and can never be settled. Its default avatar is a steel Centurion. The Chief can use steel, gold or any Manager colour. The owner and Chief can change it through `PUT /api/workers/chief-of-staff/avatar`.

The owner or Chief can move a Manager or the Chief to another registered machine. The same [move rule](tickets.md#where-the-worker-runs) requires pushed work and proof that the old agent stopped. A fresh conversation reads the current record there. The agent keeps its identity and responsibilities. Its private memory stays on the old machine.

## What a Manager does

A Manager acts through the same routes as everyone else. It has no private API. [Authority](authority.md) limits it to its own record and its current children. It can create child Tickets, approve or send back their proposals, message them, delete them, and restart a Worker that errored. It can move a Ticket to a different machine or hand it to another Manager or the Chief. A handoff ends its authority over the Ticket.

The Manager can edit its own page directly. A captured document revision protects an edit from replacing newer content. Its plain goal field states its purpose. Artifacts hold supporting files. Neither replaces a page document.

## The page and its headline

Chief and each Manager keep a page in the shared page kit: text, checklists, tables, layouts, and charts. The page is a dashboard for the owner. Steps are checklists and numbers are charts. Text adds context that they do not show.

Charts read the shared, dated [measures](measures.md) and datasets. The server does the arithmetic and the browser only draws it. A chart with a date axis offers daily, weekly, and monthly bars. A page's charts come in one read with a revision that moves with the page, the measure data, and the day, so the browser reads them again only when it moves. Some charts carry manual controls that write to a shared manual measure. A missing value stays missing. A line or bar chart keeps its whole card in every state: with no readings it says "No data yet" inside an empty plot, and while its readings load it draws the empty frame. Lines run straight from reading to reading, whole readings get whole-number ticks, and a measure chart's headline says which day its number is. A line chart with a legend draws many named lines, each in its own palette hue or dashed, and its legend turns single lines on and off for that browser tab. Charts split by `project` or `project_id` use the shared series colours in order and show no legend. A press names the [projects](projects.md). A stacked column reads as one bar: one outline, rounded only at its end, with its parts edge to edge.

A table can hold authored rows or bind to a dataset. The binding selects a date, dimensions, or numeric fields for its columns and specifies how many recent periods to display. The table refreshes with the page readings after the source publishes results. A note reports unavailable data and incomplete coverage.

The page can name one chart or checklist block as its **headline**: `page.headline = {block_id, deadline?}`. Panels computes its status: a chart from its own target, and a checklist from whether every item is done by the optional deadline. The web and desktop sidebars show the status on hover.

The owner, Chief, Managers, and Workers talk through Send Message, which delivers a real prompt into the recipient's conversation. Two Managers can message each other. That is speech, not authority over each other's Tickets.

## How a Manager hears about work

Some events become **notices**, real prompts sent to the responsible Chief or Manager conversation:

- a Ticket proposal parked for that Manager or for Chief, with the mover's name if the review changed hands;
- a review that someone else moves away from that Manager or Chief;
- a worker step erroring on an ordinary Manager's child Ticket;
- a Ticket turn failing when an agent holds that Ticket's review;
- a [measure source](measures.md) failing when that Manager or Chief is responsible for it;
- a Ticket moved to that Manager or the Chief by someone else;
- a Ticket that reaches its final Stage after someone else approves it or Panels accepts it automatically;
- a message that Manager or the Chief sent that did not arrive.

Each notice is a [need](needs.md), written in the same transaction as the event that caused it. The mover sends every waiting notice for one recipient as one message, so a crash cannot lose one and a later change cannot repeat one. The mover drops stale notices, such as a completion notice for a deleted Ticket. Backlog pauses an undelivered proposal notice until resume. Completion and failure notices still go out. Replying to a notice approves nothing. Proposals are decided only through the [Ticket lifecycle](tickets.md).

Owner events reach the owner through [Review](review.md) and [notifications](notifications.md) instead.

## Settlement

Settling a Manager is a presentation control, and only the owner and the Chief may do it, with the same effect. A Manager cannot settle another Manager. A settled Manager leaves the active part of the Workspace rail and can be reopened from Settled. Its children keep running, and their parked approvals stay in Review until decided. Their unread messages and asks leave Review while the Manager is settled, and come back if it is reopened or the Ticket moves to a live Manager. Settled means "don't put new work here", not "stop". Each rail card carries its background with its words through movement, size changes, and fades.

## Launch setup

The owner and Chief set the default backend, model, and reasoning for new Managers, and can choose them when creating a Manager. They can change any one Manager's model and reasoning with `panels manager configure`. A change applies to the next message and does not interrupt a running turn. An existing conversation keeps its backend. Switching backend means starting a new conversation.

## Where it shows up

Manager and Chief pages display their text without owner edits. Agents still update the text through their tools. Charts, tables, checklists, and conversations retain their controls.

The Workspace shows Chief first, then active Managers. In Focus and All, each card has a compact header above one list of Tickets. Each row shows one mark, and rows with the same mark stand together: Needs your approval, then the blue dot (a message for you or a question to answer), Paired, Errored, Awaiting an agent's approval, working, and idle rows last. A pointer resting on a mark names it. The marks that need you take the card's colour, and every spinner in a card is grey. Every spinner in the app turns in step. `web/src/lib/railMark.ts` decides the mark and its place. Settled Managers open from the Settled icon in the sidebar's bottom bar. A Manager page shows its header, recap, conversation, and current work. The Goal and Artifacts rows start closed on each visit and open into a card. The Goal row says "Not set" when the Manager has no goal, and the Artifacts row shows the file count.

Web and desktop save the sidebar choice. The switch goes from Managers only to Focus to All. All is the default and shows every Ticket. Focus hides agent-owned work and Tickets that need an agent's approval, with an exception for Tickets with a message for the owner. Managers only shows large illustrated cards for Chief and each Manager without Tickets. The portrait character selects the scene on every device. Managers with the same character share the scene in their own colors. Settled works the same in all three views.

Ticket groups appear below the header, before the document. They use the sidebar order, with Backlogged and Done last. Done shows the most recently completed Tickets first. Later edits do not change that order. Sidebar Focus does not affect the page. Needs your approval and Paired start open. Each group keeps its count when open or closed. An open group loads one page at a time and shows activity and unread marks. A closed group hides every Ticket. The choice lasts for the visit. Empty groups stay hidden. Recap previews stay in the sidebar.

Chief and Manager recaps keep the time of their latest nonempty recap. Manager lists show active Managers by default, with recap freshness and a count of each Manager's Tickets by need. Backlogged and done Tickets have their own counts and never count as waiting. Workspace reads also include each child Ticket's recap and freshness.

`panels manager show` gives the page's read and edit commands. `panels page` reads and edits Manager and Chief documents, and `panels page schema` explains the accepted content. The plain purpose, recap, and artifacts remain separate.

`panels page preview` shows an agent its page as the owner sees it. Agents cannot open the web app, so the command loads this installation's built app in a headless Chromium and saves a desktop and a phone image. Each API read goes through the agent's own CLI read path, and the command refuses every write, so a preview changes nothing. The browser's live socket is answered inside the command from the HTTP navigation snapshot. The command lists any read that failed, because that part of the image can be empty. The machine needs a Playwright Chromium. Without one, the command prints the install command.

## Decisions that shape it

- **No private API.** A Manager's power is exactly what the authority rule gives it over its current children.
- **Notices are written with their cause.** A supervisor is never told about something that did not commit, and never misses something that did.
- **Settlement hides. It does not stop.** Work in flight always finishes or fails on its own terms.

## Code

- `server/managers/`: the record, settlement, launch settings, and avatars (`logic/avatar.ts` holds the catalog and the default rule).
- `server/pages/`: page charts, readings, and headlines.
- `server/needs/`: notices and the mover that delivers them.
- `server/worker_settings/`: Chief's own settings.
- `web/src/components/ManagerWorkspace.svelte` and `web/src/components/ChiefConversation.svelte`: the screens.

_Last verified: 2026-12-18._
