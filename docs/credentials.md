# Credentials

A credential is a named API key that Headroom keeps for scripts that call outside services, such as a measure source that reads production usage from PostHog. Credentials exist so an agent can use a key by name without the secret ever passing through a prompt, a chat message, or a file the agent writes.

## What it is made of

- **The store.** Encrypted values in the database, sealed with a separate local key file. A key can be a bearer token, a named header, basic authentication, or named fields. Named fields are several values under one name, such as an App Store Connect key ID, issuer ID and .p8 private key.
- **The name.** Each credential has a descriptive, reusable name such as `Panels_posthog_production`. The name says what the key is for. It is not owned by a Project, and a matching name can serve any source.
- **The resolver.** The host-only lookup that turns a name into a secret at the moment a script asks for it. There is no environment-variable fallback.
- **Requests.** An agent's ask, inside its own conversation, for a key it needs. The ask appears as a card in Chat, at its place in the conversation, and nowhere else.
- **The command.** `panels credential` lists names and metadata, files a request, and lets the owner rename a key. Only `panels credential read`, for a running command, prints a value.

```
 agent ── panels credential request ──► card in its own conversation
                                              │
                         owner enters the key, or rejects
                                              │
                    store ◄── save ───────────┤
                      │                       ▼
                      │          result prompt, ordinary send path ──► agent
                      ▼
 measure source script asks for the name ──► resolver ──► secret, on the host only
```

## How a request works

An agent requests a key by name, provider, and purpose, with optional help for finding it. A request for named fields also lists the field names, and marks the fields that the owner enters from a file. The card shows one private input for each field. The server binds the request to the agent's exact current conversation, taken from its identity, so a request cannot be aimed anywhere else and a retired conversation cannot redirect one into its replacement. If a saved key already has that name and kind, the request is satisfied at once and nothing is asked.

Otherwise the owner answers on the card. Saving a new key, replacing an existing one, and rejecting are owner-only. The secret goes through a private owner path, never through a question answer or the conversation. The save, the request's outcome, and the intent to tell the agent commit together.

A save keeps the key that was meant, not the paste around it. Spaces at either end of a typed value go, and a bearer token also loses a pasted `Bearer ` prefix, because the script sends that word itself. A value read from a file is kept exactly. Every save goes through the same store writer, so the card, the settings screen and the command all follow this rule. The card shows the length that will be saved and what the save removes, never the key.

The agent then learns the outcome through an ordinary prompt that names the request and the credential's name. The card shows that delivery's fate separately from the save. A delivery that may have reached the agent is not resent automatically. The owner can retry only a delivery that provably did not happen, and a retry never repeats the save.

## Keys for command runs

A command stage declares the names of the keys that its command uses (see [Worker steps](worker-steps.md#command-stages)). The command reads one with `panels credential read NAME`, which prints the value with no newline, so `KEY="$(panels credential read NAME)"` gives it to the command without a file. A bearer key prints its token and a header key its value. A fields or basic key needs `--field` to name one value.

The call goes to the command's machine code, which sends it to the home as "the command run of this Ticket and attempt". The home serves the value only when all of these hold:

- it sent that run to the asking machine;
- that machine is the home's own, because a saved key never leaves the home;
- the run has not ended, and its attempt is still the Ticket's open attempt;
- the stage declares the name.

Otherwise the command gets the reason, for example "This command stage does not declare the credential". An agent that runs the command gets a refusal: agents use names only. Machine code writes `[redacted:NAME]` in place of each value that the command read, in its output and log, so a printed key never reaches the proposal body or the run record. It matches the exact value only: a key that the command encodes first, for example in base64, is not found. The machine check is where sending declared keys to another machine for one run would go, if the owner chooses it.

## Decisions that shape it

- A secret never appears in a prompt, a chat row, browser storage, or any public read. Agents see names and metadata only.
- A request lives in the requester's own conversation, because that is the only place an agent can be told the result. See [Conversations](conversations.md).
- A request does not stop the agent, as a question or a permission ask does. So it never takes over the composer: the owner can still write to the agent while a key waits. The conversation still counts as needing the owner's answer until the request is settled.
- The iPhone answers a request as the web does. It draws the same card in Chat, with the same fields, Save and Decline, through the same owner-only path and save rule. A typed value stays in the card's memory only. It never goes through the phone's offline outbox, its saved conversation or its drafts. It survives a visit to another app, so a key can be copied from a browser, and leaving the conversation forgets it. Retry of a refused delivery stays on the web.
- Replacement and rename name the revision they started from, so a stale edit fails instead of overwriting newer work.
- The database and its key file belong together. A missing or wrong key is a real failure. Headroom does not reset encrypted records to recover.
- Names hide the secret from scripts' source, not from the running script. Resolution is key indirection, not a sandbox. See [Project measures](measures.md).
- Panels knows no provider's token rules. Some APIs need a short-lived token that is signed or exchanged from stored values: App Store Connect, Google service accounts, AWS request signing. The script reads the named fields and makes that token itself. A new provider needs a script, not a Panels change.

## Code

- `server/credentials/`: the store, cipher, resolver, public metadata routes, and the CLI.
- `server/command_runs/home.ts`: the home's checks for a command run's key read. `server/command_runs/redaction.ts`: the redaction of read values.
- `server/credentials/requests/`: requests, owner answers, and result delivery.
- `web/src/components/conversation/ConversationCredentialRequestCard.svelte`: the web card.
- `ios/Panels/Features/Conversation/Views/ConversationCredentialCard.swift` and `Logic/CredentialRequestEntry.swift`: the iPhone card.

_Last verified: 2026-12-07._
