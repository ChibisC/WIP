import type { CrownSkel, WoodNode, WoodPiece } from '../../sim/treeCrowns';
import { TREES as T } from '../../sim/balance';

/**
 * The leader (user 2026-12-20/21: "make the stump continue to go up … the trunk should keep rising and look thick like
 * normal trees do … more natural … but dont make it affect visual gameplay"): render only, never walked.
 *
 * As broad-crowned (decurrent) trees grow — oak, beech, willow, the acacia's vase — the trunk keeps most of its girth past
 * its first big limbs and then divides into two or three codominant stems about as thick as each other, rising steeply and
 * a little apart, with leafy side branches along them; the rainforest giant (an emergent) carries one straight trunk on
 * with a smaller second stem. Girth follows da Vinci's rule (the stems' cross-sections add up to the trunk's). Codominant
 * stems meet without collars; side branches leave theirs swollen.
 *
 * Above the crown's highest walking tier it all **fades out** (`fadeY0`–`fadeY1`, the user's pick "up out of view,
 * fading"), as if going on into the sky; where it stands in front of the camera's target it fades softly too (woodMesh.ts
 * `leaderPatch`). Its foot is the trunk's: the crotch's dome turns up in a cove from the ring's inner edge (`holeR`) to the
 * column's radius (`leadR`) over `flareH` (woodMesh.ts `trunk`).
 */
export interface LeaderShape {
  /** how high the foot's cove rises over the crotch (mm) */
  flareH: number;
  /** the column's rings from the cove's top up to where it divides: centre (x, z plan; y height) and radius */
  rings: Array<{ x: number; y: number; z: number; r: number }>;
  /**
   * the stems (kind `leader`; the first, `parent` −2, carries the column on — drawn with the trunk) and their side
   * branches (`parent` −3), round, never walked
   */
  tops: WoodPiece[];
  /** the heights over which it fades out (mm) */
  fadeY0: number;
  fadeY1: number;
}

function hash01(a: number, b: number): number {
  let h = Math.imul(a * 374761393 + b * 668265263, 1274126177);
  h ^= h >>> 13;
  return ((h >>> 0) % 10007) / 10007;
}

const cache = new WeakMap<CrownSkel, LeaderShape>(); // det-ok: render cache of a derived skeleton

/** stems per style: how many, and their tilt out from upright (rad) */
const STEMS: Record<string, { n: number; lean: number }> = {
  oak: { n: 3, lean: 0.42 },
  beech: { n: 2, lean: 0.3 },
  willow: { n: 3, lean: 0.5 },
  tropical: { n: 2, lean: 0.18 },
  acacia: { n: 3, lean: 0.62 },
  sapling: { n: 2, lean: 0.35 },
};

