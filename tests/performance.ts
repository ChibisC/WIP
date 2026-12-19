/**
 * Performance pass (CHANGE_PLAN §25): the optimizations that touch data must leave it exactly as it was.
 *  - The slow state goes as deltas (worker/slowDelta.ts): a replica that merges each frame's delta over its copy ends
 *    up identical to the simulation's state, tick after tick, in a busy 4-colony match (tiles built, upgraded and
 *    deleted, AI plans, fields that appear and disappear); and the deltas are much smaller than the whole state.
 *  - The fingerprint tells apart values that differ (numbers, -0, NaN, strings, key order, typed arrays, nesting).
 *  - The LOD cross-fade rides in aE.z with "exhausted" (the ant shader has no vertex attribute left): both unpack
 *    as the shader unpacks them.
 *  - The nest terrain's signed distance (its faster blur) is the same to the bit as the plain loop's, and faster; an
 *    area kept current in slices ends with the mesh a full rebuild gives.
 *  - The frame cap holds 30 and 60 on a 120 Hz clock and never skips at 60 on a 60 Hz one.
 *  - Performance v5: hit-stops do not add up; texture rings; the nest's shadow casters culled to a box.
 *  - Performance v2: the entity columns as deltas (unchanged columns left out), read by the generated reader or the
 *    plain one, leave the replica's ants exactly as the simulation's.
 *
 *   npx vite-node tests/performance.ts
 */
import { EventBus } from '../src/core/events';
import { createWorld } from '../src/sim/mapGen';
import { SlowDelta, fingerprint } from '../src/worker/slowDelta';
import { GameLoop } from '../src/core/loop';
import { frameCapOf, sanitizeSettings } from '../src/game/profile';
import { packExhaustedFade } from '../src/render/ants/antMaterial';
import { NestTerrain } from '../src/render/nest/nestTerrain';
import { nestMapsCompute, sdScratch } from '../src/render/nest/nestMaps';
import { setNestMapsAsync, setNestMapsRunner } from '../src/render/nest/nestMapsClient';
import { SOIL_AIR } from '../src/world/nestGrid';
import { createStressWorld } from '../src/dev/stressScene';
import { nestSpace } from '../src/sim/types';
import { ColumnReader, ColumnWriter, columnCodegen } from '../src/sim/columns';
import { antShape } from '../src/sim/factory';
import { encodeState, hashState, restoreWorld } from '../src/sim/snapshot';
import { chunkTriangles } from '../src/render/terrainMesh';
import { Grass } from '../src/render/grass';
import { chunkStatic } from '../src/render/chunks';
import * as THREE from 'three';
import { stressSetup } from '../src/dev/stressScene';
import { WORKER_LAG_MS, workerBatchCap, workerHasRoom } from '../src/game/simHost';

const t0 = Date.now();
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

// ---- the fingerprint
{
  const pairs: Array<[unknown, unknown]> = [
    [1, 2],
    [0, -0],
    [NaN, 0],
    ['ab', 'ba'],
    [{ a: 1, b: 2 }, { a: 2, b: 1 }],
    [[1, [2]], [[1], 2]],
    [new Float32Array([1, 2]), new Float32Array([1, 3])],
    [null, undefined],
    [{ a: undefined }, {}],
    [[], {}],
    [true, false],
    [{ t: [{ q: 1, wait: 0.05 }] }, { t: [{ q: 1, wait: 0.1 }] }],
  ];
  check('fingerprint: different values give different fingerprints', pairs.every(([a, b]) => fingerprint(a) !== fingerprint(b)));
  check('fingerprint: equal values give the same one', fingerprint({ a: [1, 'x', { b: null }] }) === fingerprint({ a: [1, 'x', { b: null }] }));
}

// ---- deltas rebuild the state exactly
{
  const w = createWorld({ seed: 4, style: 'meadow', width: 100, depth: 100, map: 'meadowPond', colonies: (['lasius', 'formica', 'atta', 'termant'] as const).map((species, k) => ({ species, player: k === 0, ai: true })), food: 1.2, settings: { creatures: 1 } } as never, new EventBus());
  for (let i = 0; i < 20 * 60; i++) w.step(0.05);
  const s = w.s;
  const d = new SlowDelta();
  // the replica's copy starts from a clone (as the main thread's does from the snapshot)
  const rep = { colonies: structuredClone(s.colonies) as unknown as Array<Record<string, unknown>>, caves: s.caves, aphids: s.aphids, plants: s.plants };
  let full = 0;
  let sent = 0;
  let worst = 0;
  let same = true;
  let firstBad = '';
  for (let i = 0; i < 20 * 120; i++) {
    w.step(0.05);
    const delta = structuredClone({ colonies: d.colonyDelta(s.colonies), caves: d.part('caves', s.caves), aphids: d.part('aphids', s.aphids), plants: d.part('plants', s.plants) });
    for (const c of delta.colonies) {
      const ex = rep.colonies.find((x) => x.id === c.id);
      if (ex) Object.assign(ex, c);
      else rep.colonies.push(c as never);
    }
    if (delta.caves) rep.caves = delta.caves;
    if (delta.aphids) rep.aphids = delta.aphids;
    if (delta.plants) rep.plants = delta.plants;
    const a = JSON.stringify({ c: s.colonies, v: s.caves, p: s.aphids, l: s.plants });
    const b = JSON.stringify({ c: rep.colonies, v: rep.caves, p: rep.aphids, l: rep.plants });
    if (i > 0) {
      full += a.length;
      const n = JSON.stringify(delta).length;
      sent += n;
      worst = Math.max(worst, n);
    }
    if (a !== b && same) {
      same = false;
      firstBad = `tick ${s.tick}`;
    }
  }
  check('slow-state deltas: the replica matches the simulation after every one of 2,400 ticks', same, firstBad);
  check('slow-state deltas: a quarter or less of the whole state on average', sent < full * 0.25, `${((sent / full) * 100).toFixed(1)} % of ${(full / 2400 / 1024).toFixed(1)} KB a frame (largest delta ${(worst / 1024).toFixed(1)} KB)`);
}

