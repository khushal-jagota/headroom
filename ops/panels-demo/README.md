# Apple review demo

Apple reviewers connect the iPhone app to a public HTTPS origin. It serves a fictional library project, its Manager, sample Tickets, a recorded conversation, and a proposal that reviewers can approve.

Run the service on VPS 1 from a root-owned copy of the approved revision at `/opt/panels-demo`. The build needs the server dependencies and the compiled browser app. Put `PANELS_DEMO_REVISION=<full commit SHA>` in `/opt/panels-demo/revision.env`. Install the three units under `/etc/systemd/system`, reload systemd, then enable and start `panels-demo.service` and `panels-demo-reset.timer`.

Have the Chief approve the public address. Route that address to `127.0.0.1:18867` with HTTPS and WebSocket support for `/api/live`. The demo service uses a dedicated dynamic account, listens on loopback, and creates a new database under `/run/panels-demo` each time it starts. Run the demo entry point directly. The ordinary home installer enrolls a machine.

The timer restarts the service at 04:00 UTC. Restart the service to reset it on demand. A reset clears reviewer changes and rotates the server and navigation identities. The iPhone app loads the new sample records when it reconnects.

Check `/api/health?expected_sha=<full commit SHA>` after startup. Check the same endpoint through the public origin from outside the tailnet. Open Review in the iPhone app, approve the sample proposal, and open the conversation. Reset the demo and check that the proposal returns.