export function leaderShape(sk: CrownSkel): LeaderShape {
  const hit = cache.get(sk);
  if (hit) return hit;
  const R = (k: number) => hash01(sk.tree * 31 + 7, k);
  const step = T.tierStep;
  const flareH = 1.6 * (sk.holeR - sk.leadR);
  const y0 = sk.topZ + flareH;
  const yS = Math.max(y0 + 8, sk.leadZ);
  // (fading out from a little over the highest walking tier — the split's height — over a tier and a half more)
  const fadeY0 = yS + 0.8 * step;
  const fadeY1 = fadeY0 + 1.4 * step;
  // the column: barely tapering (it loses girth only where it divides), leaning a little, an S across it
  const rS = sk.leadR * 0.94;
  const lean = R(1) * Math.PI * 2;
  const lx = Math.cos(lean);
  const lz = Math.sin(lean);
  const amp = sk.leadR * (0.1 + 0.1 * R(2));
  const wig = sk.leadR * 0.05 * (R(3) < 0.5 ? -1 : 1);
  const N = Math.max(3, Math.ceil((yS - y0) / 6));
  const rings: LeaderShape['rings'] = [];
  for (let k = 0; k <= N; k++) {
    const u = k / N;
    const off = amp * Math.pow(u, 1.5);
    const s = wig * Math.sin(Math.PI * u);
    rings.push({ x: sk.x + lx * off - lz * s, y: y0 + (yS - y0) * u, z: sk.y + lz * off + lx * s, r: sk.leadR + (rS - sk.leadR) * u });
  }
  const top = rings[rings.length - 1];
  const st = STEMS[sk.style] ?? STEMS.oak;
  // the stems' girths by da Vinci's rule: weights 1 (the one carrying the column on), the rest 0.7–0.9
  const w: number[] = [];
  for (let i = 0; i < st.n; i++) w.push(i === 0 ? 1 : 0.7 + 0.2 * R(50 + i));
  const wsum = w.reduce((a, b) => a + b, 0);
  const tops: WoodPiece[] = [];
  const golden = 2.39996;
  for (let i = 0; i < st.n; i++) {
    const main = i === 0;
    const r0 = main ? top.r : rS * Math.sqrt(w[i] / wsum) * 1.08;
    // (spread round, the first leaning with the column; each rises steeply)
    const h = lean + (i * Math.PI * 2) / st.n + (R(10 + i) - 0.5) * 0.6;
    const tilt0 = main ? 0 : st.lean * (0.9 + 0.3 * R(20 + i));
    const tilt1 = st.lean * (main ? 0.55 : 0.75) * (0.85 + 0.3 * R(30 + i));
    const nodes: WoodNode[] = [];
    let x = main ? top.x : top.x + Math.cos(h) * r0 * 0.15;
    let z = main ? top.z : top.z + Math.sin(h) * r0 * 0.15;
    let y = main ? top.y : top.y - r0 * 0.6;
    const end = fadeY1 + 8;
    const M = 12;
    const rise = (end - y) / M;
    for (let k = 0; k <= M; k++) {
      const u = k / M;
      nodes.push({ x, y: z, z: y, r: r0 * (1 - 0.32 * u) });
      // (the tilt from upright eases from its start to its end; steps sized so the stem reaches the fade's top)
      const tilt = tilt0 + (tilt1 - tilt0) * Math.min(1, u * 2);
      const d = rise / Math.max(0.35, Math.cos(tilt));
      x += Math.cos(h) * Math.sin(tilt) * d;
      z += Math.sin(h) * Math.sin(tilt) * d;
      y += Math.cos(tilt) * d;
    }
    tops.push({ kind: 'leader', parent: main ? -2 : -1, tree: sk.tree, walk: false, nodes });
    // leafy side branches along it, a golden angle apart, from a quarter of the way up to the fade's top
    let a = h + R(60 + i) * 6;
    for (let k = 3; k < M; k += 1 + (R(70 + i * 13 + k) < 0.5 ? 1 : 0)) {
      const nd = nodes[k];
      if (nd.z > fadeY1) break;
      a += golden;
      const br = Math.max(1.6, nd.r * (0.3 + 0.12 * R(80 + i * 13 + k)));
      const len = step * (0.9 + 0.6 * R(90 + i * 13 + k));
      const el = 0.35 + 0.35 * R(100 + i * 13 + k);
      const bn: WoodNode[] = [];
      let bx = nd.x;
      let bz = nd.y;
      let by = nd.z;
      const B = 5;
      for (let q = 0; q <= B; q++) {
        const u = q / B;
        bn.push({ x: bx, y: bz, z: by, r: Math.max(1.1, br * (1 - 0.7 * u)) });
        // (out of the stem, then turning up toward the light)
        const e2 = el + 0.35 * u;
        bx += Math.cos(a) * Math.cos(e2) * (len / B);
        bz += Math.sin(a) * Math.cos(e2) * (len / B);
        by += Math.sin(e2) * (len / B);
      }
      tops.push({ kind: 'leader', parent: -3, tree: sk.tree, walk: false, nodes: bn });
    }
  }
  const out = { flareH, rings, tops, fadeY0, fadeY1 };
  cache.set(sk, out);
  return out;
}
