# Projects

A Project is a named catalog entry that classifies work and points at a folder. Projects exist so Tickets, Managers, and measures can say what they belong to, and so agents start work in the right place. A new install starts with an empty catalog, and the owner adds the first Project.

## What it is made of

A stable id, a display name, a summary, an optional folder on disk, and an optional Git repository URL and default branch. The summary is context for people and agents: what the Project is and which paths matter. Panels stores the folder but does not create it or manage its contents. The catalog has no delete and no archive. It grows by create and changes by edit.

The server assigns colours in creation order and repeats the palette after 13 Projects. A colour chosen when the palette was longer wraps round it the same way. The [owner and Chief](authority.md) can choose a palette colour or clear the choice to restore the automatic colour. Projects can share a colour. A choice never changes another Project’s colour.

The web and iPhone use the same palette as the server. New Projects, names and colours reach open sidebars, gutters and charts through the usual Project refresh.

## How work is classified

Managers and standalone Tickets each store a Project. A standalone Ticket made without one has none. A Ticket under a Manager takes its effective Project from that Manager. Moving a Manager moves its children. Measure sources are scoped to a Project too. A source's datasets must match its Project.

## What the folder and repository do

When the owner adds or changes a repository URL, the home executor can begin filling a missing Git mirror before any Ticket starts. It attempts one local file or plain HTTPS repository at a time. HTTPS preparation can contact the server early and skips Git credential helpers. SSH and joined machines wait for a Ticket.

Each new Ticket refreshes the repository and gets an independent checkout even if the early fetch failed or never ran. A Ticket can name a starting branch. Otherwise Panels uses the Project default branch, or the remote HEAD if none is set. The starting branch is also the default pull request target unless the Ticket explicitly names another target. A change does not switch an existing checkout. A Project without a repository URL gets a plain Ticket workspace folder. Neither the home nor remote machines inspect local folders to discover a repository.

The optional folder on disk is a stored note. No system reads it. The summary does not enter a prompt by itself. An agent that wants it reads the Project.

## Where it shows up

Project selectors on Ticket and Manager editing. A page chart split by the `project` field matches each code to a Project by its exact id (for example `project_panels`) and paints it in that Project's colour: each series of stacked bars or lines, and each bar of grouped bars. Any other code is grey and shows its own code. `panels project` and `/api/projects` read and write the same catalog.

## Code

`server/projects/`. Workspace preparation is in `server/ticket_workspaces/filesystem/preparation.ts`, and conversation start is in `server/runtime/conversation_start.ts`.

_Last verified: 2026-12-18._
