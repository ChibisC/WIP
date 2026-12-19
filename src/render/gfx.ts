/**
 * Performance v8 (claude/performance/08-spec-performance-v8-optimize-graphics.md): the graphics changes made for speed
 * under the "looks as good, runs much better" rule. Render only — the simulation never reads these.
 *
 * Each change has its own switch, so that one build renders the before and after pictures, the benchmark's effect step
 * times each one on the user's device, and a change the user rejects can be turned off (or made an option) alone.
 *   `?v8=0`          every v8 change off (the game as before v8)
 *   `?v8off=a,b`     those changes off
 *   `?v8on=a,b`      with `?v8=0`: only those on
 */
export interface V8Changes {
  /** the Saiy-Ants' middle-distance model: the six locks without their strands (render/ants/saiyHair.ts) */
  saiyHair: boolean;
  /** depth of field: the blur gathered at half resolution and blended in by the blur's size (render/post.ts) */
  dofHalf: boolean;
  /** ambient occlusion: 8 samples instead of 12; the blur reads the occlusion and the depth from one texture */
  aoLite: boolean;
  /** the last pass's upscale (Retina at 1.5×): five Catmull-Rom taps instead of nine (the corners' weights are ~2 %) */
  upscaleLite: boolean;
  /** the ground: a layer that cannot show at a pixel (its best score below the blend's reach) is not sampled there —
   *  the same pixels, fewer texture taps (render/terrainMesh.ts) */
  groundSkip: boolean;
  /** crowds: the closest model for at most CLOSE_BUDGET ants on screen (the nearest; the rest at the middle model,
   *  cross-faded), and on a Retina screen at 1.5× the detail picked by the pixels drawn (render/ants/antRenderer.ts) */
  crowdLod: boolean;
}

export const V8_NAMES: Array<keyof V8Changes> = ['saiyHair', 'dofHalf', 'aoLite', 'upscaleLite', 'groundSkip', 'crowdLod'];

/** what each change is, for the benchmark's report and the review page */
export const V8_LABELS: Record<keyof V8Changes, string> = {
  saiyHair: 'Saiy-Ant locks without strands (middle distance)',
  dofHalf: 'depth of field at half resolution',
  aoLite: 'ambient occlusion, lighter',
  upscaleLite: 'upscale with 5 taps',
  groundSkip: 'ground: hidden layers not sampled',
  crowdLod: 'close-detail budget for crowds',
};

function read(): V8Changes {
  const on: V8Changes = { saiyHair: true, dofHalf: true, aoLite: true, upscaleLite: true, groundSkip: true, crowdLod: true };
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '');
    if (q.get('v8') === '0') {
      for (const k of V8_NAMES) on[k] = false;
      for (const k of (q.get('v8on') ?? '').split(',')) if (k in on) on[k as keyof V8Changes] = true;
    }
    for (const k of (q.get('v8off') ?? '').split(',')) if (k in on) on[k as keyof V8Changes] = false;
  } catch {
    /* no page (tests, the worker): every change on */
  }
  return on;
}

/** the switches in force (read once from the page's address; the benchmark flips some for its steps) */
export const V8: V8Changes = read();

/** the graphics preset's say (render/view.ts setQuality): Ultra draws everything at its full cost */
export const gfxNow = { full: false };

/**
 * A lighter-effect change in force now: its switch, and not Ultra (Ultra keeps the full-cost depth of field, ambient
 * occlusion and close models; the Saiy-Ants' hair and the ground's skip are the same at every preset — the first is
 * built once, the second changes no pixel).
 */
export function lite(k: 'aoLite' | 'dofHalf' | 'upscaleLite' | 'crowdLod'): boolean {
  return V8[k] && !gfxNow.full;
}
