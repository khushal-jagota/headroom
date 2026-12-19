# Design

Panels's interface is meant to feel like a quiet desktop: near-black surfaces, or warm paper in the light theme, almost no chrome, and content that is the thing itself. The owner built the tool, so the screen does not explain it back to him. [`DESIGN.md`](../DESIGN.md) holds the principles and `assets/tokens.css` the values. This page is how they show up in the product and how screens are assembled.

## How the principles show up

- **One accent, one meaning.** The soft steel accent means a person is needed: a pending approval, a required action, the enabled Send control. It stays out of ordinary agent prose. The approval control is the one strongly raised surface, so the gate is the most visible thing on a screen. Settled state is quiet. Done and error have their own small marks and are not the accent.
- **Content only.** A conversation turn is its text and a Ticket field is its value. Labels, avatars, timestamps, and counts appear only when they do work.
- **Asymmetry.** The owner's message is a contained pill. The agent's message is bare prose. See [Conversations](conversations.md).
- **Depth without borders.** Wells are recessed, scroll areas fade into their bars, and menus share one shadow. A hairline appears only where a list has a real seam. Selection is a sunken surface, not a border.
- **Feedback for anything that waits.** A running agent shows streaming dots or a working mark, and loading shows a skeleton shaped like what is coming. A surface is never silent while work is in flight. On the iPhone, pages use no skeleton blocks: the title and any saved copy show at once, the rest in one frame, and a small ring only after 1 s.
- **Shared scales.** Type, space, and radius come from one set of tokens, with a single sans face. Monospace remains for code, diffs, and tool output.
- **Two themes.** Dark and one warm light theme. Settings → Appearance chooses System, Light or Dark for each device; System follows the device and changes with it. Web pages and native iPhone views use the same palette. The iPhone shares its choice with the share sheet. Avatars are the same in both: the felt is an object, not a surface.

## The page kit

Screens are assembled from a small shared kit rather than a new layout per feature:

- a screen header with a title and at most one piece of meta;
- rows for lists, with space as the separator;
- disclosures for detail that does not deserve a page;
- skeleton regions that load in the shape of their content;
- few buttons: a rare primary action, a quiet action, and a pill;
- chips and pills that name a Project, a count, or a state;
- a stage mark that carries Ticket and conversation state.

Settings pages share the core page measure. Their controls use the shared button and segmented styles.

Settings follows the ordinary settings pattern of macOS, Linear and the Claude app. The Settings icon opens a drawer above the sidebar's bottom bar and keeps the current page visible. The drawer lists Notifications under Panels, Agents and Workers under Agents, and Usage, Machines, Backends, and Diagnostics under System. Choose a section to open its page. Press the icon again to close the drawer. From a Settings page, this returns to the previous page. Each page has "Settings" on its top line, and the title row holds the page's action. Rows are flat with hairlines between them: the label and description on the left, the control on the right. Agents and Workers list rows open a detail page. The Workers list accepts search terms for the name, model and effort. A switch saves at once and moves back with an error under its row if the save fails. Its on state is the neutral primary fill, not the accent. The workflow editor keeps an explicit save in a sticky "Unsaved changes" bar. On a phone the section list is the first screen. Old Settings, Config, VPS, Notifications and Usage addresses redirect to their sections.

Diagnostics is the VPS dashboard. Its compact dashboard uses two equal columns on desktop and one on phones. Short plots retain labeled axes and explicit freshness states. Wide tables scroll within their column on phones; controls and details remain available.

Some screens add layout rules in `assets/app.css`, keyed by a `data-screen` name. Most screens rely on the kit alone.

Chief and Manager pages use a separate page kit for checklists, charts, tables, layouts, and text. This kit uses underline tabs with plain labels on Chief and Manager pages, below section headings or above standalone content.

## The Stage

Every wide page, in a browser and in the desktop app, stands in one frame, the Stage:

