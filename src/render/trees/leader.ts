import type { CrownSkel, WoodNode, WoodPiece } from '../../sim/treeCrowns';
import { TREES as T } from '../../sim/balance';

/**
 * The leader (user 2026-12-20: "make the stump continue to go up … just to make it look similar to a real tree"): the
 * trunk rises on past its crotch — the limbs leave its sides — up to the crown's top tier (`CrownSkel.leadZ`), leaning a
 * little, tapering, and there splits into a few small top branches that rise and open out like a crown's top and
 * carry leaves (foliage.ts; see-through like the leader where they hide the view's centre). Never walked (the sim keeps no floor inside it: `holeR`). Render only, the same for every
 * caller (woodMesh.ts draws it, foliage.ts leafs its branches).
 *
 * Its foot is the trunk's: the crotch's dome turns up in a flare from the ring's inner edge (`holeR`) to the leader's
 * radius (`leadR`) over `flareH` (woodMesh.ts `trunk`); from there the column below.
 */
export interface LeaderShape {
  /** how high the foot's flare rises over the crotch (mm) */
  flareH: number;
  /** the column's rings from the flare's top up to its top: centre (x, z plan; y height) and radius */
  rings: Array<{ x: number; y: number; z: number; r: number }>;
  /** the top branches (kind `leader`, round, never walked; the first, `parent` −2, carries the column on) */
  tops: WoodPiece[];
}

function hash01(a: number, b: number): number {
  let h = Math.imul(a * 374761393 + b * 668265263, 1274126177);
  h ^= h >>> 13;
  return ((h >>> 0) % 10007) / 10007;
}

const cache = new WeakMap<CrownSkel, LeaderShape>(); // det-ok: render cache of a derived skeleton

export function leaderShape(sk: CrownSkel): LeaderShape {
  const hit = cache.get(sk);
  if (hit) return hit;
  const R = (k: number) => hash01(sk.tree * 31 + 7, k);
  const flareH = 1.5 * (sk.holeR - sk.leadR);
  const y0 = sk.topZ + flareH;
  const yT = Math.max(y0 + 6, sk.leadZ);
  const rT = sk.leadR * 0.72;
  // a lean (most at the top) and a slight S across it
  const lean = R(1) * Math.PI * 2;
  const lx = Math.cos(lean);
  const lz = Math.sin(lean);
  const amp = sk.leadR * (0.12 + 0.1 * R(2));
  const wig = sk.leadR * 0.06 * (R(3) < 0.5 ? -1 : 1);
  const N = Math.max(3, Math.ceil((yT - y0) / 6));
  const rings: LeaderShape['rings'] = [];
  for (let k = 0; k <= N; k++) {
    const u = k / N;
    const off = amp * Math.pow(u, 1.5);
    const s = wig * Math.sin(Math.PI * u);
    // (tapering eased: full at the foot, most of the narrowing up high)
    const r = sk.leadR + (rT - sk.leadR) * (u * u * (3 - 2 * u));
    rings.push({ x: sk.x + lx * off - lz * s, y: y0 + (yT - y0) * u, z: sk.y + lz * off + lx * s, r });
  }
  // the top branches: a few, spread round, rising steeply and opening outward like a crown's top (their leaves at the
  // tips, round the crotch rather than over it)
  const nTop = sk.style === 'acacia' || sk.style === 'sapling' ? 2 : 3;
  const top = rings[rings.length - 1];
  const tops: WoodPiece[] = [];
  for (let i = 0; i < nTop; i++) {
    const h = lean + 0.6 + (i * Math.PI * 2) / nTop + (R(10 + i) - 0.5) * 0.5;
    // (long enough for its thickness: a giant's top is no blunt stub)
    // the first carries the column on (its full width, leaving it upright and bending out); the others leave its sides
    // a little lower, thinner, swollen where they leave it
    const main = i === 0;
    const r0 = main ? top.r : rT * 0.66;
    const len = Math.max(T.tierStep * (1.3 + 0.3 * R(20 + i)), r0 * 4.5);
    const el0 = main ? Math.PI / 2 : 0.75 + 0.15 * R(30 + i);
    // (the first stays more upright: the tree's top — though not so upright it is seen end on from above)
    const el1 = main ? 0.5 + 0.15 * R(40 + i) : 0.3 + 0.15 * R(40 + i);
    const nodes: WoodNode[] = [];
    let x = main ? top.x : top.x - Math.cos(h) * rT * 0.2;
    let z = main ? top.z : top.z - Math.sin(h) * rT * 0.2;
    let y = main ? top.y : top.y - rT * 0.9;
    const M = 8;
    for (let k = 0; k <= M; k++) {
      const u = k / M;
      // (the first thins to a quarter: the tree's top ends fine, in its leaves)
      nodes.push({ x, y: z, z: y, r: r0 * (1 - (main ? 0.8 : 0.6) * Math.pow(u, 0.9)) });
      const el = el0 + (el1 - el0) * Math.min(1, u * 1.4);
      const st = len / M;
      x += Math.cos(h) * Math.cos(el) * st;
      z += Math.sin(h) * Math.cos(el) * st;
      y += Math.sin(el) * st;
    }
    tops.push({ kind: 'leader', parent: main ? -2 : -1, tree: sk.tree, walk: false, nodes });
  }
  const out = { flareH, rings, tops };
  cache.set(sk, out);
  return out;
}
