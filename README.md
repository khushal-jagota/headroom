# Panels

**An agent harness designed to reduce mental load.**

Run agents on your computer or server. Give them work, review what they produce, and talk to them from your phone.

Panels keeps the priorities, plans, conversations, and approvals together. You choose what matters and where you want to be involved.

## Use the agents you already use

Panels supports Codex, Claude Code, Antigravity, OpenCode, Kilo Code, Qoder CLI, Mistral Vibe, Maki, Letta Code, MastraCode, Hermes Agent, Grok Build, GitHub Copilot CLI, Pi, Oh My Pi, Muse Code, fx, Kimi Code CLI, Cline and Factory Droid. Choose the agent, model, and reasoning level for each task. You can have different tasks running with different agents. The Backends screen shows the remaining allowance and reset times reported by Codex and Claude.

Use your existing Codex or Claude login, including subscription access where your plan supports it. Panels runs the agents themselves and uses their existing authentication. Your provider's usage limits and billing still apply. See [Codex authentication](https://developers.openai.com/codex/auth) and [Claude authentication](https://code.claude.com/docs/en/authentication).

To use [OpenCode](https://opencode.ai/docs/cli/acp/), install the CLI on the machine that runs the agent. Put `opencode` on its PATH or set `PLAN_OPENCODE_EXECUTABLE` to the full path. If your provider requires a login, run `opencode auth login` there. Check the available models with `opencode models`. Refresh Backends in Settings, then select OpenCode in the model picker.

Panels reads the machine’s OpenCode defaults and lists each provider’s models and effort choices. The catalog probe uses a temporary folder. Project settings apply when the conversation starts, so project-only models can be absent from the picker. Panels uses the CLI’s stored credentials. The ACP process does not inherit arbitrary API keys from the server. OpenCode handles permissions and provider billing. Panels does not show OpenCode account limits or support mid-turn steering.

To use [Kilo Code](https://github.com/Kilo-Org/kilocode), install `@kilocode/cli` on the machine that runs the agent. Panels tested version 7.8.40. Put `kilo` on PATH or set `PLAN_KILO_EXECUTABLE` to its full path. Configure a local provider or run `kilo auth login`. Check `kilo models`, refresh Backends in Settings, then select Kilo Code and a model.

Panels runs `kilo acp` with Kilo’s settings and saved credentials. It does not pass server API keys. Discovery uses a temporary workspace, so project-only models can be absent. The provider controls access and charges. Kilo controls reasoning defaults. Panels does not show account limits or support mid-turn steering.

Keep Kilo’s session data on that machine. If Kilo cannot load the saved session, Panels holds the message. Kilo 7.8.40 can call this an “OpenCode service failure” even though Kilo and OpenCode have separate sessions. If Stop lacks confirmation, Panels holds queued work.

To use [Qoder CLI](https://docs.qoder.com/cli/acp), install `@qoder-ai/qodercli` on the machine that runs the agent. Put `qoder` on PATH or set `PLAN_QODER_EXECUTABLE` to its full path. Use a dedicated home directory for the machine account that runs Qoder. Run `qoder login` there to save the CLI login. Check `qoder --list-models`. Refresh Backends in Settings and select Qoder CLI and a model.

Panels runs `qoder --acp` with Qoder’s saved login and settings in `QODER_CONFIG_DIR` or `~/.qoder`. [Qoder supports browser and token login](https://docs.qoder.com/cli/authentication). The `qoder --acp` processes for model discovery and conversations exclude the server’s `QODER_PERSONAL_ACCESS_TOKEN`. The separate `qoder --version` check inherits the server environment, including that token if set.

Qoder controls tool permissions, reasoning defaults and charges. Panels shows permission requests that Qoder sends. Account limits and mid-turn steering are unavailable.

Discovery uses a temporary workspace. Qoder can write session logs, a machine ID, bundled resources and cache files in its home. Keep the session files and workspace on that machine. If Qoder cannot load the saved session, Panels holds the message. If Stop lacks confirmation, Panels holds queued work.

To use [Mistral Vibe](https://github.com/mistralai/mistral-vibe), install `mistral-vibe` on the machine that runs the agent. Panels tested version 3.2.3. Put `vibe-acp` on PATH or set `PLAN_VIBE_EXECUTABLE` to its full path. Run `vibe --setup` or configure a local provider. Refresh Backends in Settings, then select Mistral Vibe and a model.

Panels starts `vibe-acp` with Vibe’s saved login and settings in `VIBE_HOME` or `~/.vibe`. The ACP session does not inherit server API keys. Discovery uses a temporary workspace. Vibe can write to its home during discovery. The model check left `config.toml` unchanged.

When Panels selects a different model, Vibe saves `active_model` in its `config.toml`. Future CLI sessions that share this home use the new default unless they override it. A separate open session kept its previous model in our check. Use a separate Vibe home if you need independent defaults.

Keep the session files and workspace on that machine. If Vibe cannot load the saved session, Panels refuses delivery.

Vibe controls tool permissions and reasoning defaults. Panels shows permission requests and final provider errors. Vibe can retry for several minutes before Panels shows a rate limit. Panels does not show individual retries or account limits. Mid-turn steering is unavailable.

To use [Maki](https://maki.sh/docs/acp/), install the CLI on the agent machine. Panels tested version 0.7.4. Put `maki` on PATH or set `PLAN_MAKI_EXECUTABLE` to its full path. Run `maki auth login` for your provider and check `maki models`. Refresh Backends in Settings and select Maki and a model. If discovery reports “ACP connection closed”, run `maki --background-timeout 0 acp` in a terminal to see the startup error. Without a provider, Maki exits before the protocol starts.

By default, Panels uses the machine account’s Maki settings in `~/.config/maki` and saved login and sessions in `~/.local/state/maki`. This also applies when the installer sets `PLAN_MAKI_CONFIG_ROOT` to the account’s `.config` path. Panels does not pass server API keys to ACP.

With `--isolated-providers` or a different `PLAN_MAKI_CONFIG_ROOT`, Panels uses that root as both `HOME` and `XDG_CONFIG_HOME` for Maki discovery and conversations. Each root has its own `maki/` settings and skills, `.local/state/maki/` credentials, sessions and folder trust, plus its own data, logs and cache. Tools also see that home. Use the same root for future replies. A custom root that previously held only settings needs its own login.

For an isolated install, use the absolute path from the machine’s `PLAN_MAKI_CONFIG_ROOT` as `root` below. Run the commands as the machine account. Refresh Backends after setup.

```sh
root=/absolute/path/to/providers/maki
(
  unset XDG_STATE_HOME XDG_DATA_HOME XDG_CACHE_HOME
  export HOME="$root" XDG_CONFIG_HOME="$root"
  maki auth login
  maki models
)
```

Discovery uses a temporary folder and lists models available at session start. Models from a project or a later provider refresh can be absent. Provider access and charges depend on your account. Maki controls reasoning. Account limits and mid-turn steering are unavailable.

Panels leaves [folder trust](https://maki.sh/docs/folder-trust/) and permissions to Maki. Review project settings before you trust a folder. Maki can write inside the workspace without a prompt. Panels shows permission requests that Maki sends. Panels disables Maki background tasks, so explicit background requests run in the foreground. Stop cancels the prompt. If Maki cannot confirm Stop or reload the saved session, Panels holds queued work.

To use [MastraCode](https://code.mastra.ai/headless), install `mastracode` from npm on the agent machine. Panels tested version 0.52.1 with Node 22.23.1. Use Node 22.19 or later. Put the npm executable on PATH or set `PLAN_MASTRACODE_EXECUTABLE` to its full path. Sign in through MastraCode and save your provider credentials there. Refresh Backends in Settings after installation or an upgrade. Select MastraCode and a model.

Panels loads the SDK from that installation. It uses `MASTRA_APP_DATA_DIR` or `~/.local/share/mastracode`. Set the directory explicitly if your installation uses another path. The catalog lists models with configured credentials. Provider access and charges depend on your account. Panels excludes executor API keys and disables project `.env` loading and automatic thread titles. Text and file links work. Images, mid-turn steering, reasoning controls and account limits are unavailable.

Panels disables automatic approval on the active session and denies approval requests. Tools that MastraCode already allows can still run. Use trusted projects and settings. The CLI flag `--permission-mode deny` alone allowed a file write in our test. The SDK saves the disabled preference in thread metadata. It left the global approval preference unchanged in our checks. MastraCode can create `settings.json` and update model use counts.

Keep the workspace and MastraCode data directory in place, including `panels-sessions` and `panels-unresolved`. Panels refuses delivery if it cannot recover the exact thread. **Stop leaves queued messages on hold across restarts.** The provider can continue after the local session ends. Check provider and tool activity before you start a fresh conversation. Review the old queue and resend only unfinished work.

To use [Letta Code](https://docs.letta.com/platform/cli/headless), install `@letta-ai/letta-code` 0.34.98 or later with a compatible Node version. Put `letta` on PATH or set `PLAN_LETTA_EXECUTABLE`. Start Ollama on the same machine and install a model with tool support. Check that `letta model list --backend local` lists its `ollama/` handle. Refresh Backends in Settings and select Letta Code and a model.

Panels runs the local backend with the machine account’s `LETTA_CONFIG_DIR` or `~/.letta` and respects `OLLAMA_BASE_URL`. Keep that directory and the workspace in place. Each new Panels conversation gets its own agent because Letta shares memory across an agent’s conversations.

Letta uses standard permissions. Panels denies interactive tool requests. Tools that Letta already permits can run without a prompt. Use trusted workspaces. Panels supports text and file links. Images, mid-turn steering, reasoning controls and account limits are unavailable.

**Stop leaves messages on hold.** Letta can acknowledge an interrupt while the model still runs. Panels also holds the queue if the CLI exits without a confirmed result. A restart does not release the hold. Check the provider and local tools before you start a fresh conversation. Review the old queue and send only work that still needs to run. Keep `panels-sessions` and `panels-unresolved` under the Letta configuration directory. If Panels loses the saved session ID, the local record prevents a silent switch to a new agent.

To use Hermes Agent, install the CLI with ACP support on the machine that runs it. Put `hermes` on PATH or set `PLAN_HERMES_EXECUTABLE` to its full path. Run `hermes setup` there and check that `hermes acp` starts. Panels uses `HERMES_HOME` or `~/.hermes`. Refresh Backends in Settings, then select Hermes Agent and a model for a new conversation.

Panels lists the models Hermes reports for its configured provider. The provider controls access and billing. Older Hermes conversations stay readable. To start fresh, explicitly select Hermes Agent when you restart the work.

To use [Grok Build](https://docs.grok.com/build/overview), install the unified CLI on the machine that runs the agent. Check that `grok --version` reports version 2.0.0 or later and `[unified]`. Put `grok` on PATH or set `PLAN_GROK_EXECUTABLE` to the full path of the unified executable. Its `agent` and `cursor-agent` aliases work through the same override. Older Cursor and Grok clients need an upgrade.

Run `grok login` for hosted models and check `grok models`. Refresh Backends in Settings and select Grok Build for a new conversation. Panels uses the local login and settings in `GROK_HOME` or `~/.grok`. The ACP session does not inherit server API keys. The CLI controls reasoning defaults. Panels supports Stop and session reload. Mid-turn steering and account limits are unavailable.

To use [GitHub Copilot CLI](https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server), install `@github/copilot` on the machine that runs the agent. Put `copilot` on PATH or set `PLAN_COPILOT_EXECUTABLE` to its full path. Run `copilot login` there or [configure a local provider](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models) in `providers.json`. Set `COPILOT_OFFLINE=true` for offline use. Check the models with `/model` in Copilot. Refresh Backends in Settings and select GitHub Copilot CLI for a new conversation.

Panels uses `COPILOT_HOME` or `~/.copilot`. The ACP process uses a separate shell home and skips shell profiles, global Git settings and GitHub CLI configuration. Use Copilot’s own login. Copilot controls reasoning defaults and billing. Panels does not show Copilot account limits or support mid-turn steering.

To use [Pi](https://pi.dev/), install `@earendil-works/pi-coding-agent` version 1.1.0 or later on the machine that runs the agent. Put `pi` on PATH or set `PLAN_PI_EXECUTABLE` to its full path. In Pi, use `/login` or [configure a local provider](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md). Check `/model`, refresh Backends in Settings, then select Pi and a model. Oh My Pi is a separate agent.

Panels uses Pi’s settings and credentials in `PI_CODING_AGENT_DIR` or `~/.pi/agent`. The RPC process does not inherit server API keys. Discovery skips project instructions and extensions, so extension-only models can be absent. Pi controls reasoning defaults and provider charges. Panels does not show account limits or support mid-turn steering.

**Use Pi only where you trust the agent with the machine account’s permissions.** [Pi tools can read, write and execute files without a permission prompt](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/security.md). Panels cancels interactive extension dialogs. Keep Pi’s session files on that machine so conversations can resume.

To use [Oh My Pi](https://github.com/can1357/oh-my-pi), install the CLI with ACP support on the machine that runs it. Panels tested version 19.6.0. Put `omp` on PATH or set `PLAN_OMP_EXECUTABLE` to its full path. In `omp`, use `/login` or configure a local provider in `models.yml`. Check `/model`, refresh Backends in Settings, then select Oh My Pi and a model.

Panels uses `~/.omp/agent` for Oh My Pi’s settings, login and sessions. Set `PLAN_OMP_HOME` to use another agent directory. Keep it separate from Pi’s `PI_CODING_AGENT_DIR`. The ACP process does not inherit server API keys. Keep session files in place for resume. Oh My Pi controls reasoning defaults and can send provider probes. Provider charges apply. Panels does not show account limits or support mid-turn steering.

**Use Oh My Pi only in trusted workspaces.** Its tool rules can allow commands without a prompt. Panels shows permission requests that Oh My Pi sends. Without interactive forms, Oh My Pi omits its `ask` tool and refuses plan approval. A refused plan stays in plan mode.

To use [Muse Code](https://dev.meta.ai/docs/muse-code), install the CLI on the machine that runs the agent. Panels tested version 1.4.28. Put `muse` on PATH or set `PLAN_MUSE_EXECUTABLE` to its full path. Run `muse login` as the machine account. Refresh Backends in Settings and select Muse Code and a model for a new conversation.

Muse reads its login, settings and skills under `~/.config/muse`. For a custom XDG configuration directory, set `PLAN_MUSE_CONFIG_ROOT` to its absolute path, the parent of `muse`. Panels does not pass the server’s `META_API_KEY` to Muse sessions. Cached models can appear while signed out. Only a turn checks model access. Keep Muse’s session files on the machine so conversations can resume.

Panels keeps Muse’s sandbox and approval defaults. It does not grant workspace trust. If Muse asks for approval or interactive input, Panels fails the turn without granting permission. Muse controls reasoning defaults and charges. Panels does not show account limits or support mid-turn steering.

To use [Kimi Code CLI](https://github.com/MoonshotAI/kimi-code), install `@moonshot-ai/kimi-code` on the machine that runs the agent. Use Node.js 24.15 or later for version 2.10.0. Put `kimi` on PATH or set `PLAN_KIMI_EXECUTABLE` to its full path. Check that `kimi --version` reports at least [2.9.0](https://github.com/MoonshotAI/kimi-code/pull/5357). Earlier versions can report a failed turn as successful. The [legacy Python CLI](https://moonshotai.github.io/kimi-code/en/guides/migration) also uses the name `kimi`. Panels does not migrate it.

Run `kimi login` or configure a provider in `~/.kimi-code/config.toml`. For a custom directory, set `KIMI_CODE_HOME` to its absolute path. Check `/model` in Kimi, refresh Backends in Settings, then select Kimi Code CLI and a model. Keep the session files in that directory for resume. Discovery creates a temporary workspace and can leave an empty session in Kimi.

Panels uses Kimi’s own login and settings. The ACP process does not inherit server API keys. Kimi controls permissions and reasoning defaults. Provider charges apply. Panels does not show account limits or support mid-turn steering. A provider filter can leave a completed turn with no reply or error.

To use [Cline](https://github.com/cline/cline/blob/main/docs/usage/acp.mdx), install the CLI with `npm install -g cline` on the machine that runs it. Panels tested version 3.0.76 on Linux. Put `cline` on PATH or set `PLAN_CLINE_EXECUTABLE` to its full path. Run `cline auth` with Cline, Cline Pass or ChatGPT. A saved `openai-native` API key alone does not sign you in to Cline ACP. Refresh Backends in Settings, then select Cline and a model.

Cline chooses the provider from its saved logins in `~/.cline` or `CLINE_DIR`. Panels lists the models that Cline offers over ACP. Keep the session files there for resume. When you change models, Panels restarts the Cline client and reloads the same session. Panels leaves the saved provider settings alone. The client does not inherit server API keys. Provider charges apply. Panels does not show Cline account limits or support mid-turn steering or a separate reasoning choice.

To use [Factory Droid](https://docs.factory.com/droid-exec/overview), install the Factory CLI on the machine that runs the agent. Put `droid` on PATH or set `PLAN_DROID_EXECUTABLE` to its full path. Run `droid` as the same account and sign in. Refresh Backends in Settings, then select Factory Droid and a model.

Droid reads its saved login, settings and sessions under `~/.factory`. For a separate profile, set `FACTORY_HOME_OVERRIDE` to the absolute path of the parent of `.factory` for both login and Panels. Keep those sessions for resume. The ACP processes do not inherit the server’s `FACTORY_API_KEY`. Droid 1.33.0 requires authentication before it lists models or opens a session.

Panels shows tool approval requests from Droid. It cannot answer structured questions, steer an active turn or show Factory account limits. Droid controls its own permission defaults and provider charges apply.

To use [fx](https://fx.sh/docs/using-fx/acp), install the fx.sh coding agent on the machine that runs it. Panels tested version 0.0.20 on Linux. Check that `fx --help` lists `acp`. If the JSON viewer also uses the name `fx`, set `PLAN_FX_EXECUTABLE` to the full path of the coding agent. Configure a provider in fx, run `fx login` if it requires a login, and check `fx models`. Refresh Backends in Settings and select fx and a model for a new conversation.

Panels uses the models from the active provider and keeps the saved provider and permission mode. Keep the fx settings and sessions in `FX_HOME` or `~/.fx` for continuation. The ACP process does not inherit server API keys. fx controls reasoning defaults and charges. Panels does not show account limits or support mid-turn steering for fx.

**Paste text from files into the message.** fx skips non-image attachment links. If a provider refuses a model, check the reply for the error. Panels can show the turn as complete.

## Work from your phone

The agents run on the host machine. You use the browser on your phone or computer to give instructions, answer questions, read results, and approve work.

[Join the Panels for iPhone beta on TestFlight](https://testflight.apple.com/join/xggptFBx). The app connects to the same home. See the [iPhone setup instructions](ops/mac-home/installation.md#panels-for-iphone).

Add the browser app to your home screen. Dictate a message or a change to a plan. Get a notification when something needs approval or an agent needs your help. Choose which notifications you want.

Your host needs to stay running and be reachable from your phone. Phone push notifications need HTTPS; on iPhone, they use the home-screen app.

## Decide what deserves your attention

You can ask an agent to work out a plan and stop before implementation. Read it, change it, or send it back. When you're happy, let the agent continue further.

Set this boundary for each task. Straightforward work can move ahead; work with important decisions can wait for you. The Review screen brings the waiting proposals and questions together.

## See what the agent made

Open a plan, document, image, or HTML prototype alongside the conversation. Read it and tell the agent what to change without losing the task you're discussing.

For coding tasks, links to supported local development servers can open through Panels. You can look at the running work from the same interface you use to direct it.

## Get help choosing the work

Organize committed Tickets under Chief or ordinary Managers.

Discuss direction with Chief and Managers. Their Workers carry bounded work through explicit review gates.

The point is to spend less attention remembering what needs doing, and more on deciding what's worth doing.

## Give different work a different process

Coding, research, debugging, product design, and exploring an unclear idea need different kinds of attention. Panels has workflows for each, with their own stages and instructions.

A research task can work through a defined question. An exploration task can pause to think with you. A design task can bring you in for the wireframe and design. You can also define new kinds of worker.

Each task keeps its context, decisions, results, and conversation. Come back later and see where it got to.

## Run it yourself

Panels runs on one host with a SQLite database. The work record stays on that host; agents connect to their configured model providers.

## Run locally

Use the official public [home installer](ops/mac-home/installation.md) on Apple Silicon Mac or Linux x86_64. The download requires no GitHub login.
Use the [join command](ops/linux-executor/installation.md) to add another Mac or Linux machine. Panels requires Tailscale when you connect from another device or add a machine.

For a source checkout, follow the commands below.

Requires **Node.js 22.18+ or 24+** and npm. Run these commands from a source checkout:

```sh
git clone https://github.com/khushal-jagota/panels.git
cd panels

npm ci --prefix server
npm ci --prefix web
npm ci --prefix agent_backends
npm --prefix web run build

mkdir -p data/logs
node server/installation/database_main.ts "$PWD/data/planning.db"
node server/cli/main.ts serve
```

The second-to-last command creates a fresh database once. Open [localhost:8767](http://127.0.0.1:8767). The server binds to loopback. Configuration lives in [`config.yaml`](config.yaml), with `PLAN_*` environment overrides; for example, `PLAN_PORT=8768 node server/cli/main.ts serve` selects another port. SQLite data and runtime files live under the gitignored `data/` directory by default.

Before starting agent work, configure and authenticate the backend you intend to use:

- **Codex:** install the `codex` CLI and make it available on `PATH`.
- **Claude Code:** install the `claude` CLI and make it available on `PATH`. `PLAN_CLAUDE_EXECUTABLE` can select another executable.

Voice input uses Groq transcription; set `PLAN_GROQ_API_KEY` to enable it. This is separate from your agent subscription.

Choose the appropriate Worker, Model, and Reasoning settings before approving a new Ticket's kickoff. Provider authentication and access are separate from this repository's installation. See [Conversations](docs/conversations.md) and [Worker types](docs/worker-types.md) for details.

Panels runs on one host and stores its work record there. Agents still use their configured model providers. Ticket gates govern workflow progression; they are not an operating-system sandbox.

## Documentation

The map, with one line for each page, is [docs/README.md](docs/README.md).

- [The product](docs/product.md) — what Panels is for, and how a piece of work moves.
- [Ticket lifecycle](docs/tickets.md) — stages, ceilings, and the single approval door.
- [Conversations](docs/conversations.md) — the only path into an agent.
- [Environments](docs/environments.md) — what the server above actually is. The commands in this file are the install.
- [Deployment](docs/deployment.md) — publication, replacement, and recovery limits.

## Development

The backend is TypeScript on Node with Fastify and SQLite, in [`server/`](server/README.md); the browser app is Svelte/Vite in `web/`. Start with [`AGENTS.md`](AGENTS.md) for code ownership, the checks, and the working rules.