```
┌ top card ──────────┐ ┌ page ─────────────────────────────────┐
│ ● ● ●  ▯       ◐ ·· │ │ where it lives › name        actions │  top line
└────────────────────┘ │                                       │
  Chief, Managers      │ Title                                 │
  (the list)           │ …                                     │
┌ bottom bar ┐ ┌─────┐ │ ── Idle ─────────────────────── Open ^ │  dock row
│ 2 to review│ │ ▤▥⚙ │ │ [ Write a message                   ] │
└────────────┘ └─────┘ └───────────────────────────────────────┘
```

The ground is darker than the page, and the page is one inset panel with rounded corners. The sidebar's top card holds the window's own controls: the window buttons in the app, the sidebar button, and the three-stop Focus switch, all on one left edge. The cards, the Manager bubbles between them and the page keep one 8px rhythm. The list shows no scroll bar, and each end dissolves into its card only while more of the list is out of sight past it. The whole sidebar moves as its top card does: resized, it eases to the new width. Hidden, the page slides over the sidebar, which stays whole under it, and the top card narrows into the sidebar button, which stays on the page with the Review count. Shown, the page slides off the sidebar the same way. Its bottom bar holds the places outside the list as two cards. The Review card is the link to Review and reads like the Review page: the count, "to review" and its icon, or "All clear". As the sidebar narrows, the words fade out where they no longer fit, and the count and the icon come together in the middle of the card. The card beside it holds Settled, Usage and Settings as icons. Each icon opens upward in one card above both, to the height of its content, one at a time, and the same icon closes it. The Usage card shows each account by its provider and email, with its limits as bars under each model's heading, the percent left, and one refresh.

Each sidebar row links to its page. A Ticket shows the same mark and hover name in the sidebar and on its Manager or Chief page. A plain click opens it in place, and a modifier or middle click opens it in a new tab. Rows are not dragged, so a press that moves a little still opens the row. Right-click opens a menu at the pointer: Open in new tab and Copy link, then the same actions as that page's ••• menu, from the same component (`TicketLifecycleControls`, `HolderActions`). The desktop app has one window and opens its own pages there, so its menu has no new tab. On a phone a long press still shows the row's preview, and no menu opens.

The ground carries the owner's character ([`DESIGN.md`](../DESIGN.md), "Character in the frame"). A Manager’s page, Tickets and Review cards take the deep step of its avatar colour. The same applies to the Chief. Only the gutter uses softer cobalt and magenta. Review takes the Chief’s color on its base and final pages. Settings and files leave the ground plain. The colour is one layer inside the ground, under every card and the page, so it only ever shows in the gaps, as one solid colour. Moving to another place crossfades straight from one colour to the next, with no pulse. The ground has one owner, which decides every fade and pulse: the pages only say where you are and what Review shows, and every change of colour or step takes the same crossfade. Hovering a sidebar card leaves the ground as it is. Managers only gives each Manager and Chief a large scene behind the portrait and full name. Gray gives way to one color on hover or keyboard focus. Selection brings out the richer palette. Focus and All keep the 52 px portrait even when no Tickets appear. The avatar is a felt character with eyes ([Managers](managers.md)); the avatar beside the page title opens its editor. The name stands alone in its header. A Manager's headline status (Off track, At risk, On track) shows at the end of the title in its hover card, and Settle is in the Manager page's ••• menu. The bottom card's places show a deep tile on hover, both three-stop switches rest gray, take color on hover and pulse on a change, and links in text are rose at rest and show a cobalt block on hover. These bright colours sit outside the steps. A few controls take one on hover only: a ready Send and Approve and Send it back turn cobalt, Stop and the conversation's Open and Close pink, and the sidebar button violet.

Review is the one place that pulses. Its base page keeps steel blue seams. Each card takes the colour of its Manager or the Chief, and a card that lands after another card, after Approve or Skip, pulses them in that colour, on one pulse defined in the tokens. The first card after the base page, or one reached from another page, only crossfades. The striped count at the top right takes the gutter color and sits behind the cards and controls. The final page fades in brighter blue seams while new cards wait, deep ones when nothing is new, a field of faint blue halftone dots that grows into the page's bottom-right corner, and a cut-out square of coloured card in one of five designed spots, the next one each visit. The square cycles through active Managers in sidebar order. If none are active, it shows the Chief. Phones show only the dots.

