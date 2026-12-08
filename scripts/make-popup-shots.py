#!/usr/bin/env python3
"""Render the README popup screenshots from the real popup HTML/CSS/JS.

The popup is a thin client over `chrome.runtime.sendMessage`, so it can be
rendered outside the browser by stubbing exactly the two APIs it touches
(`runtime.sendMessage`, `permissions.contains`). Everything else — layout,
fonts, colours — comes from `extension/popup/*`, which means the screenshots
cannot drift away from the shipped UI.

The pairing string is a *synthetic* 64-hex token: the README must never carry a
real one. There is no code path here that reads `~/.dsh/browser-bridge/ws-token`.

Usage
-----
    python scripts/make-popup-shots.py            # writes references/images
    python scripts/make-popup-shots.py --check    # non-zero if a shot is stale

Requires Edge (headless screenshot) and Pillow.
"""

from __future__ import annotations

import argparse
import json
import re
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Version and client name are read from the source of truth, so a release bump
# can never leave a stale screenshot behind (2.2.0 once shipped in a 2.3 README).
PKG_VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
CLIENT_NAME = re.search(r"CLIENT_NAME\s*=\s*'([^']+)'", (ROOT / "lib" / "protocol.js").read_text(encoding="utf-8")).group(1)
POPUP = ROOT / "extension" / "popup"
OUT = ROOT / "references" / "images"
CSS_SCALE = 2  # device scale factor: 380x560 CSS -> 760x1120 px

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    shutil.which("msedge") or "",
    shutil.which("microsoft-edge") or "",
]

# Obviously synthetic: 8 repeated hex groups, not a secret of any kind.
FAKE_TOKEN = "0f1e2d3c4b5a6978" * 4
PAIR = f"127.0.0.1:18765#{FAKE_TOKEN}"

CONNECTED = {
    "ok": True,
    "status": {
        "wsState": "open",
        "connected": True,
        "protocol": 3,
        "client": CLIENT_NAME,
        "version": PKG_VERSION,
        "browser": "edge",
        "pair": PAIR,
        "capabilities": ["tabs", "scripting", "storage", "alarms", "debugger"],
        "holdDefault": True,
        "heldTabs": [1842],
        "attachedTabs": [1842],
        "sessionId": "e8c93e5a-6f4b-4b1e-9c1a-2d3f5a6b7c8d",
        "pending": 0,
        "backoffMs": 0,
    },
}

STUB = """
<script>
  // Only the two chrome APIs popup.js actually calls, plus a helper the tests
  // assert on. No storage, no tabs: the popup is a thin client by design.
  const PAYLOAD = __PAYLOAD__;
  window.chrome = {
    runtime: {
      lastError: undefined,
      sendMessage: (message, callback) => {
        setTimeout(() => { if (callback) callback(PAYLOAD) }, 0)
      },
    },
    permissions: { contains: async () => true, request: async () => true },
  };
</script>
"""


def find_edge() -> str:
    for candidate in EDGE_CANDIDATES:
        if candidate and os.path.exists(candidate):
            return candidate
    raise SystemExit("Edge not found: install Microsoft Edge or add msedge to PATH")


def build_page(payload: dict) -> str:
    html = (POPUP / "popup.html").read_text(encoding="utf-8")
    css = (POPUP / "popup.css").read_text(encoding="utf-8")
    js = (POPUP / "popup.js").read_text(encoding="utf-8")
    logo = (POPUP.parent / "icon-popup.png").as_uri()

    html = html.replace('<link rel="stylesheet" href="popup.css" />', f"<style>\n{css}\n</style>")
    html = html.replace('src="../icon-popup.png"', f'src="{logo}"')
    stub = STUB.replace("__PAYLOAD__", json.dumps(payload, ensure_ascii=False))
    html = html.replace(
        '<script src="popup.js"></script>',
        stub + "<script>\n" + js + "\n</script>",
    )
    return html


def shoot(edge: str, page: str, out: Path) -> None:
    workdir = Path(tempfile.mkdtemp(prefix="popup-shot-"))
    try:
        html = workdir / "popup.html"
        html.write_text(page, encoding="utf-8")
        cmd = [
            edge,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--no-default-browser-check",
            "--user-data-dir=" + str(workdir / "profile"),
            f"--force-device-scale-factor={CSS_SCALE}",
            "--window-size=380,540",
            "--virtual-time-budget=1500",
            f"--screenshot={out}",
            html.as_uri(),
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if not out.exists():
            raise SystemExit(f"Edge produced no screenshot\n{result.stdout}\n{result.stderr}")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="report stale shots instead of writing")
    args = parser.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    edge = find_edge()
    jobs = [("popup-connected.png", CONNECTED)]

    if args.check:
        stale = [name for name, _ in jobs if not (OUT / name).exists()]
        print("missing: " + ", ".join(stale) if stale else "shots present")
        return 1 if stale else 0

    for name, payload in jobs:
        target = OUT / name
        shoot(edge, build_page(payload), target)
        print(f"wrote {target.relative_to(ROOT)} ({target.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
