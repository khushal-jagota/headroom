# Browser gates

Use Playwright for a material risk that needs Chromium or Electron. Start a live
server only when the failure crosses both the browser and the server. Connected
fixtures use a fresh database and stop their server at the end. Test logic,
wording, and state in `web/tests` or at the server contract that owns them.

Each case in the Chromium or Electron config needs an entry in
[the test inventory](../../scripts/test-inventory.json). Name the failure and the
boundary that needs the browser. List parameterized cases by their discovered
titles. The required pull request typecheck verifies entries and compares the
ceilings with its base. Raising a ceiling needs separate Chief approval.
For an approved raise, a repository maintainer sets the Actions variable
`PANELS_TEST_CEILING_APPROVED_HEAD` to the exact approved PR head SHA. Rerun
typecheck and clear the variable after the merge. A new commit needs a new approval.

After the server and Playwright dependencies are installed, check discovery
from the repository root with `node scripts/check-test-inventory.mjs --base <base-sha>`.
Discovery does not launch a server or browser. Use one-off visual walks for
appearance reviews and retain their evidence.

## Fixtures

Import `test`, `expect` and the helpers from `support/fixtures.ts`.

- `server` starts `server/main.ts`, the production entry.
- `railServer` and `signalServer` start `server/test_host.ts`. It adds scripted
  backends and the `/api/test` routes.
- `newContext` makes a browser context. When a test fails, the context keeps a trace,
  screenshots and page HTML.
- `api` calls the HTTP API as the owner. `cli` runs the TypeScript CLI against the
  test's server.
- `agentHeaders` and `proposeAsWorker` act as a Ticket's Worker, a Manager or the Chief.
  No route issues a launch token, so they use the server's token issuer on the test
  database.

## Running

The `browser` job in `.github/workflows/typescript-backend.yml` runs these tests on its
schedule and on manual runs. Run them on hosted CI, not on the VPS. To run them on a
development machine:

```sh
npm ci --prefix server
npm ci --prefix web
npm ci --prefix tests/e2e
(cd web && node node_modules/vite/bin/vite.js build)
cd tests/e2e
node_modules/.bin/playwright install chromium
node_modules/.bin/playwright test
```

Run `node_modules/.bin/tsc --noEmit -p .` in `tests/e2e` to typecheck the tests.