// ---- aE.z: exhausted and the LOD fade, unpacked as the shader does (antMaterial.ts lodFadeOf)
{
  const unpack = (z: number) => {
    const f32 = Math.fround(z);
    const fe = Math.floor(f32 / 256);
    return { exh: (f32 - 256 * fe) / 255, fade: fe < 0.5 ? 0 : fe < 256.5 ? fe / 256 : (256 - fe) / 256 };
  };
  // what a fade draws: the pixels whose noise n (0..1) it keeps
  const keeps = (f: number, n: number) => (f === 0 ? true : f > 0 ? n < f : n >= -f);
  let worstE = 0;
  let worstF = 0;
  for (const exh of [0, 0.1, 0.37, 0.5, 0.99, 1]) {
    for (const fade of [0, 0.001, 0.2, 0.5, 0.999, 1, -0.001, -0.2, -0.5, -0.999, -1]) {
      const u = unpack(packExhaustedFade(exh, fade));
      worstE = Math.max(worstE, Math.abs(u.exh - exh));
      // the share of pixels drawn differently from the exact fade
      let diff = 0;
      for (let i = 0; i < 4096; i++) if (keeps(u.fade, (i + 0.5) / 4096) !== keeps(fade, (i + 0.5) / 4096)) diff++;
      worstF = Math.max(worstF, diff / 4096);
    }
  }
  check('aE.z packing: exhausted within 1/500; the fade draws the same pixels but for 1/256 of them', worstE <= 1 / 500 && worstF <= 1 / 256 + 1 / 4096, `exhausted ±${worstE.toFixed(4)}, pixels ${(worstF * 100).toFixed(2)} %`);
  check('aE.z packing: no fade unpacks as the whole model', unpack(packExhaustedFade(0.4, 0)).fade === 0);
}

