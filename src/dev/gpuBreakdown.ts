/**
 * Where the GPU's time goes (performance v5, claude/performance/05-spec-performance-v5-nonstop.md §1.5): for a few
 * frames every pass — the shadow maps, the scene, each post effect — is followed by a wait until the GPU has done
 * all of it (`gpuSync`), so each pass's time can be read on any browser (Safari has no GPU timer queries).
 * Waiting kills the overlap of the CPU and the GPU, so these frames are slower than real ones; what matters is how the
 * time splits. Draws are not waited for one by one (on a tiled GPU — Apple's — each wait would end the render pass
 * and store and reload the whole target): their triangles are counted by group instead. Used by the benchmark.
 */
import * as THREE from 'three';
import type { GameSession } from '../game/session';

export interface GpuBreakdown {
  frames: number;
  /** a whole frame with every pass waited for (ms) */
  frameMs: number;
  /** each pass's time (ms a frame), largest first */
  passes: Array<{ name: string; ms: number }>;
  /** the scene and shadow passes' draws, grouped by what they draw (triangles a frame), most first */
  draws: Array<{ name: string; tris: number }>;
  /**
   * Then a few frames with every draw waited for (round 2): each group's time a frame, most first. Each wait ends an
   * Apple GPU's render pass (its attachments stored and loaded back), so every draw carries some of that — compare
   * the draws with each other, not with the passes.
   */
  drawMs?: Array<{ name: string; ms: number }>;
  drawFrames?: number;
}

/**
 * Wait until the GPU has done everything sent to it so far (performance v5 round 2). `gl.finish()` does not: in
 * Chromium it only flushes (measured: 0 ms with 1.4–1.6 s of drawing still queued — a read-back after it waited the
 * 1.4–1.6 s), and a browser need not do more. A read-back must: a 1 × 1 framebuffer of its own is cleared (a command
 * queued after all the others) and read. The GL state it touches is put back, so the renderer's state cache stays true.
 */
const syncs = new WeakMap<THREE.WebGLRenderer, () => void>();
export function gpuSync(r: THREE.WebGLRenderer): () => void {
  let f = syncs.get(r);
  if (f) return f;
  const gl = r.getContext() as WebGL2RenderingContext;
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
  const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindTexture(gl.TEXTURE_2D, prevTex);
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
  const px = new Uint8Array(4);
  f = () => {
    const prev = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const sc = gl.isEnabled(gl.SCISSOR_TEST);
    const m = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    if (sc) gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.colorMask(m[0], m[1], m[2], m[3]);
    if (sc) gl.enable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prev);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
  };
  syncs.set(r, f);
  return f;
}

/** A draw's group: its own or its nearest named parent's name (an ant model's LOD kept, its species dropped). */
function groupOf(o: THREE.Object3D): string {
  let x: THREE.Object3D | null = o;
  while (x && !x.name) x = x.parent;
  let n = x?.name || (o as THREE.Mesh).material?.constructor?.name || o.type;
  if (n.startsWith('ants:')) n = 'ants ' + n.split(':')[2];
  return n;
}

