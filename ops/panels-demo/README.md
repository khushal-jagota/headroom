# Apple review demo

The iPhone app uses a public HTTPS origin to show a fictional library project, its Manager, sample Tickets, two saved conversations, and a proposal that reviewers can approve. Reviewers share one sample database.

## Rootless install on VPS 1

On VPS 1 the demo runs as a `systemd --user` service of the `vps` account, with no sudo. Lingering is on for `vps`, so the user services start at boot. Run these commands as `vps` from a checkout that contains the approved commit. Set `DEMO_REVISION` to the approved full SHA.

```bash
export DEMO_REVISION='<approved full commit SHA>'
DEMO_BUILD=$(mktemp -d)
git archive "$DEMO_REVISION" | tar -xf - -C "$DEMO_BUILD"
npm --prefix "$DEMO_BUILD/server" ci --omit=dev
npm --prefix "$DEMO_BUILD/web" ci
npm --prefix "$DEMO_BUILD/web" run build
DEMO_HOME="$HOME/panels-demo"
install -d -m 0755 "$DEMO_HOME" "$DEMO_HOME/app" "$DEMO_HOME/app/web"
install -d -m 0700 "$DEMO_HOME/state"
cp -a "$DEMO_BUILD"/{server,assets,static} "$DEMO_HOME/app/"
cp -a "$DEMO_BUILD/web"/{dist,src} "$DEMO_HOME/app/web/"
printf 'PANELS_DEMO_REVISION=%s\n' "$DEMO_REVISION" > "$DEMO_HOME/app/revision.env"
chmod -R a-w "$DEMO_HOME/app"
install -d "$HOME/.config/systemd/user"
install -m 0644 "$DEMO_BUILD"/ops/panels-demo/user/panels-demo.{socket,service} \
  "$DEMO_BUILD"/ops/panels-demo/user/panels-demo-reset.{service,timer} "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now panels-demo.socket panels-demo-reset.timer
bash "$DEMO_BUILD/ops/panels-demo/user/check-rootless.sh"
```

`panels-demo.socket` opens `127.0.0.1:18867` on the host and starts the service at the first request. It hands the open port to the server, so the service itself can run with no network. The service has these limits:

- It sees nothing under `/home` except a read-only `~/panels-demo/app`. The live home, its data, `~/.claude`, `~/.codex`, `~/.ssh` and every repository are absent.
- Its only writable storage is a private 64 MiB tmpfs at `~/panels-demo/state`. A stop discards it.
- It has its own network with only loopback and no route out. It cannot create sockets or call `connect`, so it also cannot reach Unix sockets on the host.
- Its environment holds only `HOME`, `TMPDIR` and `PATH`. The demo database has no credentials, and the demo refuses machine enrollment. So nothing in it can run an agent or reach a model provider.
- Memory is capped at 512 MiB, CPU at half a core, and tasks at 64.

`check-rootless.sh` proves each limit on the running service without sudo. It enters the service's namespaces and reads the caps that the kernel enforces. It starts a probe copy of the service that tries a host Unix socket, outbound TCP and outbound UDP, and it requires all three to fail. Last, it approves the sample proposal, resets the demo, and checks that the proposal returns. To check another instance, pass its unit name and port, for example `check-rootless.sh panels-demo-trial 18871`.

The timer restarts the service at 04:00 UTC. Each restart clears reviewer changes and rotates the server and navigation identities. Run `systemctl --user start panels-demo-reset.service` to reset it on demand.

To install a new revision, run `systemctl --user stop panels-demo.service` and `chmod -R u+w ~/panels-demo/app && rm -rf ~/panels-demo/app`. Then run the commands above again.

## Install on a separate VM

On a VM that you administer, the demo can run under its own system account. Run these commands from a checkout that contains the approved commit. Use a host with Node.js 22.18+ or 24, npm, Git, and systemd. Set `DEMO_REVISION` to the approved full SHA. Build as the operator and install the compiled files as root.

```bash
export DEMO_REVISION='<approved full commit SHA>'
DEMO_BUILD=$(mktemp -d)
git archive "$DEMO_REVISION" | tar -xf - -C "$DEMO_BUILD"
npm --prefix "$DEMO_BUILD/server" ci --omit=dev
npm --prefix "$DEMO_BUILD/web" ci
npm --prefix "$DEMO_BUILD/web" run build
sudo useradd --system --user-group --no-create-home \
  --home-dir /var/lib/panels-demo --shell /usr/sbin/nologin panels-demo
sudo install -d -o root -g root -m 0755 /opt/panels-demo /opt/panels-demo/web /var/lib/panels-demo
sudo cp -a "$DEMO_BUILD"/{server,assets,static} /opt/panels-demo/
sudo cp -a "$DEMO_BUILD/web"/{dist,src} /opt/panels-demo/web/
sudo chown -R root:root /opt/panels-demo
printf 'PANELS_DEMO_REVISION=%s\n' "$DEMO_REVISION" | sudo tee /opt/panels-demo/revision.env >/dev/null
sudo install -m 0644 "$DEMO_BUILD"/ops/panels-demo/panels-demo.service \
  "$DEMO_BUILD"/ops/panels-demo/panels-demo-reset.service \
  "$DEMO_BUILD"/ops/panels-demo/panels-demo-reset.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now panels-demo.service panels-demo-reset.timer
```

