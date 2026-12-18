# DESIGN.md — the planner's visual language

The *values* live in `assets/tokens.css` (the only place a colour, radius, spacing step,
or type size is written — never hardcode one). The pace of every move is written once, as four
springs in `web/src/lib/motion/springs.ts`, and a script copies them into `tokens.css`. This file is the *how*: the
principles those tokens serve. Warm near-black surfaces, one accent — the soft steel
`--accent-bright` — that means "needs the human", a shared sans type scale. Restraint
over decoration. How those choices show up in the product is `docs/design.md`.

Distilled from `tokens.css`, `PRINCIPLES.md`, and the Vylo conversation reference (no-divider fades,
bubble-less assistant, recessed composer).

## Surface roles

- `--surface-1` is the main neutral plane; `--surface-2` is the contained neutral
  plane for cards, controls, and the human message bubble. A page card has no edge: its
  fill alone separates it. The workspace rail's column takes the page's colour with no line
  between them, and `--surface-rail` fills its bubbles, one close step from the page.
  `--surface-raised` is the one floating plane, for popovers, menus, tooltips and hover previews (`#2a2a2a`), with a 1px
  `--border-raised` ring and `--shadow-float`; nothing nests a darker well inside it. The
  composer field is `--surface-input` with a 1px `--border-input` edge one step lighter.
- `--surface-recessed` is for wells, editors, code, and persistent selections.
- `--surface-ink` is the cool near-black conversation band and human-input panel;
  it also supplies dark foreground ink on bright fills.
- `--interaction-hover` is a translucent image over the element's own surface.
  It highlights the local foreground without assuming what lies beneath it.
  A row that opens into a card keeps this look on the card's header while the card is
  open, so the header reads as what opened the card and what closes it.
- `--scrim` dims the background behind an open layer. It is not the inverse of
  hover and does not share hover's strength.
- `--shadow-float` is the common shadow for menus, popovers, and floating notices.

## Principles

1. **Omit, then omit again.** Every element is guilty until proven load-bearing. Cut labels,
   chrome, and "helpful" text. The owner built this — don't explain it back to him ("remembers
   the thread", session ids, hint bars: gone).

2. **Content only.** Strip per-item decoration. No avatars, name labels, timestamps, counts, or
   action buttons unless they do real work. A conversation turn *is* its text; a ticket field *is* its
   value.

3. **Fade, don't divide.** Prefer no lines. Let scroll areas dissolve into solid bars (a mask
   gradient), and get depth from a recessed surface (`--surface-recessed` + an inset shadow) or a
   raise, not borders. Spend a `--border-color` hairline only where a real seam is needed.

4. **One accent, one meaning.** `--accent-bright` means *needs the human* — a pending
   approval, a required action. Never decorative. If the accent is everywhere it says nothing; that
   is why it stays out of ordinary agent prose and shows up on the gate and on the enabled Send control.
   The deep colours of "Character in the frame" below are not accents: they live in the frame, in
   short moments and on a few controls under the pointer, never on a working surface. The one
   exception is a chart split by project: each part is its project's colour, so a project reads the
   same in the frame and in the chart.

5. **Asymmetry carries meaning.** Different things look different. The human's message is a
   contained pill; the agent's is bare prose. The gate is the accent; settled state is quiet. Don't
   make everything a rounded card with a shadow.

6. **Scannable and self-evident.** Design billboards, not brochures — visual weight equals
   importance. Use conventions (chevrons, a search glyph, top-left identity) over cleverness. If
   it needs an instruction to use, redesign it, don't caption it.

7. **Feedback for anything that waits.** A real gateway round trip is ~10s. Show it: dots that
   hand off to smooth streaming, a working marker on a running ticket. Never leave a surface
   frozen and silent.

