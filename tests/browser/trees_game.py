"""In-game stills of every tree's crown in the trees view (trees v2 round 4: the leaders).

For each map: one load, then per tree two views at the trees camera's own angles — play (the zoom a match opens at)
and far — the camera's target on the crotch's ring beyond the leader (so the see-through shows).
Usage: tests/browser/with_server.sh python3 tests/browser/trees_game.py
Env: MAPS (comma list), OUT, YAW.
"""
import os
import time

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:5173/")
MAPS = os.environ.get("MAPS", "meadowPond,forestFloor,rainforest,savanna").split(",")
OUT = os.environ.get("OUT", "/tmp/treegame")
YAW = float(os.environ.get("YAW", "0.6"))
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]
os.makedirs(OUT, exist_ok=True)
errs = []
with sync_playwright() as p:
    b = p.chromium.launch(args=ARGS)
    for m in MAPS:
        pg = b.new_context(viewport={"width": 1280, "height": 760}).new_page()
        pg.set_default_timeout(900000)
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda msg: errs.append(msg.text[:300]) if ("THREE.WebGLProgram" in msg.text or msg.type == "error") else None)
        t0 = time.time()
        pg.goto(BASE + f"?play=1&mode=sandbox&species=formica&rival=lasius&seed=3&map={m}&creatures=0&titans=0&shot=1&nocine=1&q=high&ticks=1&trees=1&view=trees", wait_until="load")
        while time.time() - t0 < 900 and not pg.evaluate("window.__ready===true"):
            time.sleep(0.5)
        pg.evaluate("window.__step(2, 0.05)")
        n = pg.evaluate("window.__session.world.s.trees.trunks.length")
        for i in range(n):
            for v, dist in [("play", 180), ("far", 420)]:
                pg.evaluate(f"""() => {{ const s = window.__session; const w = s.world; const t = w.s.trees.trunks[{i}]; const sk = w.treesData.skels[t.tree];
                  const rm = (sk.holeR + sk.topR) / 2; const r = s.view.nestRig;
                  r.goalYaw = r.yaw = {YAW}; r.pitchBias = 0;
                  r.jumpTo(t.x - Math.sin({YAW}) * rm, t.y - Math.cos({YAW}) * rm, {dist}); }}""")
                pg.evaluate("window.__step(2, 0.05)")
                pg.wait_for_timeout(200)
                pg.screenshot(path=os.path.join(OUT, f"{m}_{i}_{v}.jpg"), type="jpeg", quality=86)
        print(f"{m}: {n} trees, {time.time() - t0:.0f} s", flush=True)
        pg.close()
    b.close()
print("errors:", errs[:6])
