# Share a running application through a preview

Only the Chief publishes previews. `panels preview` refuses Workers and Managers on every
machine, and the server admits only the Chief. Every command names the Ticket with
`--ticket <ticket-id>`. The design, the trust boundary, and the limits are in
[docs/previews.md](../../docs/previews.md).
Only put code you trust behind a preview: it runs in Headroom's own browser origin.

The server reserves the address. The Ticket's machine code checks the application
locally and relays it through the server. The Ticket can run on a different machine
from the Chief.

## Steps

1. The Worker asks the Chief for a preview of its Ticket.
2. The Chief runs `panels preview prepare --ticket <ticket-id>`. It reserves the address
   and returns `base_path`, `generation`, and `public_origin`. The Chief sends `base_path`
   to the Worker.
3. The Worker starts the application from its Ticket worktree, on `127.0.0.1`, on a free
   unprivileged port, serving that exact `base_path` including the trailing slash. It
   sends the port to the Chief.
4. The Chief runs `panels preview register --ticket <ticket-id> --port <port>`. The Ticket's
   machine checks that the listener belongs to the Ticket's worktree. The command returns
   the `url` to share. Share that URL, not the bare prefix.
5. When finished, the Chief runs `panels preview stop --ticket <ticket-id>`, and the Worker
   stops the application process. A preview also ends when the Ticket is done.

`panels preview show --ticket <ticket-id>` prints the current generation and link. For an ended preview it also prints the reason.

If the Ticket's machine is away, or its machine code is too old for previews, `prepare` and
`register` say so. Nothing waits for the machine.

## Making the app work under the prefix

The proxy does not rewrite HTML, CSS, or JavaScript and does not strip the base path.
Assets, API calls, redirects, cookies, and hot reload all use the generation prefix.

- For Vite, set `base` to the returned path, bind `127.0.0.1` with a strict port, and
  point hot reload at the public hostname over `wss` on port 443, with the socket path
  under `base`.
- Relative redirects stay inside the generation. Cookies set an explicit Path inside it
  and no Domain.
- Root-only apps, root auth callbacks, `__Host-` cookies, public hot-reload ports, and
  applications outside the Ticket worktree are unsupported. Adapt the app before sharing the link.

## Restarts

A restarted app can keep its generation if it listens on the same port in the same Ticket worktree and passes the ownership checks within 30 seconds. If the preview ends, prepare and register a new one.
A server restart, machine restart, or lost relay ends the generation. Prepare and register again after it.