The page's top line says where the page lives on the left and holds the actions of what is on screen on the right. The page's name joins the place when its title scrolls under the line and while a conversation is open. The top line, the title, the line under it, the body and the composer stand at the same place on every page, so nothing moves between pages. The line under the title keeps its height when it is empty, so the body starts at one height; only a recap longer than one line pushes it down. A narrow line shortens its place first, then folds its last actions into a "•••" menu. A phone keeps its bottom bar, and each page keeps its line in place.

The conversation opens from the bottom, and the top line does not change. Closed, the dock row is a rule, the status and Open, and a click anywhere on it opens the conversation. Open, the rule leaves; the status, the Focus / Team / Full switch and Close stay, Close where Open was, and a click anywhere on that row but the switch closes it. The switch is the sidebar's three-stop knob with no words: a hover and a screen reader name the stop, and F moves to the next stop. A click beside the conversation, Escape and ⌘J close it too. The conversation's options (Stop the agent, New conversation, Earlier conversations, Copy workspace path) lead the page's ••• menu while it is open. A phone keeps the conversation's own header and its ••• menu.

On Chief and Manager pages, live updates leave the reader at the same content. A new document tab can scroll its own strip to reveal the selection.

## Keys

The web app and the desktop app answer the same keys, and one table holds them: `web/src/lib/keyboard/shortcuts.ts`. The command menu (⌘K), the shortcut sheet (? or ⌘/), the tooltips and the key caps all read their keys from it. Keys are written for a Mac; on Windows and Linux, Ctrl takes the place of ⌘. One listener decides each press, in this order: an open layer (the menu, the sheet, a picker) takes keys first, then ⌘ chords, which work while typing, then esc, which closes what is open or leaves the text box, then plain keys, which never fire in a text box. A page registers its own keys while it is on screen, so Review's ⌘↩ and ⇧⌘↩ approve and send back from inside the note, and a conversation's ⌘J opens and closes it. After a decision made from the note, the next card's note takes the caret, and the stage picker never hands focus to Approve. In Review, N starts a pass over new cards, and Shift+S starts a pass over skipped cards. Each key works when its button is available. A key pressed inside an open artifact reaches the page too, unless the artifact answers it.

## The head of a work page

Ticket, Manager and Chief pages open the same way:

```
where the page lives                                   •••
Title
The recap
its age · Ask for a recap
```

- **One line above the title.** In the wide layout it is the Stage's top line. It says where the page lives and never wraps. A Ticket shows its machine's icon, its Manager and its type. A Chief Ticket names the Chief as its Manager. A Manager shows its Project. The Chief page shows the Chief’s avatar and "Chief of Staff". Backlogged or Settled joins these facts when true. A Review card shows its owner: a Ticket card its Manager, a conversation card the Manager or Chief whose conversation it is. A name that is already the place does not join it again. On a phone, Review's actions take short labels, such as "Skipped 2" and "Open", so that the owner fits. Only a very long name is cut, at its end.
- **One menu.** The page's actions are behind •••. While the conversation is open, its options lead the same menu. A machine move that is running, or not yet seen, also shows on the line.
- **The ask sits with the recap.** The recap carries its age and the ask for a new one. While an asked recap is awaited, its place says "Writing a new recap". The wait ends on its own if no recap comes.
- **No working mark here.** The head of the page does not show whether the agent is working. The conversation does.
- **Outcomes stay below.** A failed ask, a cleanup result or an action that failed is told under the recap.

## The iPhone Sidebar