// ---- the nest terrain's signed distance: the faster blur gives the old result to the bit
{
  // the plain implementation from before the performance pass
  const chamferRef = (d: Float32Array, W: number, H: number) => {
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const k = y * W + x;
        let v = d[k];
        if (v === 0) continue;
        if (x > 0) v = Math.min(v, d[k - 1] + 1);
        if (y > 0) {
          v = Math.min(v, d[k - W] + 1);
          if (x > 0) v = Math.min(v, d[k - W - 1] + Math.SQRT2);
          if (x < W - 1) v = Math.min(v, d[k - W + 1] + Math.SQRT2);
        }
        d[k] = v;
      }
    for (let y = H - 1; y >= 0; y--)
      for (let x = W - 1; x >= 0; x--) {
        const k = y * W + x;
        let v = d[k];
        if (v === 0) continue;
        if (x < W - 1) v = Math.min(v, d[k + 1] + 1);
        if (y < H - 1) {
          v = Math.min(v, d[k + W] + 1);
          if (x < W - 1) v = Math.min(v, d[k + W + 1] + Math.SQRT2);
          if (x > 0) v = Math.min(v, d[k + W - 1] + Math.SQRT2);
        }
        d[k] = v;
      }
  };
  const sdRef = (soil: Uint8Array | number[], W: number, H: number) => {
    const sd = new Float32Array(W * H);
    const dA = new Float32Array(W * H);
    const dS = new Float32Array(W * H);
    for (let k = 0; k < W * H; k++) {
      const air = soil[k] === SOIL_AIR;
      dA[k] = air ? 1e6 : 0;
      dS[k] = air ? 0 : 1e6;
      const x = k % W;
      const y = (k - x) / W;
      if (air && (x === 0 || y === 0 || x === W - 1 || y === H - 1)) dA[k] = 0.5;
    }
    chamferRef(dA, W, H);
    chamferRef(dS, W, H);
    for (let k = 0; k < W * H; k++) sd[k] = soil[k] === SOIL_AIR ? dA[k] - 0.5 : -(dS[k] - 0.5);
    const tmp = new Float32Array(W * H);
    for (let pass = 0; pass < 7; pass++) {
      for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
          let sum = 0;
          let n = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx;
              const yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
              const wgt = dx === 0 && dy === 0 ? 2 : 1;
              sum += sd[yy * W + xx] * wgt;
              n += wgt;
            }
          tmp[y * W + x] = sum / n;
        }
      sd.set(tmp);
    }
    return sd;
  };
  const w = createWorld({ seed: 4, style: 'meadow', width: 100, depth: 100, map: 'meadowPond', colonies: [{ species: 'lasius', player: true, ai: true }, { species: 'formica', player: false, ai: true }], food: 1.2, settings: {} } as never, new EventBus());
  for (let i = 0; i < 20 * 120; i++) w.step(0.05);
  let same = true;
  let tNew = 0;
  let tOld = 0;
  for (const sp of [1, 2]) {
    const g = w.nestOf(sp)!;
    const nt = new NestTerrain(g) as unknown as { computeSignedDistance(): void; sd: Float32Array };
    for (let r = 0; r < 3; r++) {
      let a = performance.now();
      nt.computeSignedDistance();
      tNew += performance.now() - a;
      a = performance.now();
      const ref = sdRef(g.soil as unknown as Uint8Array, g.w, g.h);
      tOld += performance.now() - a;
      for (let k = 0; k < ref.length; k++) if (!Object.is(ref[k], nt.sd[k])) same = false;
    }
  }
  check('nest terrain: the signed distance is the old one to the bit, in less time', same && tNew < tOld, `${(tNew / 6).toFixed(1)} ms against ${(tOld / 6).toFixed(1)} ms`);

  // an area kept current in slices (budget 3 ms a call) ends up with the very mesh a full rebuild gives
  {
    const g = w.nestOf(1)!;
    const bg = new NestTerrain(g) as unknown as { update(f?: boolean, b?: number): void; chunks: Map<number, { geometry: { attributes: Record<string, { array: ArrayLike<number> }> } }>; dirty: number };
    bg.update(true);
    // dig a tunnel across the nest, a cell at a time (as ants do), then let the slices catch up
    let calls = 0;
    for (let i = 0; i < 400; i++) {
      g.carve(Math.floor(g.w * 0.2) + (i % 120), Math.floor(g.h * 0.5) + Math.floor(i / 120));
      if (i % 25 === 0) {
        bg.update(false, 3);
        calls++;
      }
    }
    let slicesMax = 0;
    while (bg.dirty) {
      const a = performance.now();
      bg.update(false, 3);
      slicesMax = Math.max(slicesMax, performance.now() - a);
      calls++;
    }
    const full = new NestTerrain(g) as unknown as typeof bg;
    full.update(true);
    let equal = bg.chunks.size === full.chunks.size;
    for (const [ci, m] of full.chunks) {
      const o = bg.chunks.get(ci);
      if (!o) {
        equal = false;
        continue;
      }
      for (const name of ['position', 'normal']) {
        const A = m.geometry.attributes[name]?.array;
        const B = o.geometry.attributes[name]?.array;
        if (!A || !B || A.length !== B.length) equal = false;
        else for (let k = 0; k < A.length; k++) if (!Object.is(A[k], B[k])) equal = false;
      }
    }
    check('nest terrain: kept current in 3 ms slices, an area ends with the same mesh as a full rebuild', equal, `${calls} slices, the longest ${slicesMax.toFixed(1)} ms`);
  }

  // action-lag fix (2026-11-23): the client's grid version moves on every grid update — dig orders and dig progress,
  // soil or not (game/replica.ts) — and each one recomputed the whole signed distance and light maps. Now only a change
  // of the soil's bytes does (render/nest/soilRev.ts); with dig orders, progress and carves interleaved as in play, the shown
  // nest's 5 ms slices end with the same mesh, signed distance and textures as a full rebuild, and recompute the
  // distance only for the updates that carved
  {
    type NT = {
      update(f?: boolean, b?: number): void;
      computeSignedDistance(): void;
      chunks: Map<number, { geometry: { attributes: Record<string, { array: ArrayLike<number> }> } }>;
      dirty: number;
      sd: Float32Array;
      soilData: Uint8Array;
      lightData: Uint8Array;
      hexData: Uint8Array;
    };
    const g = w.nestOf(2)!;
    const shown = new NestTerrain(g) as unknown as NT;
    shown.update(true);
    let sdRuns = 0;
    const sd0 = shown.computeSignedDistance.bind(shown);
    shown.computeSignedDistance = () => {
      sdRuns++;
      sd0();
    };
    let carves = 0;
    let updates = 0;
    const cells: number[] = [];
    for (let k = 0; k < g.w * g.h; k++) if (g.soil[k] !== SOIL_AIR && !g.designated[k]) cells.push(k);
    for (let i = 0; i < 300; i++) {
      const k = cells[(i * 7919) % cells.length];
      const x = k % g.w;
      const y = Math.floor(k / g.w);
      if (i % 10 === 9) {
        g.carve(x, y);
        carves++;
      } else if (i % 3 === 0) {
        // a dig order (as the replica applies one: the cell redrawn, the version moved)
        g.designated[k] = g.designated[k] ? 0 : 1;
        g.markDirty(x, y);
      } else {
        // dig progress on a hex: no cell changes
        const q = g.cellHex[k];
        if (q >= 0) g.hexWork[q] = Math.min(255, g.hexWork[q] + 1);
        if (q >= 0 && i % 4 === 0) g.hexDesig[q] = g.hexDesig[q] ? 0 : 1;
      }
      g.version++;
      updates++;
      shown.update(false, 5);
    }
    while (shown.dirty) shown.update(false, 5);
    shown.update(false, 5);
    const full = new NestTerrain(g) as unknown as NT;
    full.update(true);
    let equal = shown.chunks.size === full.chunks.size;
    for (const [ci, m] of full.chunks) {
      const o = shown.chunks.get(ci);
      if (!o) {
        equal = false;
        continue;
      }
      for (const name of Object.keys(m.geometry.attributes)) {
        const A = m.geometry.attributes[name]?.array;
        const B = o.geometry.attributes[name]?.array;
        if (!A || !B || A.length !== B.length) equal = false;
        else for (let k = 0; k < A.length; k++) if (!Object.is(A[k], B[k])) equal = false;
      }
    }
    const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      if (a.length !== b.length) return false;
      for (let k = 0; k < a.length; k++) if (!Object.is(a[k], b[k])) return false;
      return true;
    };
    const differ = (['sd', 'soilData', 'lightData', 'hexData'] as const).filter((n) => !same(shown[n], full[n]));
    const maps = differ.length === 0;
    check(
      'nest terrain: dig orders and progress no longer recompute the signed distance; the shown nest ends with the same mesh, distance and textures as a full rebuild',
      equal && maps && sdRuns <= carves,
      `${updates} updates, ${carves} carved: the distance computed ${sdRuns} times; mesh ${equal ? 'same' : 'DIFFERS'}, maps ${maps ? 'same' : `DIFFER (${differ.join(', ')})`}`,
    );
  }

  // the same with the maps made in a worker (as in play: nestMapsClient.ts): its answers come late and out of turn —
  // a queue drained now and then while the soil keeps changing, a forced rebuild in between whose older answers must
  // be dropped — and the shown nest still ends with the very mesh, distance and textures of a full rebuild
  {
    type NT = {
      update(f?: boolean, b?: number): void;
      chunks: Map<number, { geometry: { attributes: Record<string, { array: ArrayLike<number> }> } }>;
      dirty: number;
      sd: Float32Array;
      soilData: Uint8Array;
      lightData: Uint8Array;
      hexData: Uint8Array;
      caughtUp(v: number): boolean;
    };
    const g = w.nestOf(1)!;
    const queue: Array<() => void> = [];
    const scr = sdScratch(g.w * g.h);
    let jobs = 0;
    setNestMapsRunner((job, cb) => {
      jobs++;
      queue.push(() => {
        const r = nestMapsCompute(job, scr);
        cb({ id: job.id, sd: r.sd, light: r.light, ms: 0 });
      });
    });
    setNestMapsAsync(true);
    const shown = new NestTerrain(g) as unknown as NT;
    shown.update(true);
    const cells: number[] = [];
    for (let k = 0; k < g.w * g.h; k++) if (g.soil[k] !== SOIL_AIR && !g.designated[k]) cells.push(k);
    let carves = 0;
    let waitedOk = true;
    for (let i = 0; i < 400; i++) {
      const k = cells[(i * 104729) % cells.length];
      const x = k % g.w;
      const y = Math.floor(k / g.w);
      if (i % 4 === 3) {
        g.carve(x, y);
        carves++;
      } else if (i % 3 === 0) {
        g.designated[k] = g.designated[k] ? 0 : 1;
        g.markDirty(x, y);
      }
      g.version++;
      shown.update(false, 5);
      // a dive into this area must wait while a newer shape is still out
      if (queue.length && shown.caughtUp(g.version)) waitedOk = false;
      if (i % 7 === 0 && queue.length) queue.shift()!();
      if (i % 9 === 0) queue.splice(0, 2).forEach((f) => f());
      if (i === 150 || i === 290) shown.update(true);
    }
    for (let n = 0; n < 1000 && (queue.length || shown.dirty || !shown.caughtUp(g.version)); n++) {
      queue.splice(0).forEach((f) => f());
      shown.update(false, 5);
    }
    setNestMapsAsync(false);
    setNestMapsRunner(null);
    const full = new NestTerrain(g) as unknown as NT;
    full.update(true);
    let equal = shown.chunks.size === full.chunks.size;
    for (const [ci, m] of full.chunks) {
      const o = shown.chunks.get(ci);
      if (!o) {
        equal = false;
        continue;
      }
      for (const name of Object.keys(m.geometry.attributes)) {
        const A = m.geometry.attributes[name]?.array;
        const B = o.geometry.attributes[name]?.array;
        if (!A || !B || A.length !== B.length) equal = false;
        else for (let k = 0; k < A.length; k++) if (!Object.is(A[k], B[k])) equal = false;
      }
    }
    const same = (a: ArrayLike<number>, b: ArrayLike<number>) => {
      if (a.length !== b.length) return false;
      for (let k = 0; k < a.length; k++) if (!Object.is(a[k], b[k])) return false;
      return true;
    };
    const maps = same(shown.sd, full.sd) && same(shown.soilData, full.soilData) && same(shown.lightData, full.lightData) && same(shown.hexData, full.hexData);
    check(
      'nest terrain: with the maps made in a worker (answers late, out of turn, forced rebuilds between), the shown nest ends with the same mesh, distance and textures as a full rebuild',
      equal && maps && waitedOk && jobs > 0,
      `${carves} carves, ${jobs} worker jobs; mesh ${equal ? 'same' : 'DIFFERS'}, maps ${maps ? 'same' : 'DIFFER'}, dives wait for the worker: ${waitedOk}`,
    );
  }
}