The account has no login or supplementary groups. The unit hides home directories, makes the filesystem read-only, and gives the demo a private 64 MiB filesystem. It limits the service to 512 MiB of memory, half a CPU, and 64 tasks. The server binds to `127.0.0.1:18867`. The unit allows loopback traffic, but the service process cannot initiate connections. [systemd execution settings](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)

Use `bash ops/panels-demo/check-sandbox.sh` with Bubblewrap to check the file boundary and storage cap without root.

Run these checks before configuring ingress. The two negative checks must exit successfully. The process mount namespace check uses the installed service's real mount table.

```bash
id panels-demo
sudo -u panels-demo /usr/bin/test ! -x /home/vps
demo_pid=$(systemctl show --property=MainPID --value panels-demo.service)
test "$demo_pid" -gt 1
sudo nsenter --target "$demo_pid" --mount /usr/bin/test ! -e /home/vps/Deployments/Panels
sudo nsenter --target "$demo_pid" --mount /usr/bin/findmnt -no FSTYPE,OPTIONS /var/lib/panels-demo
sudo ss -ltnp '( sport = :18867 )'
systemctl show panels-demo.service -p User -p ProtectHome -p ProtectSystem -p MemoryMax -p CPUQuotaPerSecUSec
curl --fail "http://127.0.0.1:18867/api/health?expected_sha=$DEMO_REVISION"
systemctl list-timers panels-demo-reset.timer
```

The timer restarts the server at 04:00 UTC. Each restart clears reviewer changes and rotates the server and navigation identities. Run `sudo systemctl restart panels-demo.service` to reset it on demand.

## Choose the public route

The owner chose Tailscale Funnel on VPS 1, with the rootless install. A small separate VM with Caddy moves public traffic and the demo process off the machine with the real home. It adds VM cost, DNS, and a host to maintain.

### Separate VM with Caddy

Run the separate VM installation above on a fresh Debian VM. Point the approved DNS hostname at that VM and allow TCP 80 and 443 in its firewall. Keep the demo port on loopback. Caddy will obtain the certificate and proxy WebSockets. [Caddy HTTPS](https://caddyserver.com/docs/automatic-https) · [Caddy WebSocket proxy](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)

```bash
sudo apt-get update
sudo apt-get install -y caddy
export DEMO_HOSTNAME='<approved DNS hostname>'
printf '%s {\n  reverse_proxy 127.0.0.1:18867\n}\n' "$DEMO_HOSTNAME" | sudo tee /etc/caddy/Caddyfile >/dev/null
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl enable --now caddy
sudo systemctl reload caddy
```

### Tailscale Funnel on VPS 1

Funnel needs a tailnet policy change, HTTPS certificates, and an eligible node. It uses a tailnet hostname, serves on selected ports, and applies its own bandwidth limits. Have the tailnet owner enable Funnel for the approved node. Confirm that neither Serve nor Funnel uses port 8443, then publish only the demo on that port. The iPhone address includes `:8443`. [Funnel requirements](https://tailscale.com/docs/features/tailscale-funnel) · [Funnel commands](https://tailscale.com/docs/reference/tailscale-cli/funnel)

The `vps` account runs these commands without sudo.

```bash
tailscale serve status
tailscale funnel status
tailscale funnel --bg --https=8443 http://127.0.0.1:18867
tailscale funnel status
# To withdraw this route
tailscale funnel --https=8443 off
```

### Cloudflare Tunnel on VPS 1

This route needs root on VPS 1. A dedicated hostname uses standard HTTPS without a new inbound port. It needs a Cloudflare-managed domain, a connector, and a tunnel token. It leaves the demo on the same host as the real home. Create a remotely managed tunnel and map its approved public hostname to `http://127.0.0.1:18867`. Install Cloudflare's `cloudflared` 2025.4.0 or later at `/usr/bin/cloudflared`. Keep the token in the connector service. [Cloudflare setup](https://developers.cloudflare.com/tunnel/get-started/) · [Connector token file](https://developers.cloudflare.com/tunnel/reference/run-parameters/#token-file)

```bash
sudo install -d -m 0700 /etc/cloudflared-panels-demo
sudo install -m 0600 /dev/null /etc/cloudflared-panels-demo/token
read -rs -p 'Tunnel token: ' demo_tunnel_token
printf '\n'
printf '%s\n' "$demo_tunnel_token" | sudo tee /etc/cloudflared-panels-demo/token >/dev/null
unset demo_tunnel_token
sudo tee /etc/systemd/system/cloudflared-panels-demo.service >/dev/null <<'UNIT'
[Unit]
Description=Cloudflare connector for the Panels demo
After=network-online.target panels-demo.service
Wants=network-online.target

[Service]
DynamicUser=yes
ProtectHome=yes
ProtectSystem=strict
NoNewPrivileges=yes
LoadCredential=tunnel-token:/etc/cloudflared-panels-demo/token
ExecStart=/usr/bin/cloudflared tunnel --no-autoupdate run --token-file %d/tunnel-token
Restart=on-failure

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now cloudflared-panels-demo.service
# To withdraw this route
sudo systemctl disable --now cloudflared-panels-demo.service
```

From outside the tailnet, check `/api/health?expected_sha=<full commit SHA>` at the approved HTTPS address. Enter that origin in the iPhone app. Open Review, approve the proposal, and open the saved conversation. Reset the demo and check that the proposal returns. If a reviewer types a message in a sample conversation, the app shows "Not sent · This sample home shows sample work only. It does not send messages or run agents."
