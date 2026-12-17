# Who may act

**An actor may do anything the owner can do to something under that actor.**

The owner, Chief, Managers, and Workers all call the same routes. There is no separate interface for agents. Who the caller is, and where the target sits, decides whether the call is admitted.

## Who can call

The server knows four kinds of caller: the **owner**, **Chief**, a **Manager**, and a **Ticket** (its Worker). A call that is none of these is unidentified. An agent's `panels` calls carry its identity, set by the conversation that launched it.

Each agent conversation receives a private launch credential. The CLI sends it automatically. The server checks its hash and resolves the caller from the conversation’s current Ticket, Chief or Manager association. Role names, ids and `X-Plan-*` headers grant no authority. A missing, invalid or revoked agent credential never makes an agent the owner.

Agents use `panels api` when no dedicated command covers a route. This keeps the credential inside the same automatic transport as ordinary commands. Deployment recovery prompts give agents that command rather than an unauthenticated HTTP instruction. Recap requests name `panels recap`, which writes the caller's own recap.

For access from another device, the owner signs in to Tailscale. The installed home trusts its configured Tailscale login. Tailscale Serve adds the login header. This owner path is separate from agent credentials. The owner uses the web app, the desktop app and the iOS app. A request through that login that names itself as the Panels CLI, with no agent credential, is not the owner. It is an external sender, with the rights of an unidentified caller. The CLI header can only withhold owner authority, never grant it.

A browser write must come from the server's own address. The desktop app is the one other origin the server accepts, `panels://app`, named once in `server/core/http/middleware.ts`. The server sends CORS headers to that origin only, for reads, writes, preflights and live streams. The origin adds no identity: the app still reaches a hosted server through Tailscale Serve. The app as built forwards its requests from its native side, which sends no Origin, so it does not rely on this rule.

Client version headers describe software and devices. They grant no authority and do not replace launch credentials or trusted ingress.

An unidentified caller, shown as "External sender", stands above nothing. It can read what any caller can read and send a message to Chief. Other writes are refused. The refusal directs an agent to the authenticated CLI API command instead of hand-built headers. Panels supplies a resumed child with its credential. A terminal without identity and the stall watchdog use unidentified access on the live host.

A server without trusted ingress, such as staging or a local checkout, normally grants owner access to a call with no identity. An attempted agent call with an invalid credential or old identity headers stays unidentified there too.

This catches accidents, not deliberate impersonation by a process running as the same Unix user. Such a process could read another process’s launch credential or fake the Tailscale header at the loopback listener. Separate Unix users remain outside this boundary.

## What sits under whom

```text
Owner and Chief    Everything, including Panels itself
Manager            Its work and its current Tickets
Ticket             Work belonging to the Ticket
```

A Ticket sits under its supervisor. Its Worker can file a proposal and cannot approve it. The [holder](tickets.md#ceiling-holder-and-assignment) receives the review. The owner, Chief and current Manager can decide it even when the owner holds it.

A Worker can submit a [new Ticket at Brief](tickets.md#how-a-stage-advances) to the Chief or its own Manager. Creation gives the Worker no authority over the new Ticket. Other creators need authority over the selected supervisor’s work.

A handoff acts on the Ticket under its current supervisor. Its Manager can hand it away and immediately loses control. The new Manager gains control. A machine move changes where the work runs and leaves that relationship intact.

## What an action affects

- **Agent controls** follow the Ticket, Manager or Chief being controlled. The same applies to their conversations, pending questions, attachments and requests. A queued move checks the current assignment when it runs.
- **Personal acts** keep their author. A Worker files its own proposals and writes its recap. A Manager maintains its goal, recap, page and artifacts. Any identified agent can message another agent directly. A message grants no control over either party. Only the uploader can attach a file, and only to its original destination.
- **[Measure sources](measures.md)** and their outputs follow the saved source owner. A Worker can build a source under its Ticket. After a Manager takes it over the Worker loses access. A Manager also owns the manual measures it creates.
- **Panels itself** includes shared settings, machines, updates, Projects, skills, Worker types, the shared credential store, preview publication, shared measures and the owner’s inbox and devices. Only the owner and Chief control these. [Dangerous mode](conversations.md#dangerous-mode) is stricter: only the owner can turn it on or off. Before changing a [skill](skills.md), the Chief must obtain the owner’s explicit approval for the exact text.

## Reads and requests

General Ticket and Manager lists stay open. Manager workspaces, page readings and move progress follow the same ownership as their underlying records, including when a screen reads a saved resource.

[Work activity](measures.md) requires the owner through trusted ingress, the authenticated Chief, or the dedicated bearer credential `Panels_work_activity_read`. Even a local request needs authentication. Any trusted source that can resolve that name in the shared [credential store](credentials.md) can read the counts. The credential grants no other access.

The owner and Chief can request any agent’s recap. A Manager can request one from its current Workers. Each request names the caller and clears the old recap before delivery.

## Code

- `server/core/authority/logic.ts`: the rule and the targets of operations.
- `server/core/authority/intake.ts`: checks requests and machine commands against the target and relation at intake.
- `server/core/authority/service.ts`: supplies the database facts for the rank rule.
- `server/core/authority/identity.ts`: turns a request into a caller. Executor self-reads enter through a verified in-process context.
- `server/agent_identity/`: conversation credentials, hash storage and private launch delivery.

_Last verified: 2026-12-17._