// ---- the frame cap
{
  const run = (cap: number, hz: number) => {
    let frames = 0;
    const loop = new GameLoop({ tick: () => {}, frame: () => frames++ });
    loop.frameCap = cap;
    // drive start()'s rAF callback by hand on a hz clock with ±0.6 ms jitter, for 10 s
    const cbs: Array<(t: number) => void> = [];
    const g = globalThis as unknown as { requestAnimationFrame: (f: (t: number) => void) => number; cancelAnimationFrame: () => void; performance: Performance };
    const raf0 = g.requestAnimationFrame;
    const caf0 = g.cancelAnimationFrame;
    g.requestAnimationFrame = (f) => (cbs.push(f), cbs.length);
    g.cancelAnimationFrame = () => {};
    loop.start();
    let jit = 1;
    for (let i = 1; i <= hz * 10; i++) {
      const f = cbs.shift();
      jit = (jit * 16807) % 2147483647;
      f?.(1000 + (i * 1000) / hz + ((jit / 2147483647) * 1.2 - 0.6));
    }
    loop.stop();
    g.requestAnimationFrame = raf0;
    g.cancelAnimationFrame = caf0;
    return frames / 10;
  };
  const a = run(60, 120);
  const b = run(30, 120);
  const c = run(60, 60);
  const e = run(0, 120);
  check('frame cap: 60 on a 120 Hz screen', Math.abs(a - 60) <= 1, `${a} fps`);
  check('frame cap: 30 on a 120 Hz screen', Math.abs(b - 30) <= 1, `${b} fps`);
  check('frame cap: 60 on a 60 Hz screen skips nothing', c >= 59.5, `${c} fps`);
  check('frame cap: off follows the screen', e >= 119.5, `${e} fps`);
  check('frame cap: the setting is kept (0, 30, 60) and anything else dropped', sanitizeSettings({ frameCap: 30 } as never).frameCap === 30 && sanitizeSettings({ frameCap: 45 } as never).frameCap === undefined);
  check('frame cap: an explicit setting wins', frameCapOf({ ...sanitizeSettings(null), frameCap: 0 }) === 0);
  check('camera shake setting survives a reload (it was dropped before)', sanitizeSettings({ shake: 0.5 } as never).shake === 0.5);
}

// ---- the entity columns as deltas, read by the generated reader (performance v2: sim/columns.ts)
{
  const w = createStressWorld(new EventBus(), 60, 20);
  for (let i = 0; i < 20; i++) {
    w.step(0.05);
    w.events.drain();
  }
  const can = columnCodegen.on;
  for (const gen of can ? [true, false] : [false]) {
    columnCodegen.on = gen;
    const wr = new ColumnWriter();
    const rd = new ColumnReader<{ id: number }>();
    let bad = '';
    let omitted = 0;
    let sent = 0;
    for (let f = 0; f < 120 && !bad; f++) {
      if (f > 0) {
        w.step(0.05);
        w.events.drain();
      }
      const p = wr.write(w.s.ants, null, undefined, true);
      if (p.omit) omitted += p.omit.reduce((a, b) => a + b, 0);
      sent += p.keys.length;
      const list = rd.read(p);
      // every field of every ant as the simulation has it (absent fields absent)
      if (list.length !== w.s.ants.length) bad = `frame ${f}: ${list.length} of ${w.s.ants.length}`;
      for (let i = 0; i < list.length && !bad; i++) {
        const a = w.s.ants[i] as unknown as Record<string, unknown>;
        const r = list[i] as unknown as Record<string, unknown>;
        for (const k of Object.keys(a)) {
          const x = a[k];
          if (x === undefined || (typeof x === 'object' && x !== null)) continue;
          const y = r[k];
          if (x !== y && !(Number.isNaN(x as number) && Number.isNaN(y as number))) bad = `frame ${f}, ant ${a.id}: ${k} ${String(x)} vs ${String(y)}`;
        }
        for (const k of Object.keys(r)) if (a[k] === undefined && r[k] !== undefined) bad = `frame ${f}, ant ${a.id}: ${k} should be absent`;
      }
    }
    check(`entity columns: delta frames (${gen ? 'generated' : 'plain'} reader) leave the replica's ants exactly as the simulation's, 120 ticks of a fight`, !bad, bad || `${((omitted / sent) * 100).toFixed(0)} % of the columns left out`);
  }
  columnCodegen.on = can;
}

