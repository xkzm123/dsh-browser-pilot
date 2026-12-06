#!/usr/bin/env python3
"""
Rasterize the extension icons from the shipped SVGs.

Chrome and Edge only accept raster images for `icons` / `action.default_icon`,
so `extension/icon.svg` (the mark) and `extension/icon-small.svg` (the 16 px
variant, arrows dropped and strokes thickened) are rendered once at 1024 px
through headless Edge and downsampled with LANCZOS.

Why a browser and not a Python SVG library: no CairoSVG/resvg is installed, and
the browser is the same engine that will draw the PNG, so what the preview shows
is what Edge shows.

Run: python scripts/make-icons.py
Writes: extension/icon{16,32,48,128}.png and references/images/icon-preview.png
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
PREVIEW = ROOT / "references" / "images" / "icon-preview.png"
MASTER = 1024

BROWSERS = [
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
]

PAGE = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent}
img{display:block;width:%dpx;height:%dpx}
</style></head><body><img src="%s" alt=""></body></html>
"""


def browser() -> Path:
    for candidate in BROWSERS:
        if candidate.is_file():
            return candidate
    raise SystemExit("no Edge/Chrome found: install one of " + ", ".join(str(p) for p in BROWSERS))


def render(svg: Path, work: Path, name: str) -> Image.Image:
    """Draw one SVG at MASTER px on a transparent page and return it as RGBA."""
    shutil.copy(svg, work / f"{name}.svg")
    (work / f"{name}.html").write_text(PAGE % (MASTER, MASTER, f"{name}.svg"), encoding="utf-8")
    out = work / f"{name}.png"
    profile = work / f"profile-{name}"
    subprocess.run(
        [
            str(browser()),
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            # Transparent page, otherwise the screenshot is white and the rounded
            # plate would ship with square corners.
            "--default-background-color=00000000",
            f"--user-data-dir={profile}",
            f"--window-size={MASTER},{MASTER}",
            f"--screenshot={out}",
            (work / f"{name}.html").as_uri(),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return Image.open(out).convert("RGBA")


def downscale(master: Image.Image, size: int) -> Image.Image:
    # Premultiplied ("RGBa") resize: straight RGBA mixes the transparent pixels'
    # black RGB into the edges and leaves a dark rim around the plate.
    return master.convert("RGBa").resize((size, size), Image.LANCZOS).convert("RGBA")


def main() -> None:
    mark = EXT / "icon.svg"
    small = EXT / "icon-small.svg"
    for path in (mark, small):
        if not path.is_file():
            raise SystemExit(f"missing {path}")

    with tempfile.TemporaryDirectory(prefix="dsh-icon-") as tmp:
        work = Path(tmp)
        full = render(mark, work, "mark")
        micro = render(small, work, "small")

    for size in (128, 48, 32):
        downscale(full, size).save(EXT / f"icon{size}.png", optimize=True)
        print(f"wrote extension/icon{size}.png")
    downscale(micro, 16).save(EXT / "icon16.png", optimize=True)
    print("wrote extension/icon16.png")
    # The popup header shows the mark at 24 CSS px, where the full composition is
    # a smudge; it uses the whale tile at 48 px so it stays crisp on every display.
    downscale(micro, 48).save(EXT / "icon-popup.png", optimize=True)
    print("wrote extension/icon-popup.png")

    # Preview sheet: every size blown up to 128 px for inspection, plus a second
    # row at true size, so neither fidelity nor real-world weight is hidden.
    PREVIEW.parent.mkdir(parents=True, exist_ok=True)
    sizes = (128, 48, 32, 16)
    shown = []
    for size in sizes:
        tile = Image.open(EXT / f"icon{size}.png").convert("RGBA")
        method = Image.NEAREST if size <= 32 else Image.LANCZOS
        shown.append(tile.resize((128, 128), method))
    sheet = Image.new("RGBA", (128 * 4 + 5 * 14, 128 * 2 + 3 * 14 + 16), (245, 246, 248, 255))
    for index, tile in enumerate(shown):
        sheet.alpha_composite(tile, (14 + index * (128 + 14), 14))
        native = Image.open(EXT / f"icon{sizes[index]}.png").convert("RGBA")
        sheet.alpha_composite(native, (14 + index * (128 + 14), 128 + 28 + (128 - native.height) // 2))
    sheet.convert("RGB").save(PREVIEW, optimize=True)
    print("wrote references/images/icon-preview.png")


if __name__ == "__main__":
    main()
