#!/usr/bin/env python3
# What each plain terminal runs in the foreground, as {address: label}: only terminals whose
# foreground process is not their own shell, so an idle prompt is left out.
import json
import os
import shutil
import subprocess
import sys

# A script run through these shows by its own name: `zsh ~/bin/keepalive` is "keepalive".
INTERPRETERS = {"sh", "bash", "zsh", "fish", "dash", "python", "python3", "ruby", "node", "perl", "bun", "deno"}


def hc():
    return shutil.which("hc") or os.path.expanduser("~/.local/bin/hc")


def label(argv):
    args = list(argv or [])
    if len(args) > 1 and os.path.basename(args[0]) in INTERPRETERS and not args[1].startswith("-"):
        args = args[1:]
    if not args:
        return None
    return " ".join([os.path.basename(args[0]), *args[1:]])


def main(addresses):
    out = {}
    for address in addresses:
        try:
            r = subprocess.run([hc(), "get", address], capture_output=True, text=True, timeout=5)
            t = json.loads(r.stdout) if r.returncode == 0 else None
        except (OSError, ValueError, subprocess.TimeoutExpired):
            t = None
        fg = (t or {}).get("foreground") or {}
        if t and t.get("state") == "live" and fg.get("pid") and fg.get("pid") != t.get("pid"):
            name = label(fg.get("argv")) or fg.get("name")
            if name:
                out[address] = name
    print(json.dumps(out))


if __name__ == "__main__":
    main(sys.argv[1:])