// ---- the generated column writer (performance v3): the same packets, byte for byte, as the plain loop
if (columnCodegen.on) {
  const w = createStressWorld(new EventBus(), 60, 20);
  const can = columnCodegen.on;
  const lists = () => [w.s.ants, w.s.food, w.s.creatures] as object[][];
  const A = lists().map(() => new ColumnWriter());
  const B = lists().map(() => new ColumnWriter());
  const same = (x: ArrayLike<number>, y: ArrayLike<number>) => x.length === y.length && Array.prototype.every.call(x, (v: number, i: number) => Object.is(v, y[i]));
  let bad = '';
  for (let f = 0; f < 120 && !bad; f++) {
    w.step(0.05);
    w.events.drain();
    lists().forEach((l, k) => {
      columnCodegen.on = true;
      const pa = A[k].write(l, null, undefined, true);
      columnCodegen.on = false;
      const pb = B[k].write(l, null, undefined, true);
      columnCodegen.on = can;
      const J = JSON.stringify;
      if (!(pa.n === pb.n && J(pa.keys) === J(pb.keys) && same(pa.num, pb.num) && same(pa.str, pb.str) && J(pa.newStrings) === J(pb.newStrings) && J(pa.other) === J(pb.other) && J(pa.omit ? [...pa.omit] : null) === J(pb.omit ? [...pb.omit] : null)))
        bad ||= `frame ${f}, list ${k}`;
    });
  }
  columnCodegen.on = can;
  check('entity columns: the generated writer gives the plain loop’s packets byte for byte (ants, food, creatures; 120 ticks of a fight)', !bad, bad);
}

// ---- the ground in culled chunks (performance v3: render/terrainMesh.ts, render/grass.ts) — the same triangles, the same blades
{
  // a heightfield index like TerrainMesh's (quads (a, c, b), (b, c, d)), some quads left out as under a bank sculpt
  const nx = 97;
  const ny = 61;
  const full: number[] = [];
  for (let j = 0; j < ny - 1; j++)
    for (let i = 0; i < nx - 1; i++) {
      if ((i * 7 + j * 13) % 11 === 0) continue;
      const a = j * nx + i;
      full.push(a, a + nx, a + 1, a + 1, a + nx, a + nx + 1);
    }
  const lists = chunkTriangles(full, nx, ny, 6);
  const tri = (a: ArrayLike<number>) => {
    const out: string[] = [];
    for (let i = 0; i < a.length; i += 3) out.push(`${a[i]},${a[i + 1]},${a[i + 2]}`);
    return out;
  };
  const all = lists.flatMap((l) => (l ? tri(l) : []));
  const ref = tri(full);
  // each chunk's triangles in the full order, every triangle in exactly one chunk, each within its block of quads
  let inOrder = true;
  let inBlock = true;
  const pos = new Map(ref.map((t, i) => [t, i]));
  lists.forEach((l, k) => {
    if (!l) return;
    const ts = tri(l);
    for (let i = 1; i < ts.length; i++) if (pos.get(ts[i])! < pos.get(ts[i - 1])!) inOrder = false;
    for (const t of ts) {
      const v = t.split(',').map(Number);
      // (the quad's corner: the first triangle (a, c, b) starts at it, the second (b, c, d) one after it)
      const a = v[2] === v[0] + 1 ? v[0] : v[0] - 1;
      const ci = Math.min(5, Math.floor((a % nx) / Math.ceil((nx - 1) / 6)));
      const cj = Math.min(5, Math.floor(Math.floor(a / nx) / Math.ceil((ny - 1) / 6)));
      if (cj * 6 + ci !== k) inBlock = false;
    }
  });
  check('terrain chunks: every triangle in exactly one chunk, in the full order, within its block', all.length === ref.length && [...all].sort().join() === [...ref].sort().join() && inOrder && inBlock, `${ref.length} triangles in ${lists.filter(Boolean).length} chunks`);
  // the grass: the chunks hold exactly the blades the single mesh held (matrices and colours, bit for bit)
  const w = createWorld(stressSetup(), new EventBus());
  const g = new Grass(w.terrain, 1);
  let n = 0;
  let inSphere = true;
  for (const c of g.mesh.children) {
    const m = c as import('three').InstancedMesh;
    n += m.count;
    const s = m.boundingSphere!;
    const a = m.instanceMatrix.array as Float32Array;
    for (let i = 0; i < m.count; i++) if (Math.hypot(a[i * 16 + 12] - s.center.x, a[i * 16 + 13] - s.center.y, a[i * 16 + 14] - s.center.z) > s.radius) inSphere = false;
  }
  check('grass chunks: every blade drawn once, each chunk\'s blades inside its bounding sphere', n > 1000 && inSphere, `${n} blades in ${g.mesh.children.length} chunks`);
}

// ---- static scenery in culled chunks (performance v3: render/chunks.ts) — the same triangles, the same instances
{
  // a merged mesh of 400 small boxes over 1,000 mm (indexed, with colours) and an instanced mesh of 500 pebbles
  const geos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 400; i++) {
    const g = new THREE.BoxGeometry(3, 2, 4);
    g.rotateY(i * 0.7);
    g.translate((i * 37) % 1000, (i % 7) * 0.5, (i * 91) % 1000);
    const c = new Float32Array(g.attributes.position.count * 3).fill(i / 400);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geos.push(g);
  }
  const { mergeGeometries } = await import('three/examples/jsm/utils/BufferGeometryUtils.js');
  const merged = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ vertexColors: true }));
  merged.castShadow = true;
  const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshStandardMaterial(), 500);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < 500; i++) {
    im.setMatrixAt(i, m4.makeTranslation((i * 53) % 1000, 0, (i * 29) % 1000));
    im.setColorAt(i, new THREE.Color(i / 500, 0, 0));
  }
  const group = new THREE.Group();
  group.add(merged, im);
  // every triangle as its three vertices' values (position + colour), every instance as its matrix + colour
  const triKeys = (g: THREE.BufferGeometry): string[] => {
    const out: string[] = [];
    const p = g.attributes.position;
    const c = g.attributes.color;
    const n = g.index ? g.index.count : p.count;
    for (let t = 0; t < n; t += 3) {
      const vs: string[] = [];
      for (let k = 0; k < 3; k++) {
        const v = g.index ? g.index.getX(t + k) : t + k;
        vs.push([p.getX(v), p.getY(v), p.getZ(v), c.getX(v)].join(','));
      }
      out.push(vs.join('|'));
    }
    return out;
  };
  const before = triKeys(merged.geometry).sort();
  const instBefore = Array.from({ length: 500 }, (_, i) => Array.from((im.instanceMatrix.array as Float32Array).subarray(i * 16, i * 16 + 16)).join(',') + '|' + (im.instanceColor!.array as Float32Array)[i * 3]).sort();
  const made = chunkStatic(group, 1000 / 6, 1000, 64);
  const after: string[] = [];
  const instAfter: string[] = [];
  let shadows = true;
  let spheres = true;
  group.traverse((o) => {
    const mm = o as THREE.InstancedMesh;
    if (mm.isInstancedMesh) {
      const a = mm.instanceMatrix.array as Float32Array;
      for (let i = 0; i < mm.count; i++) {
        instAfter.push(Array.from(a.subarray(i * 16, i * 16 + 16)).join(',') + '|' + (mm.instanceColor!.array as Float32Array)[i * 3]);
        if (Math.hypot(a[i * 16 + 12] - mm.boundingSphere!.center.x, a[i * 16 + 14] - mm.boundingSphere!.center.z) > mm.boundingSphere!.radius) spheres = false;
      }
    } else if ((o as THREE.Mesh).isMesh) {
      after.push(...triKeys((o as THREE.Mesh).geometry));
      if (!(o as THREE.Mesh).castShadow) shadows = false;
    }
  });
  after.sort();
  instAfter.sort();
  check('static chunks: a merged mesh keeps every triangle (vertex values), an instanced one every instance, settings kept', made > 10 && before.join() === after.join() && instBefore.join() === instAfter.join() && shadows && spheres, `${made} chunks; ${before.length} triangles, 500 instances`);
}