export function measureGpu(s: GameSession, frames: number, done: (r: GpuBreakdown) => void): void {
  const v = s.view;
  const r = v.renderer;
  const passes = new Map<string, number>();
  const draws = new Map<string, number>();
  const drawMs = new Map<string, number>();
  const DRAW_FRAMES = 6;
  // 1: passes waited for, triangles counted; 2: every draw waited for
  let phase = 1;
  let drawT = 0;
  let on = false;
  let markT = 0;
  let pass = 'scene';
  let tri0 = 0;
  const sync = gpuSync(r);
  const wait = () => {
    sync();
    return performance.now();
  };
  const post = v.post;
  post.mark = (name) => {
    if (!on || phase !== 1) return;
    if (!name) {
      // the post pipeline starts: the frame's own work before it (the main thread's) is not a pass
      markT = wait();
      return;
    }
    const t = wait();
    passes.set(name, (passes.get(name) ?? 0) + t - markT);
    markT = wait();
  };
  // the shadow maps are drawn inside the scene pass: timed on their own and taken out of it
  const sm = r.shadowMap;
  const smRender = sm.render;
  sm.render = function (...a: Parameters<typeof smRender>) {
    if (!on) return smRender.apply(this, a);
    if (phase !== 1) {
      pass = 'shadow';
      smRender.apply(this, a);
      pass = 'scene';
      return;
    }
    const t0 = wait();
    pass = 'shadow';
    smRender.apply(this, a);
    pass = 'scene';
    const t1 = wait();
    passes.set('shadow maps', (passes.get('shadow maps') ?? 0) + t1 - t0);
    markT += t1 - t0;
  };
  // every drawable in the scenes, timed draw by draw (objects added later fall in the pass's remainder)
  const hooked: Array<{ o: THREE.Object3D; b: THREE.Object3D['onBeforeRender']; a: THREE.Object3D['onAfterRender']; bs: THREE.Object3D['onBeforeShadow']; as: THREE.Object3D['onAfterShadow'] }> = [];
  const scenes = [v.surfaceScene, ...[...s.nests.values()].map((nv) => nv.stage.scene)];
  for (const sc of scenes)
    sc.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine) return;
      const g = groupOf(o);
      const rec = { o, b: o.onBeforeRender, a: o.onAfterRender, bs: o.onBeforeShadow, as: o.onAfterShadow };
      hooked.push(rec);
      const before = () => {
        if (!on) return;
        if (phase === 1) tri0 = r.info.render.triangles;
        else drawT = wait();
      };
      const after = (shadow: boolean) => {
        if (!on) return;
        const k = (shadow ? 'shadow: ' : '') + g;
        if (phase === 1) draws.set(k, (draws.get(k) ?? 0) + r.info.render.triangles - tri0);
        else drawMs.set(k, (drawMs.get(k) ?? 0) + wait() - drawT);
      };
      o.onBeforeRender = function (...x) {
        before();
        return rec.b.apply(this, x);
      };
      o.onAfterRender = function (...x) {
        const res = rec.a.apply(this, x);
        after(pass === 'shadow');
        return res;
      };
      o.onBeforeShadow = function (...x) {
        before();
        return rec.bs.apply(this, x);
      };
      o.onAfterShadow = function (...x) {
        const res = rec.as.apply(this, x);
        after(true);
        return res;
      };
    });
  let n = 0;
  let n2 = 0;
  let total = 0;
  let frameT = 0;
  const skip = 2;
  const loop = () => {
    if (on) {
      const t = wait();
      if (phase === 1) {
        total += t - frameT;
        n++;
      } else n2++;
    }
    if (phase === 1 && n >= frames) phase = 2;
    if (phase === 2 && n2 >= DRAW_FRAMES) {
      on = false;
      post.mark = null;
      sm.render = smRender;
      for (const h of hooked) {
        h.o.onBeforeRender = h.b;
        h.o.onAfterRender = h.a;
        h.o.onBeforeShadow = h.bs;
        h.o.onAfterShadow = h.as;
      }
      const per = (ms: number) => +(ms / Math.max(1, n)).toFixed(2);
      done({
        frames: n,
        frameMs: per(total),
        passes: [...passes].map(([name, ms]) => ({ name, ms: per(ms) })).sort((a, b) => b.ms - a.ms),
        draws: [...draws]
          .map(([name, tris]) => ({ name, tris: Math.round(tris / Math.max(1, n)) }))
          .sort((a, b) => b.tris - a.tris)
          .slice(0, 12),
        drawMs: [...drawMs]
          .map(([name, ms]) => ({ name, ms: +(ms / Math.max(1, n2)).toFixed(2) }))
          .sort((a, b) => b.ms - a.ms)
          .slice(0, 12),
        drawFrames: n2,
      });
      return;
    }
    started++;
    if (started > skip) {
      on = true;
      frameT = wait();
      markT = frameT;
    }
    requestAnimationFrame(loop);
  };
  let started = 0;
  requestAnimationFrame(loop);
}

