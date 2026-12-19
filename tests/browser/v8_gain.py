"""Performance v8: what each graphics change saves on the build machine (SwiftShader: the times are the CPU's drawing,
so read them as shares and ratios, not as a device's milliseconds; the user's Lag Hunt and benchmark time the same
switches on the real devices).

For each variant (a query string appended to the page: `v8=0` the game before v8, `` everything on, `v8off=x` one change
undone) the same scene is loaded, left to settle, then FRAMES frames are drawn with a read-back wait at the end of each
(the frame's whole GPU work) and every post pass waited for (`post.mark`), and the triangles counted.

  tests/browser/with_server.sh python3 tests/browser/v8_gain.py
      SCENE=fight|match|stress  VARIANTS="v8=0;;v8off=dofHalf"  DPR=2  VW=735 VH=405  FRAMES=4
"""
import json, os, time
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:5173/")
SCENE = os.environ.get("SCENE", "fight")
VARIANTS = os.environ.get("VARIANTS", "v8=0;").split(";")
FR = int(os.environ.get("FRAMES", "4"))
VW = int(os.environ.get("VW", "735")); VH = int(os.environ.get("VH", "405")); DPR = float(os.environ.get("DPR", "2"))
ARGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"]

PAGES = {
    # the battle arena, four teams and a tarantula (as the golden "fight" shot), the default zoom
    "fight": "?play=1&mode=arena&teams=4&noui=1&nocine=1&q=high&seed=5",
    # a match on Meadow Pond at the gameplay zoom (as the golden "map_meadowPond_play" shot)
    "match": "?play=1&noui=1&nocine=1&q=high&seed=5&creatures=1&ticks=40&map=meadowPond&species=lasius&rival=formica",
    "stress": "?stress=1&ants=200&creatures=40&q=high",
}
SETUP = {
    "fight": """() => { const s = window.__session;
      for (const [team, unit, n] of [[0, 'ant:formica_soldier', 60], [0, 'cr:tarantula', 1], [1, 'ant:fire_soldier', 60], [2, 'ant:nasute_soldier', 40], [3, 'ant:rhy_soldier', 40]])
        s.issue({ type: 'arenaSpawn', team, unit, n, level: 1, at: false, x: 0, y: 0 });
      s.loop.advance(20 * 8); const r = s.view.surfaceRig; r.jumpTo(s.world.terrain.width / 2, s.world.terrain.depth / 2, 170); r.yaw = r.goalYaw = 0.6; }""",
    "match": """() => { const s = window.__session; s.loop.advance(600); const e = s.player.entrances[0]; const r = s.view.surfaceRig;
      r.jumpTo(e.sx + 12, e.sy + 8, 230); r.yaw = r.goalYaw = 0.9; r.pitchBias = 0; }""",
    "stress": "() => {}",
}
HOOK = r"""(FR) => {
  const s = window.__session, v = s.view, r = v.renderer, gl = r.getContext();
  const fin = (() => { const pt = gl.getParameter(gl.TEXTURE_BINDING_2D), pf = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); gl.bindTexture(gl.TEXTURE_2D, pt);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0); gl.bindFramebuffer(gl.FRAMEBUFFER, pf);
    const px = new Uint8Array(4);
    return () => { const d = gl.getParameter(gl.FRAMEBUFFER_BINDING), rd = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), sc = gl.isEnabled(gl.SCISSOR_TEST), m = gl.getParameter(gl.COLOR_WRITEMASK);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); if (sc) gl.disable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); gl.colorMask(m[0], m[1], m[2], m[3]); if (sc) gl.enable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, d); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rd); }; })();
  const out = window.__v8g = { frames: 0, total: 0, passes: {}, tris: 0, lod: null };
  let on = false, t = 0;
  v.post.mark = (name) => { if (!on) return; fin(); const now = performance.now(); if (name) out.passes[name] = (out.passes[name] || 0) + now - t; t = performance.now(); };
  const sm = r.shadowMap, smr = sm.render.bind(sm);
  sm.render = function (...x) { if (!on) return smr(...x); fin(); const t0 = performance.now(); const res = smr(...x); fin(); out.passes['shadow map'] = (out.passes['shadow map'] || 0) + performance.now() - t0; return res; };
  const p = window.__prof, end = p.end.bind(p), begin = p.begin.bind(p);
  let left = FR + 2, ft = 0;
  p.begin = function (...x) { if (left <= FR && left > 0) { on = true; fin(); ft = performance.now(); } return begin(...x); };
  p.end = function () { const rr = end(); if (on) { fin(); out.total += performance.now() - ft; out.frames++; out.tris += r.info.render.triangles; const a = s.surfAnts; if (a) out.lod = a.stats.lod.slice(); on = false; } left--; return rr; };
}"""

res = {}
with sync_playwright() as pw:
    b = pw.chromium.launch(args=ARGS)
    for var in VARIANTS:
        pg = b.new_page(viewport={"width": VW, "height": VH}, device_scale_factor=DPR)
        errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.on("console", lambda m: errs.append(m.text) if "THREE.WebGLProgram" in m.text else None)
        pg.goto(BASE + PAGES[SCENE] + ("&" + var if var else ""), wait_until="load", timeout=600000)
        pg.wait_for_function("window.__ready === true", timeout=900000, polling=500)
        pg.evaluate(SETUP[SCENE])
        time.sleep(float(os.environ.get("WARM", "20")))
        pg.evaluate(HOOK, FR)
        pg.wait_for_function("window.__v8g.frames >= %d" % FR, timeout=1800000, polling=500)
        g = pg.evaluate("() => window.__v8g")
        n = g["frames"]
        r = {"frame": g["total"] / n, "tris": g["tris"] / n, "lod": g["lod"], "passes": {k: v / n for k, v in g["passes"].items()}}
        res[var or "all on"] = r
        print(f"[{var or 'all on'}] frame {r['frame']:.0f} ms · {r['tris'] / 1000:.0f}k triangles · ants by detail {r['lod']} {errs[:2]}", flush=True)
        for k, ms in sorted(r["passes"].items(), key=lambda kv: -kv[1]):
            print(f"    {ms:8.1f}  {k}", flush=True)
        pg.close()
    b.close()
out = os.environ.get("OUT")
if out:
    json.dump(res, open(out, "w"), indent=1)