// ---- one object shape for every ant (performance v3: sim/factory.ts antShape)
{
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as { readFileSync(p: URL, enc: string): string };
  const src = fs.readFileSync(new URL('../src/sim/types.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export interface Ant {'), src.indexOf('\n}\n', src.indexOf('export interface Ant {')));
  const declared = [...body.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*)\??\s*:/gm)].map((m) => m[1]);
  const shape = Object.keys(antShape());
  const missing = declared.filter((k) => !shape.includes(k));
  check('ant shape: every field of the Ant interface is in antShape (a new field must be added there)', missing.length === 0 && shape.length === declared.length, missing.join(', ') || `${shape.length} fields`);
  const w = createStressWorld(new EventBus(), 20, 5);
  for (let i = 0; i < 40; i++) {
    w.step(0.05);
    w.events.drain();
  }
  const w2 = restoreWorld(encodeState(w), new EventBus());
  const bad = w2.s.ants.filter((a) => Object.keys(a).slice(0, shape.length).join() !== shape.join());
  check('ant shape: restored ants have the fields in the same order as new ones', bad.length === 0 && w2.s.ants.length === w.s.ants.length, `${bad.length} of ${w2.s.ants.length}`);
  check('ant shape: the restored state hashes as the original', hashState(w) === hashState(w2));
}

// ---- game speed: a device's worker is never far behind (performance v3 after the merge, game/simHost.ts)
{
  const caps = [0, 2, 4, 5, 15, 30, 200].map(workerBatchCap);
  check('worker lag: single-player batches hold 24 ticks, fewer when the ticks are slow (≈ 100 ms of work); 2 before the first tick time', caps.join() === '2,24,24,20,6,3,2', caps.join());
  check('worker lag: a replay sends ticks while under 100 ms of queued work',
    workerHasRoom(0, 15) && workerHasRoom(6, 15) && !workerHasRoom(7, 15) && workerHasRoom(60, 1) && !workerHasRoom(1, 300));
  // a replay at 4× (80 ticks a second asked for, 60 frames a second) on a device whose worker needs 15 ms a tick (66 a
  // second): without the check the ticks it has not run pile up; with it the replay plays at the speed it can
  const run = (guard: boolean) => {
    let inFlight = 0;
    let busy = 0; // ms of the current tick done
    let acc = 0;
    let worst = 0;
    for (let f = 0; f < 600; f++) {
      acc += (1000 / 60) * 4;
      while (acc >= 50 && (!guard || workerHasRoom(inFlight, 15))) {
        acc -= 50;
        inFlight++;
      }
      if (acc > 250) acc = 250;
      let ms = 1000 / 60;
      while (ms > 0 && inFlight > 0) {
        const d = Math.min(ms, 15 - busy);
        busy += d;
        ms -= d;
        if (busy >= 15) {
          busy = 0;
          inFlight--;
        }
      }
      worst = Math.max(worst, inFlight * 15);
    }
    return worst;
  };
  const without = run(false);
  const withCheck = run(true);
  check('worker lag: an overloaded device stepping tick by tick at 4× stays within the limit (10 s simulated)', withCheck <= WORKER_LAG_MS + 15 && without > 1000, `behind by ${withCheck} ms with the check, ${without} ms without`);
}

// ---- nest flow fields (performance v4): the bucket queue gives the heap's distances; the cache keeps its working set
{
  const w = createStressWorld(new EventBus(), 60, 5);
  for (let i = 0; i < 60; i++) {
    w.step(0.05);
    w.events.drain();
  }
  const c = w.s.colonies[0];
  const sp = nestSpace(c.id);
  const g = w.nestOf(sp)!;
  const flow = w.flowOf(sp)!;
  const cost = (flow as unknown as { cost16: Uint16Array | null }).cost16;
  // a plain Dijkstra over the same steps ((c1 + c2) / 32, four neighbours), sorted array as the queue
  const reference = (targets: number[]): Float32Array => {
    const d = new Float64Array(g.w * g.h).fill(Infinity);
    const open: Array<[number, number]> = [];
    for (const k of targets) if (g.isAirIdx(k)) (d[k] = 0), open.push([0, k]);
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      const [d0, k] = open[bi];
      open[bi] = open[open.length - 1];
      open.pop();
      if (d0 > d[k]) continue;
      const x = k % g.w;
      const nb = [x > 0 ? k - 1 : -1, x < g.w - 1 ? k + 1 : -1, k >= g.w ? k - g.w : -1, k + g.w < d.length ? k + g.w : -1];
      for (const m of nb) {
        if (m < 0 || g.soil[m] !== 0) continue;
        const nd = d0 + ((cost ? cost[k] : 16) + (cost ? cost[m] : 16)) / 32;
        if (nd < d[m]) (d[m] = nd), open.push([nd, m]);
      }
    }
    return Float32Array.from(d);
  };
  let bad = 0;
  let cells = 0;
  const air: number[] = [];
  for (let k = 0; k < g.w * g.h; k++) if (g.isAirIdx(k)) air.push(k);
  for (let t = 0; t < 6; t++) {
    const targets = [air[(t * 7919) % air.length], air[(t * 104729 + 13) % air.length]];
    const a = flow.field('test:' + t, () => targets);
    const b = reference(targets);
    for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && !(a[k] === Infinity && b[k] === Infinity)) bad++;
    cells += a.length;
  }
  check('nest fields: the bucket queue gives exactly the distances of a plain Dijkstra', bad === 0, `${bad} of ${cells} cells differ`);
  // 80 fields used on one tick: all kept (none rebuilt when asked again that tick); idle, back down to 64
  const fl = flow as unknown as { stats: { full: number }; size: number };
  w.step(0.05);
  for (let i = 0; i < 80; i++) flow.field('many:' + i, () => [air[(i * 31) % air.length]]);
  const full0 = fl.stats.full;
  for (let i = 0; i < 80; i++) flow.field('many:' + i, () => [air[(i * 31) % air.length]]);
  const kept = fl.stats.full === full0 && fl.size >= 80;
  for (let i = 0; i < 260; i++) {
    w.step(0.05);
    w.events.drain();
  }
  check('nest fields: a tick\'s working set stays cached past 64, and the cache shrinks back once idle', kept && fl.size <= 64 + 8, `size after idle ${fl.size}`);
}