/** A frame of the switching test's diagnostic round that took long: where its time went. */
export interface SlowFrame {
  /** the time since the previous frame started (what the player waits) */
  intervalMs: number;
  /** the frame's own work with every pass and draw waited for */
  workMs: number;
  passes: Array<{ name: string; ms: number }>;
  /** its slowest draws (a program compiled, a pipeline built, a texture or buffer uploaded show up here) */
  draws: Array<{ name: string; ms: number }>;
}

/**
 * Every pass and every draw waited for while `on` (performance v5 round 2: the switching test's last, diagnostic
 * round). The Mac's report had 2.6–4.2 s frames on some switches with the main thread idle ("outside this thread"):
 * waiting after each draw (`gpuSync`) pulls the GPU's part of a frame — a pipeline built for a draw, a texture or buffer
 * uploaded, a program compiled — into that draw, so a long frame names its draw; a long interval with little work in
 * it is something outside the page. These frames are slower than real ones (each wait ends an Apple GPU's render pass),
 * so their times are not counted with the measured rounds.
 */
export class DrawWatch {
  on = false;
  readonly slow: SlowFrame[] = [];
  private readonly hooked = new WeakSet<THREE.Object3D>();
  private readonly undo: Array<() => void> = [];
  private passes = new Map<string, number>();
  private draws: Array<{ name: string; ms: number }> = [];
  private frameT = 0;
  private lastStart = 0;
  private markT = 0;
  private drawT = 0;
  private pass = 'scene';
  private readonly sync: () => void;
  /** every frame's waited-for work (ms), for the round's typical frame */
  readonly works: number[] = [];

  constructor(
    private readonly s: GameSession,
    private readonly slowMs = 150,
    prof: { begin: (now?: number) => void; end: () => void },
  ) {
    const v = s.view;
    const r = v.renderer;
    this.sync = gpuSync(r);
    const self = this;
    const post = v.post;
    const mark0 = post.mark;
    post.mark = (name) => {
      mark0?.(name);
      if (!self.on) return;
      const t = self.wait();
      if (name) self.passes.set(name, (self.passes.get(name) ?? 0) + t - self.markT);
      self.markT = t;
    };
    this.undo.push(() => (post.mark = mark0));
    const sm = r.shadowMap;
    const smRender = sm.render;
    sm.render = function (...a: Parameters<typeof smRender>) {
      if (!self.on) return smRender.apply(this, a);
      const t0 = self.wait();
      self.pass = 'shadow';
      smRender.apply(this, a);
      self.pass = 'scene';
      const t1 = self.wait();
      self.passes.set('shadow maps', (self.passes.get('shadow maps') ?? 0) + t1 - t0);
      self.markT += t1 - t0;
    };
    this.undo.push(() => (sm.render = smRender));
    const begin = prof.begin;
    const end = prof.end;
    prof.begin = function (now?: number) {
      if (self.on) {
        const t = self.wait();
        self.frameT = t;
        self.markT = t;
        self.passes = new Map();
        self.draws = [];
      }
      return begin.call(this, now);
    };
    prof.end = function () {
      const res = end.call(this);
      if (self.on) {
        const t = self.wait();
        const work = t - self.frameT;
        const interval = self.lastStart ? self.frameT - self.lastStart : 0;
        self.lastStart = self.frameT;
        self.works.push(work);
        if (work > self.slowMs || interval > self.slowMs * 2)
          self.slow.push({
            intervalMs: Math.round(interval),
            workMs: Math.round(work),
            passes: [...self.passes].map(([name, ms]) => ({ name, ms: Math.round(ms) })).filter((p) => p.ms >= 5).sort((a, b) => b.ms - a.ms),
            draws: self.draws.sort((a, b) => b.ms - a.ms).slice(0, 4).filter((d) => d.ms >= 5),
          });
      } else self.lastStart = 0;
      return res;
    };
    this.undo.push(() => {
      prof.begin = begin;
      prof.end = end;
    });
    this.hookNew();
  }