8. **Use the shared scales.** Text uses six roles and five tones (the "Direction v2 roles"
   block in `tokens.css`): page title 26/600, section head 15/600, body 14/400 at 1.55,
   rail title 16/600, row 13.5/400 (500 when it needs the person), and Small 12.5/450 for
   eyebrows, group headings, meta, dates, counts, axes and table heads. Tones are strong
   (92%), primary (84%, body and recaps), secondary (62%, dimmed rows, secondary button
   labels), tertiary (45%, Small text) and faint (32%, placeholders and disabled). The older
   `--text-*` and `--type-*` names land on these, so no screen can reach a seventh size.
   Hierarchy comes from tone, not from more sizes and weights. Nothing marks a
   selected or current state with a left-edge line: selection is a fill. Every page has one
   line above its title (where it lives, then its own facts) and only its recap below; the
   rail keeps one left edge, with the Manager's name, not an indent, carrying its structure.
   There is one button (`Button.svelte`, `.button`): 28px tall, radius 8, padding 0 12,
   label 13.5/450; primary is inverse, secondary a 13% fill, ghost no fill; a hover adds
   one 6% step. There is one segmented control (`SegmentedControl.svelte`, `.segmented`)
   with a 12% selected segment, and one focus ring: 1.5px accent, 2px off the control.
   Surfaces use the 12px radius. The radius and spacing scales stay fixed; new sizes need
   an explicit design decision.

9. **One sans voice.** Content and controls use the same sans stack (`--font-ui`):
   the system face on a Mac, and the self-hosted Inter (`assets/fonts/`) everywhere
   else. Hierarchy comes from size, weight, spacing, and emphasis. Code, diffs, tool output,
   and `code`, `pre`, `kbd`, and `samp` retain monospace because alignment carries meaning. Italics are for
   input placeholders and the quiet line on a Manager page. One numeral stands outside the sans
   voice: Review's count of cards left, in heavy condensed Archivo, which is decoration, not text.

10. **Depth is rationed to the ask.** The one raised approval surface earns a top highlight
    and a long soft shadow, with the accent Approve glowing beneath.
    Nothing else on any page is elevated. Hairlines survive only where a real list needs a seam
    (the ticket stage spine, manager rows) and at the conversation rail edge; blocks are
    otherwise separated by space, not lines.

## Character in the frame

Working surfaces stay quiet: cards, rows, type and the conversation are as above. The owner's
character lives in the frame (the seams, the dark ground between the panels) and in short moments.

- **Deep colours, never dusty.** Every character colour is a token in `tokens.css`, deep and
  intense: pink, red, orange, green, cyan, cobalt, violet, the Chief's yellow and gold.
- **Seam colour is the project of what you look at.** A Manager's page and a Ticket take their
  project's colour, and so does each Review card. The Chief of Staff is All projects, its yellow,
  and so is a Ticket or card with no project. Review's base page keeps the needs-you blue.
- **A project has one colour everywhere.** The server numbers each project's colour: the next of
  the sixteen `--seam-project-*` colours in the order projects were made, starting again only past
  the last. The server holds the list; `tokens.css` and the iPhone copy it, and a test checks
  the copies. The gutter, the sidebar mark and the charts all paint a mix of that one colour. A chart
  split by project (stacked, grouped or lines) paints each part in its project's colour and needs no key; pressing a bar names
  the parts.
- **One solid colour.** The tint that stays (`--seam-tint`) is the colour mixed into the ground. A
  layer on top replaces the colour beneath it, so the frame never shows a muddy third colour.
  Hovering a sidebar card leaves the seams as they are.
- **The mark carries the colour into the sidebar.** Each Manager's name, and the Chief's, starts
  with a small rounded square in its project's colour, mixed into the ground the same way: at
  `--rail-mark-rest-mix` at rest, and at `--seam-hover-mix` while its name is lit.
- **The seams have one owner.** `StageSeams.svelte` alone decides how they move. Callers give
  intents only: the place's colour, and what Review shows (a card, the final page, or nothing).
  No caller passes a timing, a fade or a pulse.
- **Every change crossfades.** A new colour or strength is drawn underneath and the old one fades
  off the top on the colour spring, never darker or brighter on the way. The first paint and
  reduced motion show at once.
- **One pulse.** Review's seams and count and the Focus switch pulse; nothing else does. Each
  comes in over `--pulse-in` (160ms), holds `--pulse-hold` (80ms) and goes over `--pulse-out`
  (600ms). Nothing writes its own timing.
