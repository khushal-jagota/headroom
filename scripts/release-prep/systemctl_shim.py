#!/usr/bin/python3 -I
"""Copy-only systemctl. It reads <R>/shim/config.json (R is the folder that holds this shim's copy).
It accepts only the copy's own units and refuses every other unit or verb with exit 1."""
import fcntl, json, os, subprocess, sys, time
SHIM_DIR = os.path.dirname(os.path.realpath(__file__))
R = os.path.dirname(SHIM_DIR)
cfg = json.load(open(f"{SHIM_DIR}/config.json"))
H = cfg["harness"]
LOG = f"{R}/shim.log"
args = sys.argv[1:]
REAL_ENV = {"PATH": "/usr/bin:/bin", "XDG_RUNTIME_DIR": "/run/user/1000",
            "DBUS_SESSION_BUS_ADDRESS": "unix:path=/run/user/1000/bus", "HOME": "/home/vps", "LANG": "C.UTF-8", "MACH_REV": cfg.get("mach_rev", ""), "LIVE_SHA": cfg["live_sha"]}
if cfg.get("executor_socket"):
    REAL_ENV["REHEARSAL_EXECUTOR_SOCKET"] = cfg["executor_socket"]
if cfg.get("executor_bind_path"):
    REAL_ENV["REHEARSAL_EXECUTOR_BIND_PATH"] = cfg["executor_bind_path"]

def log(msg):
    with open(LOG, "a") as f:
        f.write(f"{time.time():.3f} {msg}\n")

def refuse(why):
    log(f"REFUSED {why}: {args}")
    print(f"rehearsal systemctl shim refused: {why}", file=sys.stderr)
    sys.exit(1)

log(f"call {args}")
joined = " ".join(args)
for forbidden in ("panels-live", "1f4af6ffe38576a4f36ef891", "panels-executor-typescript", "panels-deployment", "panels-db-backup", "panels-maintenance"):
    if forbidden in joined:
        refuse(f"names a live unit ({forbidden})")
if not args or args[0] != "--user":
    refuse("not --user")
verb, rest = (args[1], args[2:]) if len(args) > 1 else ("", [])
UNIT, UPD = cfg["unit"], cfg.get("update_unit")
units = cfg.setdefault("enabled", {})

def save():
    json.dump(cfg, open(f"{SHIM_DIR}/config.json", "w"), indent=1)

def write_marker(attempt):
    data = f"{R}/data"
    path = f"{data}/update-barrier.json"
    if os.path.exists(path):
        return
    lock = os.open(f"{path}.lock", os.O_RDWR | os.O_CREAT, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX)
    tmp = f"{data}/.update-barrier.json.rehearsal"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(fd, (attempt + "\n").encode()); os.fsync(fd); os.close(fd)
    os.rename(tmp, path)
    d = os.open(data, os.O_RDONLY); os.fsync(d); os.close(d)
    fcntl.flock(lock, fcntl.LOCK_UN); os.close(lock)
    log(f"marker written for {attempt}")
    time.sleep(2)

def machine(action):
    p = subprocess.run([f"{H}/copy_machine.sh", action, R], capture_output=True, text=True, env=REAL_ENV)
    log(f"machine {action}: {p.returncode} {p.stdout.strip()} {p.stderr.strip()[-300:]}")

def machine_running():
    try:
        pid = int(open(f"{R}/machine.pid").read())
        return b"executor-id" in open(f"/proc/{pid}/cmdline", "rb").read()
    except OSError:
        return False

if verb == "stop" and rest == [UNIT]:
    if cfg.get("first_stop_marker"):
        write_marker(cfg["first_stop_marker"]); cfg["first_stop_marker"] = None; save()
    n = cfg["stops"] = cfg.get("stops", 0) + 1; save()
    out = f"{R}/evidence-stop-{n}.json"
    p = subprocess.run(["python3", "-I", f"{H}/stop_copy.py", R, str(cfg["port"]), out, UNIT], capture_output=True, text=True, env=REAL_ENV)
    ok = p.returncode == 0 and json.load(open(out)).get("stopped_first_time")
    log(f"stop {UNIT}: stopped_first_time={ok}")
    if cfg.get("machine_policy") == "withhold" and machine_running():
        machine("stop")
    sys.exit(0 if ok else 1)
if verb == "start" and rest == [UNIT]:
    p = subprocess.run([f"{H}/copy_unit_start.sh", R, str(cfg["port"]), UNIT, *cfg.get("extra_env", [])], capture_output=True, text=True, env=REAL_ENV)
    log(f"start {UNIT}: {p.returncode} {p.stdout.strip()} {p.stderr.strip()[-300:]}")
    selected = os.readlink(f"{R}/app")
    withhold = cfg.get("machine_policy") == "withhold" and selected != f".release-{cfg['live_sha']}"
    if not withhold and not machine_running():
        machine("start")
    sys.exit(p.returncode)
if UPD and verb == "enable" and len(rest) == 1 and rest[0] == f"{R}/data/{UPD}":
    units[UPD] = rest[0]; save(); sys.exit(0)
if verb == "daemon-reload" and not rest:
    sys.exit(0)
if UPD and verb == "show" and rest == [UPD, "--property=FragmentPath", "--value"] and UPD in units:
    print(units[UPD]); sys.exit(0)
if UPD and verb == "restart" and rest == ["--no-block", UPD] and UPD in units:
    text = open(units[UPD]).read().splitlines()
    cond = [l.split("=", 1)[1].replace("%%", "%") for l in text if l.startswith("ConditionPathExists=")]
    if cond and not os.path.exists(cond[0]):
        log("installer unit condition not met"); sys.exit(0)
    env = dict(json.loads(l.split("=", 1)[1]).replace("%%", "%").split("=", 1) for l in text if l.startswith("Environment="))
    exec_line = next(l for l in text if l.startswith("ExecStart=")).split("=", 1)[1]
    argv = [a.replace("%%", "%").replace("$$", "$") for a in json.JSONDecoder().raw_decode_all(exec_line)] if hasattr(json.JSONDecoder, "raw_decode_all") else None
    if argv is None:
        dec, i, argv = json.JSONDecoder(), 0, []
        while i < len(exec_line):
            if exec_line[i] == " ": i += 1; continue
            v, i = dec.raw_decode(exec_line, i); argv.append(v.replace("%%", "%").replace("$$", "$"))
    env_args = [f"{k}={v}" for k, v in env.items()]
    run_unit = f"panels-rehearsal-{os.path.basename(R)}-installer.service"
    subprocess.run(["/usr/bin/systemctl", "--user", "reset-failed", run_unit], env=REAL_ENV, capture_output=True)
    p = subprocess.run(["/usr/bin/systemd-run", "--user", "--quiet", f"--unit={run_unit}", "--description=Panels rehearsal installer",
                        "-p", "ProtectHome=read-only", "-p", f"ReadWritePaths={R}", "-p", "SuccessExitStatus=2",
                        "/usr/bin/env", "-i", *[a.replace("$", "$$") for a in env_args], *[a.replace("$", "$$") for a in argv]], env=REAL_ENV, capture_output=True, text=True)
    log(f"installer unit {run_unit} for {UPD}: {p.returncode} argv={argv[:6]} env_keys={sorted(env)} {p.stderr.strip()[-300:]}")
    sys.exit(p.returncode)
refuse("not a copy unit or verb")
