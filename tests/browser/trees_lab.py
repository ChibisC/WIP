"""Stills of the tree lab (?scene=treelab): one crown per species, from the side and from above.

Usage: tests/browser/with_server.sh python3 tests/browser/trees_lab.py
Env: OUT (folder), SHOTS ("name=query;name=query" — query appended to ?scene=treelab&), W, H.
"""
import os
import sys
import time

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:5173/")
OUT = os.environ.get("OUT", "/tmp/treelab")
W = int(os.environ.get("W", "960"))
H = int(os.environ.get("H", "600"))
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]
DEFAULT = ";".join(
    f"{sp}_{v}=mode=crown&species={sp}&{q}"
    for sp in ["oak", "beech", "willow", "tropical", "acacia"]
    for v, q in [("side", "dist=190&pitch=0.22&yaw=0.6"), ("top", "dist=300&pitch=1.0&yaw=0.6")]
)
SHOTS = [s.split("=", 1) for s in os.environ.get("SHOTS", DEFAULT).split(";") if s]
os.makedirs(OUT, exist_ok=True)
errs = []
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    for name, q in SHOTS:
        pg = b.new_page(viewport={"width": W, "height": H})
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if m.type == "error" else None)
        t0 = time.time()
        pg.goto(BASE + "?scene=treelab&" + q)
        while time.time() - t0 < 300 and not pg.evaluate("window.__ready===true"):
            time.sleep(0.5)
        pg.evaluate("window.__labFrame && window.__labFrame()")
        pg.screenshot(path=os.path.join(OUT, name + ".jpg"), type="jpeg", quality=88)
        print(f"{name}: {time.time() - t0:.0f} s", flush=True)
        pg.close()
    b.close()
for e in errs[:10]:
    print("ERR", e)
sys.exit(1 if errs else 0)