- **Reward on action.** In Review a card that lands after another card, after Approve or Skip,
  pulses the seams in its project's colour up to `--seam-pulse-peak`. The first card after the base
  page, or one reached from another page, only crossfades. The count of cards left flashes, then
  rests grey. The final page holds its blue mixed stronger into the seams,
  `--seam-final-new` while new cards wait and `--seam-final-idle` when nothing is new, and
  reaches it with the same crossfade, from a card or from another page. It also holds a field of
  faint blue halftone dots that grows into the page's bottom-right corner (`--final-dots-*`, on
  the phone too), and a cut-out square in one of five designed spots, the next each visit.
- **Small touches.** The bottom card's places show a deep tile on hover, one colour each; the
  Focus switch pulses its colour and goes back; links in text are rose at rest and show a cobalt block with
  white words on hover.
- **Controls under the pointer.** A few controls keep their look at rest and take a deep fill with
  white ink on hover: a ready Send cobalt, Stop pink, the dock's Open and Close pink, the sidebar
  button violet, and Approve and Send it back cobalt. A dim Send stays grey.
- **Reduced motion** keeps the colours and drops every animation.

## Motion

Every move in the app runs on one of four springs, owned by `web/src/lib/motion`. A spring has
a duration (how long the move feels) and a bounce (how far it overshoots).

| Spring | Duration | Bounce | For |
|---|---|---|---|
| state | 0.18 s | 0 | a small change in place: a menu, a count, a row that fades out |
| move | 0.32 s | 0 | content that moves or changes size: cards, rows, sheets, the composer, Review |
| frame | 0.40 s | 0.12 | the sidebar and its cards |
| colour | 0.50 s | 0 | colour over a large area: the gutter |

- **One owner.** A caller says where a thing goes and names a spring. It never writes a duration
  or a curve. CSS moves (hover, colour, the sidebar) use `--spring-*` tokens made from the same
  springs. A web test refuses a timing written anywhere else.
- **Content never bounces.** Only the frame, the sidebar around the work, has a little spring.
- **A move can change its mind.** A new target starts from where the thing is and how fast it
  moves, so a move stopped or turned halfway never jumps and never stops dead.
- **Nothing just appears.** Sheets, menus and dialogs arrive and leave on a spring. Moves use
  transform and opacity where they can, so they run on the compositor at the display's rate.
- **Loading never moves what is shown.** A placeholder takes the size of what is coming when that
  size is known, such as one row for each row on its way. Inside a fold it takes no size, so the
  fold only grows. What stands under a card that cannot know its size yet waits unseen.
- **A page comes at the click.** It draws its line, title and composer at once from what the
  sidebar holds. Its body comes in one piece when its reads are in, with a short fade if they
  came after the page drew. A wait under a second shows no placeholder. A placeholder that does
  show stays at least 400 ms, so it never flashes.
- **The pulse is not a move.** Review's pulse keeps its own beat (`--pulse-*`). Loops, such as a
  spinner, keep theirs (`--motion-loop-*`).
- **Reduced motion** puts every move at its end at once. Review keeps its short fade.

## Applied so far

- **The conversation** (`web/src/components/conversation/`, `web/src/lib/conversation/`,
  conversation styles in `assets/app.css`) — one right-aligned user pill (the only bubble),
  bubble-less **worker** prose, compact closed thought and tool details, one persistent
  status line, explicit permissions, and a recessed composer carrying the model and effort
  in force plus Steer, Send Now, run-when-free, Stop and New when applicable.
- **Shared typography across every screen** (`assets/tokens.css` type scale;
  `web/src/routes/*` + the `[data-screen="…"]` blocks in `assets/app.css`) — one
  system sans voice for content and controls, with monospace for aligned technical
  text. Size, spacing, and emphasis carry the hierarchy.

## Framing

The per-ticket agent is an **employee** taking on the task (not a "mind"). Its **ceiling** — the last
thing it may do on its own before it proposes and waits — is the grant, and its **holder** is who that
proposal is addressed to. Use employee / ceiling / holder language in copy.