  private wait(): number {
    this.sync();
    return performance.now();
  }

  /** Hook what has been added to the scenes since (a nest's new chunks, an ant model's first use). */
  hookNew(): void {
    const self = this;
    const v = this.s.view;
    const scenes = [v.surfaceScene, ...[...this.s.nests.values()].map((nv) => nv.stage.scene)];
    for (const sc of scenes)
      sc.traverse((o) => {
        if (self.hooked.has(o) || (!(o as THREE.Mesh).isMesh && !(o as THREE.Points).isPoints && !(o as THREE.Line).isLine)) return;
        self.hooked.add(o);
        const g = groupOf(o);
        const b = o.onBeforeRender;
        const a = o.onAfterRender;
        const bs = o.onBeforeShadow;
        const as = o.onAfterShadow;
        const before = () => {
          if (self.on) self.drawT = self.wait();
        };
        const after = (shadow: boolean) => {
          if (!self.on) return;
          const ms = self.wait() - self.drawT;
          if (ms >= 5) self.draws.push({ name: (shadow ? 'shadow: ' : '') + g, ms: Math.round(ms) });
        };
        o.onBeforeRender = function (...x) {
          before();
          return b.apply(this, x);
        };
        o.onAfterRender = function (...x) {
          const res = a.apply(this, x);
          after(self.pass === 'shadow');
          return res;
        };
        o.onBeforeShadow = function (...x) {
          before();
          return bs.apply(this, x);
        };
        o.onAfterShadow = function (...x) {
          const res = as.apply(this, x);
          after(true);
          return res;
        };
        self.undo.push(() => {
          o.onBeforeRender = b;
          o.onAfterRender = a;
          o.onBeforeShadow = bs;
          o.onAfterShadow = as;
        });
      });
  }

  dispose(): void {
    this.on = false;
    for (const u of this.undo.reverse()) u();
    this.undo.length = 0;
  }
}

/** What one performance v8 change gains on this device: the frame interval with it and with it undone (ms). */
export interface V8Gain {
  name: string;
  on: number;
  off: number;
}

/**
 * Performance v8 (claude/performance/08-spec §1, "measured gain"): each switchable v8 change undone and redone in turn
 * while the scene plays — with, without, with, without (0.8 s each, the first 0.25 s of each left out: a switch may
 * resize a target) — and the frame intervals averaged. Alternating keeps the scene's own drift out of the difference.
 * Used by the Lag Hunt's GPU scenes; the benchmark's effect step does the same on its still camera.
 */
export function measureV8(set: (k: string, on: boolean) => void, keys: string[], done: (g: V8Gain[]) => void): void {
  const SEG = 800;
  const SKIP = 250;
  const out: V8Gain[] = [];
  let ki = 0;
  let seg = 0;
  let segT = 0;
  let last = 0;
  const acc = { on: [0, 0], off: [0, 0] };
  const start = (t: number) => {
    seg = 0;
    segT = t;
    last = 0;
    acc.on = [0, 0];
    acc.off = [0, 0];
    set(keys[ki], true);
  };
  const loop = (t: number) => {
    if (ki >= keys.length) return done(out);
    if (!segT) start(t);
    if (t - segT >= SEG) {
      seg++;
      segT = t;
      last = 0;
      if (seg >= 4) {
        set(keys[ki], true);
        out.push({ name: keys[ki], on: +(acc.on[0] / Math.max(1, acc.on[1])).toFixed(1), off: +(acc.off[0] / Math.max(1, acc.off[1])).toFixed(1) });
        ki++;
        segT = 0;
        requestAnimationFrame(loop);
        return;
      }
      set(keys[ki], seg % 2 === 0);
    }
    if (t - segT > SKIP) {
      if (last) {
        const a = seg % 2 === 0 ? acc.on : acc.off;
        a[0] += t - last;
        a[1]++;
      }
      last = t;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}
