# Projects

A Project is a named catalog entry that classifies work and points at a folder. Projects exist so Tickets, Managers, goals, and measures can say what they belong to, and so agents start work in the right place. The catalog is data: adding a Project needs no code change. A new install starts with an empty catalog, and the owner adds the first Project.

## What it is made of

A stable id, a display name, a summary, an optional folder on disk, and an optional Git repository URL and default branch. The summary is context for people and agents: what the Project is and which paths matter. Headroom stores the folder but does not create it or manage its contents. The catalog has no delete and no archive. It grows by create and changes by edit.

## How work is classified

Managers and standalone Tickets each store a Project. A standalone Ticket made without one has none. A Ticket under a Manager takes its effective Project from that Manager. Moving a Manager moves its children. Goals and measure sources are scoped to a Project too. A source's datasets must match its Project.

## What the folder and repository do

When a Project has a Git repository URL, every machine prepares new Ticket checkouts by cloning that URL. A Ticket can name a starting branch. Otherwise Panels uses the Project default branch, or the remote HEAD if none is set. The starting branch is also the default pull request target unless the Ticket explicitly names another target. A change does not switch an existing checkout. A Project without a repository URL gets a plain Ticket workspace folder. Neither the home nor remote machines inspect local folders to discover a repository.

The optional folder on disk is a stored note. No system reads it. The summary does not enter a prompt by itself. An agent that wants it reads the Project.

## Where it shows up

Project selectors on Ticket and Manager editing. `panels project` and `/api/projects` read and write the same catalog.

## Code

`server/projects/`. Workspace preparation is in `server/ticket_workspaces/filesystem/preparation.ts`, and conversation start is in `server/runtime/conversation_start.ts`.

_Last verified: 2026-11-22._
