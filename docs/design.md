# Design

Headroom's interface is meant to feel like a quiet desktop: near-black surfaces, almost no chrome, and content that is the thing itself. The owner built the tool, so the screen does not explain it back to him. [`DESIGN.md`](../DESIGN.md) holds the principles and `assets/tokens.css` the values. This page is how they show up in the product and how screens are assembled.

## How the principles show up

- **One accent, one meaning.** The soft steel accent means a person is needed: a pending approval, a required action, the enabled Send control. It stays out of ordinary agent prose. The approval control is the one strongly raised surface, so the gate is the most visible thing on a screen. Settled state is quiet. Done and error have their own small marks and are not the accent.
- **Content only.** A conversation turn is its text and a Ticket field is its value. Labels, avatars, timestamps, and counts appear only when they do work.
- **Asymmetry.** The owner's message is a contained pill. The agent's message is bare prose. See [Conversations](conversations.md).
- **Depth without borders.** Wells are recessed, scroll areas fade into their bars, and menus share one shadow. A hairline appears only where a list has a real seam. Selection is a sunken surface, not a border.
- **Feedback for anything that waits.** A running agent shows streaming dots or a working mark, and loading shows a skeleton shaped like what is coming. A surface is never silent while work is in flight.
- **Shared scales.** Type, space, and radius come from one set of tokens, with a single sans face. Monospace remains for code, diffs, and tool output.

## The page kit

Screens are assembled from a small shared kit rather than a new layout per feature:

- a screen header with a title and at most one piece of meta;
- rows for lists, with space as the separator;
- disclosures for detail that does not deserve a page;
- skeleton regions that load in the shape of their content;
- few buttons: a rare primary action, a quiet action, and a pill;
- chips and pills that name a Project, a count, or a state;
- a stage mark that carries Ticket and conversation state.

Settings and Usage share the core page measure and title band. Their controls use the shared button and segmented styles.

Settings follows the ordinary settings pattern of macOS, Linear and the Claude app. While it is open, it takes the workspace rail's place: Back to Panels, a search field, and seven sections in three groups (Panels: General, Notifications; Agents: Agents, Workers; System: Machines, Backends, Diagnostics). The rail keeps its width and its foot. Each page has the line "Settings" above its title, and the title row holds the page's action. Rows are flat with hairlines between them: the label and description on the left, the control on the right. Agents and Workers list rows open a detail page. A switch saves at once and moves back with an error under its row if the save fails. Its on state is the neutral primary fill, not the accent. The workflow editor keeps an explicit save in a sticky "Unsaved changes" bar. Search finds every setting row, Agent and Worker. On a phone the section list is the first screen. Old Settings, Config, VPS and Notifications addresses redirect to their sections.

Diagnostics is the VPS dashboard. Its compact dashboard uses two equal columns on desktop and one on phones. Short plots retain labeled axes and explicit freshness states. Wide tables scroll within their column on phones; controls and details remain available.

Some screens add layout rules in `assets/app.css`, keyed by a `data-screen` name. Most screens rely on the kit alone.

Chief and Manager pages use a separate page kit for checklists, charts, tables, layouts, and text. This kit uses underline tabs with plain labels on Chief and Manager pages, below section headings or above standalone content.

## The head of a work page

Ticket, Manager and Chief pages open the same way:

```
where the page lives                                   •••
Title
The recap
its age · Ask for a recap
```

- **One line above the title.** It says where the page lives and never wraps. A Ticket shows its machine's icon, its Project and its type. A Manager shows its Project, and Chief shows "All projects". Backlogged or Settled joins these facts when true.
- **One menu.** The page's actions are behind •••. A machine move that is running, or not yet seen, also shows on the line.
- **The ask sits with the recap.** The recap carries its age and the ask for a new one. While an asked recap is awaited, its place says "Writing a new recap". The wait ends on its own if no recap comes.
- **No working mark here.** The head of the page does not show whether the agent is working. The conversation does.
- **Outcomes stay below.** A failed ask, a cleanup result or an action that failed is told under the recap.

## The iPhone Sidebar

The iPhone has no tab bar. A slide-over Sidebar copies the web sidebar's cards, status marks and headline tags: Chief, the active Managers, a collapsed Settled group, and Review and Settings at the bottom. Review is the root. The [iPhone guide](../ios/README.md#sidebar) describes the native behavior.

## The conversation is the strictest screen

Focus mode hides tool noise and Full shows the notebook. The toggle is a lens on one transcript, not two views. Both lenses show "Working for" with a live count on every running turn, whoever started it. When a turn ends, Focus keeps its head only if the owner started the turn or the turn sent him a message. The composer is recessed and shows the model and effort actually in force. Other screens borrow its rules, which makes it the best place to see a violation.

## Decisions that shape it

- Token edits retune the whole app, and kit edits retune every screen that uses them. A new screen that adds a second accent, a heavy border on every card, or a caption on an obvious control has left the system.

## Code

`assets/tokens.css` holds shared values, including the conversation's `--cv-*` roles. Conversation rules sit in one section at the end of `assets/app.css`, one rule set per purpose; a conversation component's own markup is styled in its scoped `<style>` block. Their tests follow components and behaviors.

`assets/tokens.css`, `assets/app.css`, and `web/src/components/` for the kit, including `ScreenHeader`, `ListRow`, `StageMark`, `Button`, `SkeletonRegion`, `Disclosure`, and `conversation/`. The page kit is in `web/src/components/pageKit/`. The head of a work page is in `web/src/components/pageHeader/`.

_Last verified: 2026-11-04._
