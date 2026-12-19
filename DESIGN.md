# DESIGN.md — the planner's visual language

The *values* live in `assets/tokens.css` (the only place a colour, radius, spacing step,
or type size is written — never hardcode one). The pace of every move is written once, as four
springs in `web/src/lib/motion/springs.ts`, and a script copies them into `tokens.css`. This file is the *how*: the
principles those tokens serve. Warm near-black surfaces, one accent — the soft steel
`--accent-bright` — that means "needs the human", a shared sans type scale. Restraint
over decoration. How those choices show up in the product is `docs/design.md`.

**Two themes.** Dark is the default look; the one light theme is warm paper in the spirit of Claude's
light mode (owner, 19 Dec), with no variants. `tokens.css` gives every colour token its dark value in
`:root` and its light value under `:root[data-theme="light"]`; a token that reads the same on both
grounds (the bright set, chart series, media overlays) is written once. Lifts, tracks and hairlines
over a surface use `rgb(var(--lift-rgb) / n%)`: white on dark, warm ink on paper. On paper the colour
steps turn round: deep is a pale wash of the fill, light is darker than the fill, and the fill is shared.
Pages take a step through `colourStep`, which reads the light step first. The Felt 2 avatars always use
the dark steps and fixed ink, so a character looks the same on either ground.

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
- A row that opens and closes content below it carries `disclosure-row`. One rule in
  `assets/app.css` lights it only under the pointer. Keyboard focus keeps its outline.
  At rest it looks the same open or closed: nothing lights a row because it is open.
  The stage that holds a proposal splits its header into two keys, the stage and
  "Approver User", 8px apart like the Manager cards. The stage key is a disclosure row. The
  approver key lights cobalt, from the bright set, and stays cobalt while its list is open.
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
   The deep colours of "Character in the frame" live in the frame, short moments and a few controls under the pointer.
   Charts use their own series palette. One exception: in a sidebar card, the marks that need you (the dot,
   your Review icon, Paired) take the card's colour in place of the accent. There the mark's shape says
   "needs you", and every spinner in the card stays grey.


5. **Asymmetry carries meaning.** Different things look different. The human's message is a
   contained pill; the agent's is bare prose. The gate is the accent; settled state is quiet. Don't
   make everything a rounded card with a shadow.

6. **Scannable and self-evident.** Design billboards, not brochures — visual weight equals
   importance. Use conventions (chevrons, a search glyph, top-left identity) over cleverness. If
   it needs an instruction to use, redesign it, don't caption it.

7. **Feedback for anything that waits.** A real gateway round trip is ~10s. Show it: dots that
   hand off to smooth streaming, a working marker on a running ticket. Never leave a surface
   frozen and silent. Every spinner turns in step: one turn (`--motion-loop-spin`), started on the
   page's clock, so all spinners point the same way at every moment.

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
  intense, with the richness of the gutter blue and crimson.
- **Colour steps.** Every colour has five steps of one depth, darkest first: **deep** (the gutter),
  **rest** (a small mark at rest), **lit** (a mark pointed at, open or unread),
  **fill** (the swatch; a sidebar mark that needs you) and **light** (the felt highlights; that
  sidebar mark on a row or header pointed at or open). Each step has a token, `--colour-<name>-<step>`.
  The blue and crimson gutters retain their original hex values. Other steps use OKLCH for Display P3 screens.
  A fade within one colour moves along its steps. A change between colours uses the crossfade below.
- **The bright set.** Buttons, icons and moments keep one bright colour each, outside the steps:
  the bottom card's tiles, the Focus switch, links, Review's final squares and the controls
  below.
- **Each Manager owns a colour.** Its avatar, page, Tickets and Review cards share that colour.
  The same rule applies to the Chief, even on a Ticket with a Project. Review takes the Chief’s colour on its base and final pages.
  The gutter uses the deep step with lower chroma for cobalt and magenta only. StageSeams handles each change, including the preview in the avatar editor.
- **The editor starts with Colour.** The 13 numbered colours appear in seven columns above Character and Eyes.
  The Chief also has steel and gold. Steel is its default. A pointer or keyboard focus previews a swatch throughout the frame.
  Done saves the avatar and colour together. Cancel, Escape or an outside press restores both.
  Shuffle keeps the colour. Reset restores all defaults.
- **Charts use the shared series palette.** For a split by project, each stack segment, line or grouped bar takes the next series colour.
  A press names the parts. These charts have no legend.
- **One solid colour.** The seams show one step of one colour. A layer on top replaces the colour
  beneath it, so the frame never shows a muddy third colour. Hovering a sidebar card leaves the
  seams as they are.
- **The avatar carries the colour into the sidebar.** Each Manager's name, and the Chief's, starts
  with its Felt 2 avatar, dyed in its colour: 52 px in Focus and All, 40 px in the hover card and the page
  title, 32 px in the settled list, 20 px in a page's top line. It rests a little dim and lights
  with its name. The sidebar avatar uses Rest or Lit in its shadows and keeps its felt highlights. Its gaze follows the pointer across the whole card, even when the list scrolls. Each header and Ticket keeps its own highlight and preview.
  Managers only uses the large illustrated card for every Manager and Chief. The same portrait and name move as the card changes size.
  The iPhone keeps the rich scene colors at all times.
  In Focus and All the avatar box starts 12 px inside the card. The artwork starts 16 px in at rest. The name wraps at a 72 px inset. A single line gives a 60 px header with 4 px above and below the avatar. A Ticket list adds a 4 px gap and 4 px on each side and below.
- **The seams have one owner.** `StageSeams.svelte` alone decides how they move. Callers give
  intents only: the place's colour, and what Review shows (a card, the final page, or nothing).
  No caller passes a timing, a fade or a pulse.
- **Every change crossfades.** A new colour or step is drawn underneath and the old one fades
  off the top on the colour spring, never darker or brighter on the way. The first paint and
  reduced motion show at once.
- **One pulse.** The seams and count in Review share a pulse with the Focus switch. Each
  comes in over `--pulse-in` (160ms), holds `--pulse-hold` (80ms) and goes over `--pulse-out`
  (600ms). Nothing writes its own timing.
- **Reward on action.** In Review a card that lands after another card, after Approve or Skip,
  pulses the seams in its Manager’s or the Chief’s colour, from its deep step up to its rest step. The first card
  after the base page, or one reached from another page, only crossfades. The striped count of cards left
  follows the gutter color and its pulse behind the cards, controls and text.
  The final page crossfades to the Chief’s Lit step while new cards wait and Deep when nothing is new.
  Each visit advances the square through five positions. Portraits cycle independently through active Managers in sidebar order.
  The portrait fills 80% of the square before the panel clips it. Its eyes and head follow the pointer across the page.
  The square moves or shrinks to clear the headline, buttons and composer. It disappears if less than 80 px fits.
- **Small touches.** The bottom card's places show a deep tile on hover, one colour each; the
  Focus switch rests gray, takes color on hover and pulses on each change. The conversation switch does the same. Links in text are rose at rest and show a cobalt block with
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