Review is the iPhone root. The [Sidebar](../ios/README.md#sidebar) shows the Chief first, then active Managers in their saved order. Each card pairs a large portrait with the full name and reserves space on the right for conversation signals. Review, Settled, Usage and Settings stay at the bottom.

## The conversation is the strictest screen

Focus mode hides tool noise and Full shows the notebook. The switch is a lens on one transcript, not three views. One server rule decides what each stop holds, for the web and the iPhone: what the owner said and decided (the owner's messages, and the owner's decisions that carry a note), messages to the owner, asks and their answers, Tickets created, Safety check blocked, background tasks and subagents, and the turn lines. Messages between agents, decisions by the Chief or a Manager, Worker briefs, steps, runs of steps, working notes, Panels system messages, model changes and compaction stay out of Focus. Team, the middle stop, adds what passed between agents: messages to and from other agents, and the proposals this agent filed, approved or sent back ("Proposed What Changes", "Approved Plan", with the Ticket's title). Decisions this agent received keep the Focus rule in Team. Everything else stays in Full. A decision on a proposal is its own row, "Sent back Wireframe" or "Approved Plan", with who decided and the note under it. The Worker brief that follows it is one folded row. A turn's gap never stands without its line: a turn shows its line in Focus and Team when a person or an agent opened it, or when the lens draws any of its rows, such as a subagent a step turn started. Every item is one row in one shape: icon, label, preview. A ring takes the icon's place while the thing runs or waits, and the row opens into a card that holds its details. While a turn and its background tasks run, the dock row's status says “Working for”, and the thread draws no clock. When they finish, the row says Idle, and “Worked for” with the total joins the thread after the turn's last shown row. An earlier turn whose background work still runs after a later turn began counts at its own end, “Working for 9m”, until that work ends. A stopped turn ends with its stopped line instead. The iPhone app keeps its earlier rule for now: the turn's line heads the turn and counts while it runs. The composer is recessed and shows the model and effort actually in force. Other screens borrow its rules, which makes it the best place to see a violation.

## Motion

The web, desktop and iPhone apps share four springs for a small change in place, content that moves, the sidebar's frame, and colour across a large area ([`DESIGN.md`](../DESIGN.md), "Motion"). A caller says where a thing goes and names a spring, never a timing. The browser engine keeps each moving value as a spring it can solve at any instant, so a new target starts from where the thing is and how fast it moves: a card, a sheet or a sidebar row turned halfway does not jump, and a new change never waits for the last one to end. It hands each move to the browser as web animation keyframes, so transform and opacity run on the compositor. CSS moves (hover, colour, the sidebar) use curves made from the same springs. Moves that write layout every frame, such as the conversation's height and its scroll, take the same spring's progress on one frame loop per conversation. Loading never moves what is shown: a placeholder takes the size of what is coming when that is known, takes none inside a card that opens. A page changes at the click. It draws its line, title and composer at once from what the sidebar already holds. Its body waits for what the page reads (its record, its composer's model, its file count, and the first rows of its Tickets card) and then comes in one piece, with a short fade if it came after the page drew. The reads start when the pointer reaches the link, so the body is usually there at the click. No wait under a second shows a placeholder, the same second the iPhone waits. A placeholder that does show stays at least 400 ms, so it never flashes. Fonts and backend marks load once the first screen has drawn, so no page waits on one.

## Decisions that shape it

- Token edits retune the whole app, and kit edits retune every screen that uses them. A new screen that adds a second accent, a heavy border on every card, or a caption on an obvious control has left the system.
- Character colour stays in the frame and in moments. Charts use the shared series palette.

## Code

`assets/tokens.css` holds shared values, including the conversation's `--cv-*` roles. Conversation rules sit in one section at the end of `assets/app.css`, one rule set per purpose; a conversation component's own markup is styled in its scoped `<style>` block. Their tests follow components and behaviors.

`assets/tokens.css`, `assets/app.css`, and `web/src/components/` for the kit, including `ScreenHeader`, `ListRow`, `StageMark`, `Button`, `SkeletonRegion`, `Disclosure`, and `conversation/`. The page kit is in `web/src/components/pageKit/`. The head of a work page is in `web/src/components/pageHeader/`. SwiftUI uses the same duration and bounce in `ios/Panels/Core/Theme/PanelsSpring.swift`. The web motion engine is `web/src/lib/motion/`: `springs.ts` (the springs, copied into `tokens.css` by `web/scripts/write-spring-tokens.ts`), `engine.ts`, `presence.ts` (things that arrive and leave) and `fold.ts`. The seams are `web/src/lib/stage/seams.ts` and `web/src/components/stage/StageSeams.svelte`; Review's count and final square are `ReviewCount.svelte` and `ReviewFinalSquare.svelte`.

_Last verified: 2026-12-19._