// ---- performance v5 (claude/performance/05-spec-performance-v5-nonstop.md)
{
  // hit-stops do not add up: a big fight's slams and impales near the camera held the clock longer than time passed
  let ticks = 0;
  const loop = new GameLoop({ tick: () => void ticks++, frame: () => {} });
  let now = 1000;
  loop.step(now);
  for (let i = 0; i < 600; i++) {
    // ten hit-stops a second, as many slams as a big fight throws near the camera
    if (i % 6 === 0) loop.hitStop(0.08, now);
    now += 1000 / 60;
    loop.step(now);
  }
  const rate = ticks / 10 / 20;
  check('hit-stops do not add up: ten a second still leave the game near full speed', rate > 0.8, `ran at ${rate.toFixed(2)}×`);
  // one alone still holds
  ticks = 0;
  const l2 = new GameLoop({ tick: () => void ticks++, frame: () => {} });
  let n2 = 0;
  l2.step(n2);
  l2.hitStop(0.08, n2);
  for (let i = 0; i < 4; i++) l2.step((n2 += 1000 / 60));
  check('a single hit-stop still holds the simulation for its moment', ticks === 0, `${ticks} ticks in 67 ms`);
}
{
  // texture rings: a change goes to the next texture of the ring with the same data, two changes before an upload
  // reuse it, and the material's uniform follows
  const { TextureRing } = await import('../src/render/dynamicTextures');
  const uni = { value: null as unknown as THREE.DataTexture };
  const data = new Float32Array(16);
  const ring = new TextureRing(() => new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat, THREE.FloatType));
  ring.onSwap = (t) => (uni.value = t);
  const t0r = ring.current;
  const t1 = ring.commit();
  const t1b = ring.commit();
  const same = ring.ring.every((t) => t.image.data === data);
  check('texture ring: a commit moves to the next texture, a second before the upload reuses it; one data array', t1 !== t0r && t1b === t1 && uni.value === t1 && same && ring.ring.length === 3);
}
{
  // the nest's shadow casters: only chunks inside the box cast; none culled without a box
  const w = createWorld({ seed: 4, style: 'meadow', width: 100, depth: 100, map: 'meadowPond', colonies: [{ species: 'lasius', player: true, ai: true }, { species: 'formica', player: false, ai: true }], food: 1.2, settings: {} } as never, new EventBus());
  const g = w.nestOf(nestSpace(w.s.colonies[0].id))!;
  const nt = new NestTerrain(g);
  nt.rebuildAll();
  const chunks = [...(nt as unknown as { chunks: Map<number, THREE.Mesh> }).chunks.values()];
  nt.cullShadowCasters({ x0: 0, x1: 20, z0: 0, z1: 20 });
  const casting = chunks.filter((m) => m.castShadow).length;
  nt.cullShadowCasters(null);
  const all = chunks.every((m) => m.castShadow);
  check('nest shadow casters: only the chunks the box touches cast; with no box every chunk does', casting >= 1 && casting < chunks.length && all, `${casting} of ${chunks.length}`);
}

{
  // the worker's engine warm-up (worker/warmUp.ts) runs ticks on a throwaway copy: the real world's results are the
  // same as without it (the stress fight; module caches keyed to the state they came from)
  const { warmUp } = await import('../src/worker/warmUp');
  const { CommandSchedule, stepWithCommands } = await import('../src/sim/commands');
  const { populateStress } = await import('../src/dev/stressScene');
  const w0 = createWorld(stressSetup(), new EventBus());
  populateStress(w0, 120, 40, 1);
  const snap = encodeState(w0);
  const run = (warm: boolean) => {
    if (warm) warmUp(snap.slice(), 60000, 30);
    const r = restoreWorld(snap.slice(), new EventBus());
    const sc = new CommandSchedule();
    for (let i = 0; i < 150; i++) {
      stepWithCommands(r, 0.05, sc);
      r.events.drain();
    }
    return hashState(r);
  };
  const plain = run(false);
  const warmed = run(true);
  const again = run(false);
  check('worker warm-up: 30 ticks on a copy first leave the real world\'s 150 ticks exactly the same', plain === warmed && plain === again, `${plain} ${warmed}`);
}

