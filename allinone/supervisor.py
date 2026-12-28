#!/usr/bin/env python3
"""All-in-one VNY supervisor: runs Remnant backend + VNY HUB bot + VNY TOOLS bot + proxy."""
import json
import os
import shutil
import signal
import subprocess
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = shutil.which("node") or "node"
PY = sys.executable or shutil.which("python3") or "python3"


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


ENV_DIR = os.environ.get("ALLINONE_ENV_DIR") or ""

def build_envs():
    base = os.environ.copy()

    # ---- VNY TOOLS (Node) ----
    tools = base.copy()
    if ENV_DIR:
        tools.update(load_json(os.path.join(ENV_DIR, "vny_tools.json")))
    tools["PORT"] = "10003"

    # ---- VNY HUB (Python) ----
    hub = base.copy()
    if ENV_DIR:
        hub.update(load_json(os.path.join(ENV_DIR, "vny_hub.json")))
    else:
        for k, v in base.items():
            if k.startswith("HUB_"):
                hub[k[len("HUB_"):]] = v
    hub.pop("PORT", None)  # do not start the hub HTTP server; proxy owns Render PORT
    hub["PYTHONUNBUFFERED"] = "1"

    # ---- Remnant backend (Node) ----
    rem = base.copy()
    if ENV_DIR:
        rem.update(load_json(os.path.join(ENV_DIR, "vny_server.json")))
    else:
        for k, v in base.items():
            if k.startswith("REMNANT_"):
                rem[k[len("REMNANT_"):]] = v
    rem["PORT"] = "10001"
    rem["SERVER_URL"] = (base.get("REMNANT_SERVER_URL") or rem.get("SERVER_URL") or "https://vny-discord-bot.onrender.com").rstrip("/")
    if ENV_DIR:
        rem["SERVER_URL"] = "http://127.0.0.1:10000"

    # ---- proxy ----
    proxy = base.copy()
    proxy.setdefault("PORT", "10000")

    return tools, hub, rem, proxy


TOOLS_ENV, HUB_ENV, REM_ENV, PROXY_ENV = build_envs()

SPECS = [
    {"name": "remnant", "cwd": os.path.join(ROOT, "remnant"), "cmd": [NODE, "server.js"], "env": REM_ENV},
    {"name": "hub-bot", "cwd": os.path.join(ROOT, "hub"), "cmd": [PY, "setup_server.py"], "env": HUB_ENV},
    {"name": "tools-bot", "cwd": ROOT, "cmd": [NODE, "bot.js"], "env": TOOLS_ENV},
    {"name": "proxy", "cwd": os.path.join(ROOT, "allinone"), "cmd": [NODE, "proxy.js"], "env": PROXY_ENV},
]

procs = {}


def log(msg):
    print(f"[supervisor] {msg}", flush=True)


def start(spec):
    log(f"starting {spec['name']}")
    try:
        p = subprocess.Popen(spec["cmd"], cwd=spec["cwd"], env=spec["env"])
        procs[spec["name"]] = {"spec": spec, "popen": p, "started": time.time(), "delay": 3}
    except Exception as e:
        log(f"failed {spec['name']}: {e}")
        procs[spec["name"]] = {"spec": spec, "popen": None, "started": 0, "delay": 5}


def stop_all(*_):
    for info in procs.values():
        p = info.get("popen")
        if p and p.poll() is None:
            try:
                p.terminate()
            except Exception:
                pass
    time.sleep(1)
    for info in procs.values():
        p = info.get("popen")
        if p and p.poll() is None:
            try:
                p.kill()
            except Exception:
                pass


def main():
    signal.signal(signal.SIGTERM, lambda *a: (stop_all(), sys.exit(0)))
    signal.signal(signal.SIGINT, lambda *a: (stop_all(), sys.exit(0)))
    for spec in SPECS:
        start(spec)
    while True:
        now = time.time()
        for name, info in list(procs.items()):
            p = info.get("popen")
            if p is None:
                if now >= info.get("next_try", 0):
                    start(info["spec"])
                continue
            rc = p.poll()
            if rc is not None:
                uptime = now - info["started"]
                log(f"{name} exited rc={rc} after {uptime:.1f}s")
                info["popen"] = None
                info["delay"] = 3 if uptime > 30 else min(60, info["delay"] * 2)
                info["next_try"] = now + info["delay"]
        time.sleep(1)


if __name__ == "__main__":
    main()