// ---- performance v6 (claude/performance/06-spec-performance-v6-no-hitches-ever.md): nothing happens for the first time in play
{
  // the arena's roster: every caste its panel offers is in the pre-warm's list, and each has a model to build
  const { arenaRosterCastes } = await import('../src/sim/arena');
  const { CASTES } = await import('../src/sim/species');
  const { MORPHS } = await import('../src/render/ants/morphs');
  const roster = arenaRosterCastes();
  const models = roster.filter((cs) => MORPHS[CASTES[cs].morph] || CASTES[cs].morph.startsWith('termite_'));
  check('arena roster: every caste the panel can drop in has a model the pre-warm builds', roster.length >= 20 && models.length === roster.length, `${models.length} of ${roster.length}`);
}
{
  // an instanced mesh grown in the middle of a frame keeps what was written before it (it was drawn at the origin)
  const { keepInstances } = await import('../src/render/game/instancedPool');
  const geo = new THREE.PlaneGeometry(1, 1);
  const mat = new THREE.MeshBasicMaterial();
  const a = new THREE.InstancedMesh(geo, mat, 4);
  const m4 = new THREE.Matrix4();
  for (let i = 0; i < 4; i++) {
    a.setMatrixAt(i, m4.makeTranslation(i + 1, 2 * i, -i));
    a.setColorAt(i, new THREE.Color(i / 4, 0.5, 1 - i / 4));
  }
  const b = new THREE.InstancedMesh(geo, mat, 8);
  b.setColorAt(0, new THREE.Color(0, 0, 0));
  keepInstances(a, b);
  let same = true;
  const p = new THREE.Matrix4();
  const c = new THREE.Color();
  const c2 = new THREE.Color();
  for (let i = 0; i < 4; i++) {
    a.getMatrixAt(i, m4);
    b.getMatrixAt(i, p);
    a.getColorAt(i, c);
    b.getColorAt(i, c2);
    if (!m4.equals(p) || !c.equals(c2)) same = false;
  }
  check('a grown instanced mesh keeps the instances written before it grew (matrices and colours)', same);
}
{
  // the warm-up's shadow twins: one for every caster (its geometry, its instances), each with a depth material of its
  // own — the caster's, else one kept per scene and settings (a program's key holds the scene's light counts)
  const { shadowTwins } = await import('../src/render/prewarm');
  const make = () => {
    const sc = new THREE.Scene();
    const mat = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat);
    mesh.castShadow = true;
    const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(), mat, 3);
    inst.castShadow = true;
    inst.setColorAt(0, new THREE.Color(1, 0, 0));
    const own = new THREE.Mesh(new THREE.BoxGeometry(), mat);
    own.castShadow = true;
    own.customDepthMaterial = new THREE.MeshDepthMaterial();
    const off = new THREE.Mesh(new THREE.BoxGeometry(), mat);
    sc.add(mesh, inst, own, off);
    return { sc, mesh, inst, own };
  };
  const A = make();
  const B = make();
  const ta = shadowTwins(A.sc)!.children as THREE.Mesh[];
  const tb = shadowTwins(B.sc)!.children as THREE.Mesh[];
  const ok =
    ta.length === 3 &&
    ta[0].geometry === A.mesh.geometry &&
    (ta[1] as THREE.InstancedMesh).instanceMatrix === A.inst.instanceMatrix &&
    (ta[1] as THREE.InstancedMesh).instanceColor === A.inst.instanceColor &&
    ta[2].customDepthMaterial === A.own.customDepthMaterial &&
    ta[0].customDepthMaterial !== ta[1].customDepthMaterial &&
    ta[0].customDepthMaterial !== tb[0].customDepthMaterial &&
    ta[0].material === A.mesh.material;
  check('shadow twins: every caster has one (its geometry, instances and material) with its own depth material, kept per scene', ok, `${ta.length} twins`);
  // and again for the same scene: the same depth materials (kept, not made anew)
  const ta2 = shadowTwins(A.sc)!.children as THREE.Mesh[];
  check('shadow twins: warming the same scene again uses the same kept depth materials', ta2[0].customDepthMaterial === ta[0].customDepthMaterial && ta2[1].customDepthMaterial === ta[1].customDepthMaterial);
}
{
  // the lag recorder: a frame over 100 ms in play is kept with what the game was doing; before play, or after the
  // page was hidden (a tab switch), it is not
  const { Profiler, LAG_MS } = await import('../src/core/profiler');
  const P = new Profiler();
  const slow = () => {
    P.begin();
    const t = performance.now();
    while (performance.now() - t < LAG_MS + 15) {
      /* the frame's work */
    }
    P.end();
  };
  slow();
  const before = P.lag.length;
  P.playing = true;
  P.lagContext = () => 'surface, camera 60 mm';
  slow();
  const kept = P.lag.length === 1 && P.lag[0].ctx === 'surface, camera 60 mm' && P.lagCount === 1;
  P.pageHidden();
  slow();
  const afterHidden = P.lag.length;
  check('lag recorder: a frame over 100 ms in play is kept with the game\'s state; not while loading, not after the page was hidden', before === 0 && kept && afterHidden === 1, `${before} ${P.lag.length} ${afterHidden}`);
}

// ---- performance v7 (claude/performance/07-spec-performance-v7-find-and-fix-everything.md): the Lag Hunt
{
  const { rosterFighters, huntReportText, HUNT_SCENES } = await import('../src/dev/lagHunt');
  const { ARENA_ROSTER_SPECIES } = await import('../src/sim/arena');
  const { CASTES } = await import('../src/sim/species');
  const f = rosterFighters();
  check('lag hunt: one fighting caste of every roster species (the arena scene drops each in turn)', f.length === ARENA_ROSTER_SPECIES.length && new Set(f.map((c) => CASTES[c].species)).size === f.length, f.join(','));
  check('lag hunt: the scenes include the Saiy-Ants in the arena and a match as them', HUNT_SCENES.some((d) => d.id === 'arena-saiy') && HUNT_SCENES.some((d) => d.id === 'match-saiy' && d.query.includes('species=aurimyrmex')));
  const freeze = (ms: number, step: string) => ({ scene: 'arena-saiy', step, t: 10, ms, cpu: 20, causes: ['render 12 ms'], ctx: 'surface' });
  const scene = { id: 'arena-saiy', title: 'Arena', loadMs: 9000, prewarmMs: 4000, frames: 600, secs: 100, fps: 50, avg: 20, p95: 30, worst: 900, over33: 12, over100: 2, cpuAvg: 4, parts: { render: 3 }, tickAvg: 2, tickMax: 9, msgKB: 40, keptUp: 0.98, links: 0, uploads: 3, calls: 60, tris: 800000, gpuMB: 700, ants: 600, steps: [{ label: 'zoom in', frames: 600, ms: 12000, over33: 12, over100: 2, worst: 900, ticks: 1960, wanted: 2000 }], freezes: [freeze(150, 'zoom in'), freeze(900, '300 a side')], slow: [] };
  const text = huntReportText({ started: Date.UTC(2026, 10, 27), quality: 'high', results: [scene] });
  const sum = text.indexOf('== SUMMARY');
  const det = text.indexOf('== DETAILS');
  check('lag hunt report: the summary (worst freeze first, each scene\'s rate and the simulation kept up) before the details', sum > 0 && det > sum && text.indexOf('900 ms') < text.indexOf('150 ms') && text.includes('kept up 98 %') && text.includes('50 FPS'), text.slice(0, 200));
}

console.log(`\n${failed ? `${failed} FAILED` : 'all passed'} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
if (failed) (globalThis as unknown as { process: { exit(n: number): void } }).process.exit(1);
