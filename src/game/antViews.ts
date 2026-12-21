import { climbSeconds } from '../sim/trees';
import { BALANCE, ECITON, NASUTE, SICKLE, TERMANT } from '../sim/balance';
import { isTermant } from '../sim/termants';
import { AntView } from '../render/ants/antRenderer';
import { Ant, AS, Brood, Carry, Food, POSE, SURFACE } from '../sim/types';
import { casteOf } from '../sim/species';
import { AnimState, Carry as TCarry, LUNGE_SEC, LUNGE_SNAP } from '../render/termite/rig';
import { WORKER_VARIANT_SCALE } from '../render/termite/castes';
import { NASUTE_ANT_PATH } from '../render/ants/nasuteMorphs';
import { victimStruggle } from '../render/termite/material';
import { bodyHook } from '../sim/slots';
import { LUNGE_TICKS, isSickle, sickleRampFraction } from '../sim/sickleJaws';
import { ATTACK_CONTACT, execHeld } from '../render/ants/attackPoses';
import { CASTE_FX } from '../sim/casteAbilities';
import { finisherOn } from '../sim/combat';
import { queenBody, rampFraction } from '../sim/termites';
import { World } from '../sim/world';
import { antClear, antCrouch, antHeights, antNeed, creatureClear, creatureHeights, zoneAt } from '../sim/underpass';

/** Surface holes of every area (rebuilt once per sim tick) for the scurry-in fade. */
let holeTick = -1;
let holeWorld: World | null = null;
const holes: number[] = [];
function surfaceHoles(w: World): number[] {
  if (holeTick === w.s.tick && holeWorld === w) return holes;
  holeTick = w.s.tick;
  holeWorld = w;
  holes.length = 0;
  for (const space of w.undergroundSpaces()) for (const e of w.entrancesOf(space)) holes.push(e.sx, e.sy);
  return holes;
}

/**
 * Termite glue on targets (render only, derived from sim state once per tick):
 * a nasute's stream coats its target more thickly as its ramp climbs; a
 * major's glue burst coats it fully for the hold.
 */
let glueTick = -1;
let glueWorld: World | null = null;
const glueOnTarget = new Map<number, number>();
function glueOf(w: World, a: Ant): number {
  if (glueTick !== w.s.tick || glueWorld !== w) {
    glueTick = w.s.tick;
    glueWorld = w;
    glueOnTarget.clear();
    for (const o of w.s.ants) {
      if (!(o.fire && o.fire > 0) || o.tk !== 3 || !o.tgt) continue;
      const g = 0.25 + 0.75 * rampFraction(o);
      if (g > (glueOnTarget.get(o.tgt) ?? 0)) glueOnTarget.set(o.tgt, g);
    }
  }
  const rooted = (a.root ?? 0) > w.s.tick ? 1 : 0;
  // a Termant soldier's glue burst: a lighter coat that wears off with the slow
  const tg = (a.glueT ?? 0) > w.s.tick ? 0.75 : 0;
  return Math.max(rooted, tg, glueOnTarget.get(a.id) ?? 0);
}

/**
 * Melee attack animation (render only): the phase of each biting unit's
 * attack cycle, read from its bite cooldown, and which of the three attacks
 * plays this cycle (render/ants/attackPoses.ts). The cooldown is reset to
 * the next gap on the tick the bite lands, so the gap is known from that jump
 * and the jaws close (`ATTACK_CONTACT`) exactly on the damage tick.
 */
interface AtkRec {
  cd: number;
  gap: number;
  q: number;
  n: number;
  v: number;
  seen: number;
  /** army ants: this cycle's bite stings (decided at the cycle's start, from the sim's bite count) */
  st?: boolean;
}
const atkRecs = new Map<number, AtkRec>();
let atkPrune = 0;
function meleeOf(w: World, a: Ant, L: number): boolean {
  if (a.state === AS.Grapple) return true;
  const cd = casteOf(a.caste);
  // riding a creature: biting it all the while (nasutes fire their glue instead)
  if (a.state === AS.Climb) return a.ridePh === 2 && cd.acid?.kind !== 'ramp';
  if (cd.termite === 'king') return a.pose === POSE.ALARM && a.v === 0;
  if (a.state !== AS.Attack || !a.tgt || cd.acid?.kind === 'ramp') return false;
  const t = a.tk === 3 ? w.antById.get(a.tgt) : a.tk === 4 ? w.creatureById.get(a.tgt) : undefined;
  if (!t) return false;
  const r = 'caste' in t ? casteOf(t.caste).length * 0.45 : t.scale * 0.45;
  // pressing in behind the fighters for a place (combat.ts waitForSlot): snapping too, out to the back of the crowd
  return Math.hypot(t.x - a.x, t.y - a.y) <= r + L * (pressingIn(a) ? 3 : 0.6);
}
/** Pressing in for a place on its foe (every slot taken): it snaps at the air, trying to get at it (user 2026-11-01). */
function pressingIn(a: Ant): boolean {
  return a.state === AS.Attack && (a.waitT ?? 0) > 0;
}
/**
 * Caste abilities (sim/casteAbilities.ts), render: the leafcutter major's taunt display and the army-ant soldier's
 * rage pulse play as an attack cycle of their own (the sim's timers give the phase); ants fighting in a rage aura flush
 * red, deeper as it grows, pulsing at the cap (EotU's glow at +45 %).
 */
const EXH = { lift: 0, pitch: 0, roll: 0, headYaw: 0 };

function casteFx(w: World, a: Ant, out: AntView): void {
  out.special = 0;
  out.rageGlow = 0;
  if (a.state === AS.Dead) return;
  if ((a.tauntFx ?? 0) > 0) {
    out.special = 1;
    out.atk = Math.min(0.999, 1 - a.tauntFx! / CASTE_FX.tauntPose);
    out.atkGap = CASTE_FX.tauntPose;
    out.atkSide = 1;
    out.atkSeq = true;
  } else if (casteOf(a.caste).snap && a.state === AS.Grapple && a.gKind === 3) {
    // hell ants (user rating 2026-11-02): a foe at a quarter of its health — this attack is the finisher, the jaws
    // reaching round its neck (the sim takes the head off on the bite: combat.ts executeAnt)
    const o = w.antById.get(a.gId);
    if (o && finisherOn(w, o)) out.special = 3;
  } else if (a.state === AS.Hold && a.exec) {
    // …and then (user note 2026-11-02 12:39) the foe lifted into the air by its neck, shaken, the head cut off when
    // the hold runs out (hellAnts.ts): the hold's progress as an attack phase 0..0.95
    const L = BALANCE.snap.finisherLift;
    out.special = 4;
    out.atk = 0.95 * Math.min(1, Math.max(0, 1 - (a.holdT ?? 0) / L));
    out.atkGap = L / 0.95;
    out.atkVar = 0;
    out.atkSide = a.id & 1 ? 1 : -1;
    out.atkN = 0;
  } else if ((a.rageFx ?? 0) > 0) {
    out.special = 2;
    out.atk = Math.min(0.999, 1 - a.rageFx! / CASTE_FX.ragePulse);
    out.atkGap = CASTE_FX.ragePulse;
    out.atkSide = a.id & 1 ? 1 : -1;
    out.atkSeq = true;
  }
  if (w.s.tick - (a.rageTick ?? -9) <= 1 && (a.rageAura ?? 0) > 0) {
    const R = BALANCE.casteAbility.rage;
    const k = Math.min(1, a.rageAura! / (R.maxStacks * R.dmgPerStack));
    out.rageGlow = k >= 0.999 ? 0.75 + 0.2 * Math.sin(w.time * 7 + a.id) : 0.15 + 0.4 * k;
  }
}

function meleeAttack(w: World, a: Ant, out: AntView): void {
  const cd = casteOf(a.caste);
  out.atk = undefined;
  if (a.state === AS.Dead || !meleeOf(w, a, cd.length)) return;
  let r = atkRecs.get(a.id);
  if (!r) {
    r = { cd: a.cd, gap: cd.attackInterval, q: 0, n: 0, v: a.id % 3, seen: w.s.tick };
    atkRecs.set(a.id, r);
  }
  let p: number;
  if (pressingIn(a)) {
    // no bite lands: it snaps on a rhythm of its own (by its id), a little quicker than its bites
    r.gap = Math.max(0.15, cd.attackInterval * (0.65 + 0.3 * ((a.id * 0.618034) % 1)));
    p = (w.time / r.gap + a.id * 0.37) % 1;
  } else {
    if (a.cd > r.cd + 1e-6) r.gap = Math.max(0.15, a.cd); // the bite just landed: the new gap
    p = Math.min(1, Math.max(0, 1 - a.cd / r.gap));
  }
  r.cd = a.cd;
  r.seen = w.s.tick;
  const q = (p + ATTACK_CONTACT) % 1;
  if (q < r.q - 0.5) {
    // a new cycle: the next of the three attacks (never the same twice running; half the ants go round the other way),
    // and the side clamp switches sides
    r.n++;
    r.v = (r.v + (a.id & 1 ? 1 : 2)) % 3;
    // army ants sting every n-th bite (user 2026-10-31): the coming bite is a sting when the count says so
    const ev = cd.sting?.every;
    r.st = !!ev && ((a.stingN ?? 0) + 1) % ev === 0;
  }
  r.q = q;
  out.atk = q;
  out.atkVar = r.v;
  out.atkSide = r.n & 1 ? 1 : -1;
  out.atkGap = r.gap;
  out.atkN = r.n;
  out.atkSeq = true;
  out.stingNext = r.st;
  if (++atkPrune > 4000) {
    atkPrune = 0;
    for (const [id, x] of atkRecs) if (w.s.tick - x.seen > 200) atkRecs.delete(id);
  }
}

/**
 * Translate simulation ants (and ant corpses) into render views with
 * behaviour-driven animation hints: antennae low when trail-following,
 * raised and frantic when alarmed, mandibles open to bite/carry, etc.
 */
export function antToView(w: World, a: Ant, out: AntView, space: number, selected: number): AntView {
  const cd = casteOf(a.caste);
  out.id = a.id;
  out.morph = cd.morph;
  out.space = space;
  out.x = a.x;
  out.y = a.y;
  out.px = a.px;
  out.py = a.py;
  out.heading = a.h;
  out.pheading = a.ph;
  out.dead = a.state === AS.Dead;
  out.carrying = a.carry !== Carry.None && a.carry !== Carry.Soil;
  out.crop = a.state === AS.Dead ? 0 : Math.max(0, (a.crop - 0.3) / 0.7);
  out.sizeVar = a.sizeVar;
  out.scale = (cd.scale ?? 1) * BALANCE.levelSize[Math.max(0, Math.min(2, (a.level || 1) - 1))];
  // newly hatched: a brief settle (grows into place with a little overshoot)
  if (a.age < 0.7) {
    const k = a.age / 0.7;
    out.scale *= 0.55 + 0.45 * k + Math.sin(k * Math.PI) * 0.12;
  }
  out.colorVar = a.colorVar;
  out.lift = a.state === AS.Flung ? a.fz : 0;
  out.crouch = 0;
  // on a tree trunk (sim/trees.ts): the view marks the trunk and the progress; the game's trunk mount
  // (game/trunkMount.ts) draws it on the bark, walking parallel to the trunk — up head first, down head first too,
  // as ants do — in the ground view at its climb point, and in the trees view coming over the trunk top's rim
  out.trunk = 0;
  if (a.trunkT && a.trunkT > 0 && w.s.trees) {
    const tx = a.trunkX ?? a.x;
    const ty = a.trunkY ?? a.y;
    let bi = -1;
    let bd = Infinity;
    const ts = w.s.trees.trunks;
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i];
      const d = (t.x - tx) * (t.x - tx) + (t.y - ty) * (t.y - ty);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    if (bi >= 0) {
      const t = ts[bi];
      // (the climb's share done: its time is its trunk's height to the crotch, trees v2)
      const k = Math.max(0, 1 - a.trunkT / climbSeconds(w, t));
      const ang = Math.atan2(ty - t.y, tx - t.x);
      out.trunk = bi + 1;
      out.trunkK = a.trunkUp ? k : 1 - k;
      out.trunkUp = a.trunkUp ? 1 : 0;
      out.trunkA = ang;
      // (the sim's spot for culling and selection: on the bark just outside the trunk at the climb point)
      out.x = out.px = t.x + Math.cos(ang) * (t.r + 1.5);
      out.y = out.py = t.y + Math.sin(ang) * (t.r + 1.5);
      out.heading = out.pheading = ang + Math.PI;
    }
    out.lift = 0;
  }
  // animation pass: a drop in hit points starts a hit reaction; a thrown ant tumbles (not one held in antlers)
  out.hp = a.hp;
  out.cause = a.state === AS.Dead ? (a.lastHit ?? 0) : 0;
  out.dry = 0;
  out.flung = a.state === AS.Flung && !a.gripCr;
  // held in antlers: drawn in the animated jaws (render-only; the sim's position is the fallback)
  out.heldCr = a.state === AS.Flung && a.gripCr ? a.gripCr : 0;
  // Scurry fade at entrances: on the surface an ant shrinks and sinks as it
  // reaches a hole (and grows out of it when it emerges); underground it
  // grows in from the top of the ramp just after coming down.
  if (a.state !== AS.Dead && a.state !== AS.Flung) {
    if (a.space === SURFACE) {
      const hs = surfaceHoles(w);
      const R = 4 + cd.length * 0.5;
      for (let i = 0; i < hs.length; i += 2) {
        const d2 = (hs[i] - a.x) ** 2 + (hs[i + 1] - a.y) ** 2;
        if (d2 > R * R) continue;
        const k = Math.sqrt(d2) / R;
        out.scale *= 0.45 + 0.55 * k;
        out.lift -= (1 - k) * cd.length * 0.35;
        break;
      }
    } else if ((a.entT ?? 9) < 0.45) {
      const k = (a.entT ?? 9) / 0.45;
      out.scale *= 0.5 + 0.5 * k;
    }
  }
  out.roll = a.stun > 0 ? Math.sin(w.time * 18 + a.id) * 0.25 : 0;
  out.pitch = 0;
  out.front = 0;
  out.pivX = 0;
  out.selected = a.id === selected;
  out.pose = a.pose;
  // (user 2026-11-01 head bug: heads face straight ahead unless an animation turns them) the head turns to a nestmate
  // only while the two stop to antennate — `look` used to stay set after the meeting, so the head stayed turned
  out.headYaw = a.pause > 0 ? a.look * 0.6 : 0;
  out.headPitch = 0;
  out.gaster = 0;
  out.mandible = 0;
  out.antennaPitch = 0;
  out.antennaActivity = 0.3;
  switch (a.state) {
    case AS.FollowTrail:
    case AS.Return:
      out.antennaPitch = -0.7; // antennae low, tracking the trail
      out.antennaActivity = 0.55;
      break;
    case AS.Scout:
    case AS.Wander:
      out.antennaPitch = -0.2;
      out.antennaActivity = a.pause > 0 ? 0.95 : 0.6;
      break;
    case AS.Climb:
      // up the leg, on the back, down again: antennae busy, jaws ready
      out.mandible = a.ridePh === 2 ? 0.25 + Math.max(0, Math.sin(w.time * 14 + a.id)) * 0.5 : 0.6;
      out.antennaPitch = a.ridePh === 2 ? 0.6 : 0.2;
      out.antennaActivity = 1;
      out.gaster = cd.sting && a.ridePh === 2 ? -0.4 : 0.2;
      out.headPitch = a.ridePh === 2 ? -0.25 : -0.1;
      break;
    case AS.Attack:
    case AS.Grapple:
      out.mandible = a.state === AS.Grapple ? 0.25 + Math.max(0, Math.sin(w.time * 14 + a.id)) * 0.5 : 0.95;
      out.antennaPitch = 0.6;
      out.antennaActivity = 1;
      // (leafcutters bite only, user 2026-12-20: the gaster stays level, nothing that reads as a sting)
      out.gaster = cd.sting ? -0.4 : cd.species === 'atta' ? 0.1 : 0.35;
      out.headPitch = -0.15;
      break;
    case AS.Spray: {
      if (cd.blast) break; // the Saiy-Ant Blaster: blastPose, below
      // (user rating F6, round 2: the Rapid Sprayer holds its rear between shots while it keeps firing)
      const held = cd.acid?.kind === 'rapid' && w.time - (rapidShot.get(a.id) ?? -9) < 1;
      if (cd.acid?.kind === 'rapid') rapidShot.set(a.id, w.time);
      sprayPose(out, cd.acid?.kind, a.st, cd.length, held);
      break;
    }
    case AS.Dig:
      out.mandible = 0.4 + Math.max(0, Math.sin(w.time * 16 + a.id)) * 0.55;
      out.headPitch = -0.4;
      out.antennaPitch = -0.4;
      break;
    case AS.Collect:
    case AS.CutLeaf:
      // (overnight spec 3.1) hind legs anchored on the leaf edge, the body swinging in an arc as the jaws cut a
      // semicircle; a fine vibration in the jaws while cutting
      out.mandible = 0.3 + Math.max(0, Math.sin(w.time * 12 + a.id)) * 0.6 + Math.sin(w.time * 70 + a.id) * 0.05;
      out.headPitch = -0.3;
      out.headYaw = Math.sin(w.time * 0.9 + a.id) * 0.45;
      out.roll = Math.sin(w.time * 0.9 + a.id) * 0.06;
      break;
    case AS.Troph:
      // (user rating L6: garden ants don't need the trophallaxis pose — they just stand and antennate)
      if (cd.species === 'lasius') break;
      // (overnight spec 3.4) face to face, mouthparts touching: the jaws parted, the head nodding gently as
      // the drop passes, antennae stroking the partner's head
      out.mandible = 0.55;
      out.headPitch = 0.1 + Math.sin(w.time * 3.1 + a.id) * 0.05;
      out.antennaPitch = 0.25;
      out.antennaActivity = 1;
      break;
    case AS.FeedLarva:
      out.mandible = 0.4;
      out.headPitch = -0.35;
      break;
    case AS.TendAphids:
      // (overnight spec 3.4) drumming on the aphid with the antennae (fast: see armyAnt's waveMul), head low
      out.antennaPitch = -0.35;
      out.antennaActivity = 1;
      out.headPitch = -0.2;
      break;
  }
  if (out.carrying) out.mandible = Math.max(out.mandible, 0.35);
  if (a.alarm > 0.5 && a.state !== AS.Grapple && a.state !== AS.Spray) {
    out.mandible = Math.max(out.mandible, 0.8);
    out.antennaPitch = 0.7;
    out.antennaActivity = 1;
    // fire ants flag the gaster high in alarm, the sting out (spec 04 threat display; user rating A11), not mid-attack
    const flag = cd.sting && cd.morph.startsWith('fire_') && a.state !== AS.Attack;
    // leafcutters (user 2026-12-20: "only melee bite attacks and normal walking animations without stingers"): jaws
    // open and antennae up, but no threat display — the alarm pose lifts the body, waves the gaster and slides a
    // sting out, which they don't have
    if (cd.species !== 'atta') {
      out.gaster = Math.max(out.gaster, flag ? 1.15 : cd.sting ? 0.2 : 0.45);
      if (out.pose === POSE.NONE) out.pose = POSE.ALARM;
    }
  }
  // (the sim sets the alarm pose too, in fights, floods and climbs: leafcutters walk and stand normally instead)
  if (out.pose === POSE.ALARM && cd.species === 'atta') out.pose = POSE.NONE;
  if (a.pose === POSE.STING) out.gaster = -0.9;
  // a Rapid Sprayer between its shots (back in the attack state for a moment): still reared up, aiming
  if (cd.acid?.kind === 'rapid' && a.state === AS.Attack && a.v < cd.speed * 0.2 && w.time - (rapidShot.get(a.id) ?? -9) < 1) sprayPose(out, 'rapid', 1, cd.length, true);
  out.mouthGlow = 0;
  out.brace = 0;
  if (cd.blast) blastPose(w, a, out, cd.length);
  armyAnt(w, a, out);
  out.glue = a.state === AS.Dead ? 0 : glueOf(w, a);
  // on a creature (climbing.ts): the renderer puts it on the animated leg or back
  const up = a.state === AS.Climb && (a.ridePh ?? 0) >= 1;
  out.rideCr = up ? a.rideId : 0;
  out.ridePh = up ? a.ridePh : 0;
  out.rideRail = a.rideRail ?? 0;
  out.rideSlot = a.rideSlot ?? 0;
  out.rideT = a.rideT ?? 0;
  meleeAttack(w, a, out);
  casteFx(w, a, out);
  speciesExtras(w, a, out);
  termantLook(w, a, out);
  underPosture(w, a, out);
  return out;
}

const UCLR = [0, 0, 0];
/**
 * Combat v2.2 (spec §5, handed to the realism branch; user 2026-11-01 "make sure the models also work with the combat
 * rework"): an ant standing under a taller unit keeps lower where the room above it is close — antennae swept down and
 * back, head lowered (not mid-bite), jaws shut — so nothing pokes into the belly over it — and crouched as low as it
 * needs (`crouch`). Render only: the sim's fit test (sim/underpass.ts) counts it crouched, with a 10 % margin.
 */
function underPosture(w: World, a: Ant, out: AntView): void {
  const u = a.udr ?? 0;
  if (!u || a.state === AS.Dead) return;
  let clear: number;
  if (u > 0) {
    const b = w.antById.get(u);
    if (!b) return;
    antClear(b, UCLR);
    clear = UCLR[zoneAt(antHeights(b.caste), casteOf(b.caste).length, b.x, b.y, b.h, a.x, a.y)];
  } else {
    const cr = w.creatureById.get(-u);
    if (!cr) return;
    creatureClear(cr, UCLR);
    clear = UCLR[zoneAt(creatureHeights(cr.kind), cr.scale, cr.x, cr.y, cr.h, a.x, a.y)];
  }
  const need = antNeed(a);
  // (user 2026-11-01: workers and other ants walk and fight under majors) crouched: legs bent, the body lowered as far
  // as the room over it needs (the sim counts it crouched)
  out.crouch = antCrouch(a, clear);
  // 0 with a quarter of its height to spare, 1 when it only just fits
  const tight = Math.max(0, Math.min(1, 1 - (clear - need) / (need * 0.25)));
  if (tight <= 0) return;
  out.antennaPitch = Math.min(out.antennaPitch, -0.9 * tight);
  out.antennaActivity = Math.min(out.antennaActivity, 1 - 0.6 * tight);
  if (a.state !== AS.Attack && a.state !== AS.Grapple) {
    out.headPitch = Math.min(out.headPitch, -0.3 * tight);
    out.mandible = Math.min(out.mandible, 0.3 * (1 - tight));
  }
}

/** Termants (render only): ants of a stolen caste carry a faint amber tint (the team ring is drawn as for every unit). */
function termantLook(w: World, a: Ant, out: AntView): void {
  out.tint = 0;
  const c = w.colony(a.colony);
  if (isTermant(c) && casteOf(a.caste).species !== 'termant') out.tint = 1;
}

/**
 * Army ants (render only, from sim state): antennae always sweeping; the queen's physogastric gaster (a fixed
 * `queenSwell`: no phase cycle); a porter's load under the body (porter pose); a Soldier at its trail post rears up
 * with the mandibles open (guard pose); bridge links and pothole plugs.
 */
/**
 * Spraying formic acid (render only, from the sim's state time `st`): the gaster curls forward between the legs.
 * (overnight spec 3.3) It curls through the wind-up (combat.ts sprayUpdate's `wind`, by kind) and kicks back at the
 * shot: the Mortar rears and its legs soak up a big recoil after the lob; the Rapid Sprayer's spurts are quick small
 * pulses. Shared with the animation lab's `spray` clip.
 */
/** Render only: when each Rapid Sprayer last fired (sim time): it holds its rear between shots. */
const rapidShot = new Map<number, number>();

export function sprayPose(out: Pick<AntView, 'gaster' | 'pitch' | 'lift' | 'mandible' | 'antennaPitch' | 'front' | 'pivX'>, kind: string | undefined, st: number, len: number, hold = false): void {
  const wind = kind === 'rapid' ? 0.05 : kind === 'lob' ? 0.5 : 0.45;
  // `hold`: already reared (a Rapid Sprayer firing again): no wind-up from the ground
  const c = hold ? 1 : Math.min(1, st / wind);
  const curl = c * c * (3 - 2 * c);
  const after = st - wind;
  const kick = after > 0 ? Math.exp(-after * (kind === 'rapid' ? 40 : 9)) * Math.min(1, after * 60) : 0;
  // (user rating F6: rear up as EotU's sprayers do — the body tilted well up over the hind legs, the fore legs lifted
  // off the ground, the gaster curled forward under it to aim; the renderer keeps the gaster tip off the ground)
  out.gaster = -1.1 - 1.3 * curl + kick * (kind === 'lob' ? 0.55 : 0.25);
  out.pitch = (kind === 'rapid' ? 0.34 : 0.42) * curl + kick * (kind === 'lob' ? 0.12 : 0.04);
  out.pivX = -0.28;
  // (round 2: the fore feet stay on the ground — the legs reach down to them)
  out.front = 0;
  out.lift = Math.max(out.lift, kick * len * (kind === 'lob' ? 0.03 : 0.01));
  out.mandible = 0.6;
  out.antennaPitch = 0.4;
}

/** Render only: each Blaster's last-seen shot cooldown and when it last fired (sim time), for the shot flash and recoil. */
const blastRecs = new Map<number, { cd2: number; at: number; seen: number }>();
let blastPrune = 0;

/**
 * The Saiy-Ant Blaster (spec 09 §3, render only, from the sim's state): faint white-blue in the mouth at rest; aiming,
 * the head turns to the target and the jaws part wide while the glow builds (the wind-up, `BALANCE.blaster.windup`);
 * the shot flashes and kicks the head and the front of the body back, the planted legs soak it up; braced for the beam —
 * feet planted wide, body low, head steady on the line, the whole ant trembling — the mouth blazing. Heads face straight
 * ahead the rest of the time (user 2026-11-01). The glow is gold in the gold form (the shader mixes by the gold level).
 */
function blastPose(w: World, a: Ant, out: AntView, len: number): void {
  if (a.state === AS.Dead) return;
  const B = BALANCE.blaster;
  let r = blastRecs.get(a.id);
  if (!r) blastRecs.set(a.id, (r = { cd2: a.cd2, at: -9, seen: w.s.tick }));
  if (a.cd2 > r.cd2 + 0.05) r.at = w.time; // the cooldown jumped: it just fired
  r.cd2 = a.cd2;
  r.seen = w.s.tick;
  if (++blastPrune > 4000) {
    blastPrune = 0;
    for (const [id, x] of blastRecs) if (w.s.tick - x.seen > 200) blastRecs.delete(id);
  }
  const o = a.tk === 3 ? w.antById.get(a.tgt) : a.tk === 4 ? w.creatureById.get(a.tgt) : undefined;
  let aim = 0;
  if (o) {
    const d = Math.atan2(o.y - a.y, o.x - a.x) - a.h;
    aim = Math.max(-0.55, Math.min(0.55, Math.atan2(Math.sin(d), Math.cos(d))));
  }
  const beamOn = (a.beamT ?? 0) > 0;
  const spray = a.state === AS.Spray && !beamOn;
  const holding = a.state === AS.Attack && a.v < casteOf(a.caste).speed * 0.25 && a.tk >= 3 && a.tk <= 4;
  blasterPose(out, {
    t: w.time + a.id * 0.37,
    len,
    phase: beamOn ? 'beam' : spray ? 'windup' : holding ? 'hold' : 'rest',
    st: a.st,
    beamAge: beamOn ? B.beamTime - a.beamT! : 0,
    since: w.time - r.at,
    aim,
    // the fifth gold shot is the beam: it charges harder
    beamNext: spray && (a.surgeT ?? 0) > 0 && (a.shotN ?? 0) + 1 >= B.beamEvery && a.st < B.windup,
  });
}

/**
 * The Blaster's pose from its phase (shared with the animation lab's `blast` clip): `st` the wind-up's time, `beamAge`
 * the beam's, `since` the time since the last shot (the recoil), `aim` the head's turn to the target (rad).
 */
export function blasterPose(out: Pick<AntView, 'mouthGlow' | 'brace' | 'crouch' | 'headYaw' | 'headPitch' | 'mandible' | 'gaster' | 'antennaPitch' | 'antennaActivity' | 'roll' | 'pitch' | 'pivX' | 'pose'>, p: { t: number; len: number; phase: 'rest' | 'windup' | 'hold' | 'beam'; st: number; beamAge: number; since: number; aim: number; beamNext: boolean }): void {
  const B = BALANCE.blaster;
  out.mouthGlow = 0.12 + 0.04 * Math.sin(p.t * 2.3);
  if (p.phase === 'beam') {
    // braced: feet wide, body low and steady on the line, the jaws wide open, a fine tremble through the whole body
    const k = Math.min(1, p.beamAge / 0.25);
    out.brace = 0.75 * k;
    out.crouch = Math.max(out.crouch ?? 0, p.len * 0.07 * k);
    out.headYaw = 0;
    out.headPitch = 0.04;
    out.mandible = 1;
    out.gaster = 0.15;
    out.antennaPitch = -0.35;
    out.antennaActivity = 0.2;
    out.roll = Math.sin(p.t * 53) * 0.022 * k;
    out.pitch = Math.sin(p.t * 41 + 1.3) * 0.012 * k;
    out.mouthGlow = 0.92 + 0.08 * Math.sin(p.t * 31);
    out.pose = POSE.NONE;
    return;
  }
  const kick = p.since >= 0 && p.since < 0.6 ? Math.exp(-p.since * 13) * Math.min(1, p.since * 60 + 0.2) : 0;
  if (p.phase === 'windup') {
    const c = Math.min(1, p.st / B.windup);
    const e = c * c * (3 - 2 * c);
    out.headYaw = p.aim * (1 - 0.3 * kick);
    out.headPitch = 0.06 * e + 0.22 * kick;
    out.mandible = 0.3 + 0.7 * e;
    out.antennaPitch = 0.1 - 0.5 * e;
    out.antennaActivity = 0.4;
    out.gaster = 0.1 + 0.1 * e;
    out.pitch = 0.06 * kick;
    out.pivX = -0.3;
    out.mouthGlow = Math.max(0.1, p.beamNext ? 0.25 + 0.75 * e : 0.15 + 0.6 * e, kick);
    out.pose = POSE.NONE;
    return;
  }
  if (p.phase === 'hold') {
    // holding its range between shots: the head stays on the target, the jaws a little open, the glow simmering
    out.headYaw = p.aim * (1 - 0.3 * kick);
    out.headPitch = 0.22 * kick;
    out.mandible = Math.max(0.35, kick);
    out.antennaPitch = -0.1;
    out.pitch = 0.06 * kick;
    out.pivX = -0.3;
    out.mouthGlow = Math.max(0.18, kick);
  }
}

function armyAnt(w: World, a: Ant, out: AntView): void {
  // (overnight spec 3.4: the antennae drum on the aphid — fast)
  out.waveMul = a.state === AS.TendAphids ? 2.6 : undefined;
  out.carryUnder = undefined;
  const cd = casteOf(a.caste);
  if (cd.species !== 'eciton') return;
  out.waveMul = 1.6;
  if (a.state === AS.Dead) return;
  if (cd.role === 'queen') out.crop = ECITON.queenSwell;
  if (out.carrying && cd.porter) {
    out.carryUnder = true;
    if (out.pose === POSE.NONE || out.pose === POSE.CARRY) out.pose = POSE.PORTER;
  }
  if (a.pose === POSE.GUARD) {
    out.headPitch = 0.4;
    out.mandible = 0.9;
    out.antennaPitch = 0.5;
    out.antennaActivity = 1;
  } else if (a.state === AS.Raid) {
    out.antennaPitch = -0.3;
    out.antennaActivity = 0.9;
  }
  // a living bridge lies on the water (the ground under it is the puddle's bed); ants crossing walk on top of it
  const onBridge = a.state === AS.Bridge || (a.xing ?? 0) !== 0;
  if (onBridge && a.space === SURFACE) {
    const t = w.terrain;
    out.lift = Math.max(out.lift, t.waterAt(a.x, a.y) - t.walkHeight(a.x, a.y) + ((a.xing ?? 0) !== 0 ? cd.length * 0.12 : 0));
  }
  if (a.state === AS.Bridge || a.state === AS.Plug) {
    out.antennaActivity = 0.2;
    out.mandible = 0.5;
    out.headPitch = a.state === AS.Plug ? -0.2 : 0;
  }
}

/** Render hints for the new species: termite animation states, the Saiy-Ant gold, prey in a hell ant's jaws. */
function speciesExtras(w: World, a: Ant, out: AntView): void {
  const cd = casteOf(a.caste);
  out.gold = undefined;
  out.tState = undefined;
  out.firing = false;
  out.aimX = out.aimY = undefined;
  if (cd.surge) {
    const S = BALANCE.surge;
    const t = a.surgeT ?? 0;
    const dur = a.level >= 3 ? S.durationL3 : S.duration;
    if (t > 0) {
      // ripple in from the head (with a small overshoot), out from the gaster
      out.gold = t > dur - S.rampIn ? Math.min(1, ((dur - t) / S.rampIn) * 1.08) : t < S.rampOut ? t / S.rampOut : 1;
      out.goldDir = t < S.rampOut ? -1 : 1;
      out.exhausted = 0;
      if (dur - t < 0.25) out.roll += Math.sin(w.time * 40 + a.id) * 0.08; // the shiver as the ripple passes
      out.antennaPitch -= 0.3;
      // (model redo, claude/realism/10-spec §2) the stretch as the gold comes on: the head thrown up, the gaster lifted,
      // overshooting and settling with the ripple
      if (t > dur - S.rampIn) {
        const k = Math.min(1, (dur - t) / S.rampIn);
        const st = Math.sin(Math.PI * k) * (1 + 0.25 * Math.sin(Math.PI * 2 * k));
        out.headPitch += 0.32 * st;
        out.gaster += 0.35 * st;
        out.antennaPitch += 0.5 * st;
      }
    } else {
      const cdn = a.level >= 2 ? S.cooldownL2 : S.cooldown;
      out.gold = 0;
      out.exhausted = (a.surgeCd ?? 0) > 0 ? Math.min(1, (a.surgeCd ?? 0) / cdn) : 0;
      out.antennaPitch -= out.exhausted * 0.5;
    }
  }
  out.snap = false;
  out.held = 0;
  out.neckBy = 0;
  out.acid = 0;
  out.aimZ = undefined;
  out.holding = false;
  const holder = a.heldBy ? w.antById.get(a.heldBy) : undefined;
  if (holder && isSickle(holder)) {
    // hooked in a sickle-jaw's mandibles: held level, struggling (legs flailing, body twisting), acid building up
    const k = sickleRampFraction(holder);
    out.acid = a.state === AS.Dead ? 0 : 0.1 + 0.9 * k;
    out.held = a.state === AS.Dead ? 0 : 0.35 + 0.65 * Math.max(0, Math.min(1, a.hp / Math.max(1, a.maxHp)));
    if ((!cd.termite || NASUTE_ANT_PATH.has(cd.morph)) && a.state !== AS.Dead) {
      const sv = victimStruggle(w.time, (holder.id * 0.37) % 1, out.held);
      out.roll = sv.roll;
      out.pitch = sv.pitch;
      out.headYaw = sv.yaw * 2;
      out.lift = Math.max(out.lift, sv.lift * cd.length * 0.3);
      out.mandible = Math.max(out.mandible, sv.mandible + 0.3);
      out.antennaActivity = 1;
      out.pose = POSE.GRAPPLE;
    }
  } else if (holder?.exec && a.state !== AS.Dead) {
    // the finisher (user note 2026-11-02 12:39): held up by the neck in the hell ant's jaws, kicking and twisting
    const k = 1 - Math.max(0, holder.holdT ?? 0) / BALANCE.snap.finisherLift;
    execHeld(k, casteOf(holder.caste).length, cd.length, w.time, (a.id * 0.37) % 1, EXH);
    out.lift = Math.max(out.lift, EXH.lift);
    out.pitch = EXH.pitch;
    out.roll = EXH.roll;
    out.headYaw = EXH.headYaw;
    out.mandible = Math.max(out.mandible, 0.7);
    out.antennaActivity = 1;
    out.pose = POSE.GRAPPLE;
    out.neckBy = holder.id;
  } else if (a.heldBy) {
    // pinned in a hell ant's jaws: lifted off the ground at the socket, hanging nose-down, legs flailing
    const h = w.antById.get(a.heldBy);
    out.lift = Math.max(out.lift, (h ? casteOf(h.caste).length : cd.length) * 0.35);
    if (a.state !== AS.Dead) {
      out.roll = Math.sin(w.time * 20 + a.id) * 0.35;
      out.pose = POSE.GRAPPLE;
    }
    out.pitch = -0.6;
  }
  if (cd.snap) hellPosture(a, out, cd.length);
  if (!cd.termite) return;
  // ---- termites (model kit animation states)
  out.variant = a.variant;
  out.tan = 1;
  out.tCarry = a.carry === Carry.Brood ? TCarry.EGG : a.carry !== Carry.None && a.carry !== Carry.Soil ? (w.foodById.get(a.carryId)?.from === 'litterchip' ? TCarry.LEAF : TCarry.WOOD) : TCarry.NONE;
  out.ramp = cd.termite === 'sickle' ? sickleRampFraction(a) : rampFraction(a);
  const climbing = a.state === AS.Climb && (a.ridePh === 1 || a.ridePh === 3);
  const moving = a.v > 0.3 || climbing;
  let st: number = moving ? AnimState.WALK : AnimState.IDLE;
  let sp = -1;
  if (a.state === AS.Dead) {
    st = AnimState.DEATH;
    out.tStateT = Math.min(1, a.deadT / 1.2);
  } else if (cd.termite === 'queen') {
    st = AnimState.QUEEN;
    // the egg slides out of her tip as a worker pulls it (sim/jobs.ts); then the worker carries it away
    out.tStateT = queenPull(w, a.id);
  } else if (cd.termite === 'king' && !moving && out.atk === undefined && a.pose !== POSE.ALARM && attendPoint(w, a, out)) {
    // beside his queen: antennae tapping her, grooming her now and then (kit v2.1 ATTEND)
    st = AnimState.ATTEND;
  } else if (out.held) {
    // a termite hooked by an enemy sickle-jaw: STRUGGLE (fading as it weakens)
    st = AnimState.STRUGGLE;
  } else if (a.age < NASUTE.settleSec && cd.termite !== 'king') {
    // just matured from the brood tile: the settle, soldiers tanning from presoldier-pale
    st = AnimState.SETTLE;
    out.tStateT = a.age / NASUTE.settleSec;
    if (cd.termite === 'nasute' || cd.termite === 'major' || cd.termite === 'sickle') out.tan = out.tStateT;
  } else if (cd.termite === 'sickle' && (sp = sicklePose(w, a, out, moving)) >= 0) {
    // the grab-and-squirt, the alarm, the escort
    st = sp;
  }
  else if (cd.termite === 'nasute' && ((a.state === AS.Attack && a.tgt) || (a.state === AS.Climb && a.ridePh === 2))) {
    st = moving ? AnimState.WALK : AnimState.FIRE;
    out.firing = (a.fire ?? 0) > 0;
    const t = a.tk === 3 ? w.antById.get(a.tgt) : a.tk === 4 ? w.creatureById.get(a.tgt) : undefined;
    if (t) {
      out.aimX = t.x;
      out.aimY = t.y;
    }
  } else if (cd.termite === 'major' && (a.chT ?? 0) > 0) st = AnimState.CHARGE;
  else if (cd.termite === 'major' && (a.alCd ?? 0) > NASUTE.majorAlarm.cooldownSec - 1) st = AnimState.ALARM;
  else if (out.atk !== undefined) st = cd.termite === 'major' ? AnimState.RAM : AnimState.BITE;
  else if (a.state === AS.Collect) st = AnimState.CHEW;
  else if (a.state === AS.Dig) st = AnimState.DIG;
  else if (a.state === AS.Groom || a.state === AS.Troph || a.pose === POSE.GROOM_ANT) st = AnimState.GROOM;
  out.tState = st;
  out.tRate =
    st === AnimState.CHEW
      ? 1 / NASUTE.wood.biteIntervalSec
      : (st === AnimState.RAM || st === AnimState.BITE) && out.atkGap
        ? 1 / out.atkGap
        : st === AnimState.GROOM
          ? 1.2
          : st === AnimState.DIG
            ? 1.5
            : st === AnimState.ALARM
              ? 6
              : st === AnimState.STRUGGLE
                ? 1
                : 0;
  if (st !== AnimState.DEATH && st !== AnimState.QUEEN && st !== AnimState.SETTLE && st !== AnimState.LUNGE) out.tStateT = 0;
  if (NASUTE_ANT_PATH.has(cd.morph)) nasuteAntPath(w, a, out, st);
}

/** A conehead soldier walking or charging at a foe drums in bursts: 0.6 s of drumming every 1.5 s. */
function drumWalking(w: World, a: Ant, st: number): boolean {
  if ((st !== AnimState.WALK && st !== AnimState.CHARGE) || a.state !== AS.Attack || !a.tgt) return false;
  return (w.time + (a.id % 11) * 0.137) % 1.5 < 0.6;
}

/**
 * Nasute workers, soldiers and majors drawn by the ant renderer (realism round 3, CHANGE_PLAN §22.7): the walk, idles,
 * grooming, carrying, melee, hit reactions and deaths come from the shared ant views; here the termite-only parts —
 * the worker's two sizes, the soldier's glue as an attack cycle with the head aimed at the target (special 6), and the
 * major drumming the alarm (special 5).
 */
function nasuteAntPath(w: World, a: Ant, out: AntView, st: number): void {
  const cd = casteOf(a.caste);
  if (cd.termite === 'worker') out.scale = (out.scale ?? 1) * (a.variant === 1 ? WORKER_VARIANT_SCALE.female : WORKER_VARIANT_SCALE.male);
  if (a.state === AS.Dead) return;
  if (cd.termite === 'sickle') {
    sickleAntPath(w, a, out, st);
    return;
  }
  if (st === AnimState.FIRE) {
    const rate = 2.4;
    out.special = 6;
    out.atk = out.firing ? (w.time * rate + (a.id % 7) * 0.13) % 1 : 0.6;
    out.atkGap = 1 / rate;
    out.atkVar = 0;
    out.atkSide = a.id & 1 ? 1 : -1;
    out.atkN = 0;
    out.atkSeq = true;
    if (out.aimX !== undefined && out.aimY !== undefined) {
      let d = Math.atan2(out.aimY - a.y, out.aimX - a.x) - a.h;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      out.headYaw = Math.max(-0.7, Math.min(0.7, d));
    }
    out.antennaActivity = 1;
  } else if (st === AnimState.ALARM || (cd.termite === 'major' && drumWalking(w, a, st))) {
    // the alarm drum; (user rating K4 2026-11-03: "make it do that while walking when approaching enemies") the soldier
    // also drums in bursts as it walks or charges at a foe — the head only, so the walk's planted feet carry on
    out.special = 5;
    out.atk = (w.time * 6 + (a.id % 5) * 0.2) % 1;
    out.atkGap = 1 / 6;
    out.atkVar = 0;
    out.atkSide = 1;
    out.atkN = 0;
    out.atkSeq = true;
    out.antennaActivity = 1;
  } else if (st === AnimState.CHEW) {
    // chewing wood: the head low, short jerks, the jaws working
    out.headPitch = -0.3 + 0.08 * Math.sin(w.time * 9 + a.id);
    out.mandible = 0.45 + 0.4 * Math.sin(w.time * 11 + a.id);
  }
}

/**
 * The sickle-jaw soldier on the ant pipeline (model redo, claude/realism/10-spec §3): the kit's states as attack
 * cycles and poses of the shared ant views —
 *  - LUNGE: special 7, the grab (attackPoses S_GRAB), its phase the sim's lunge (the snap at LUNGE_SNAP);
 *  - HOLD: holding a victim, special 8 (S_HOLD) pulsing with the squirts; a free target too big to hook, special 9
 *    (S_SQUIRT); the head turned toward the aim point either way;
 *  - THREAT (an escort slot, or a foe in reach but not yet hooked): planted, the head raised so the snout points forward
 *    and up, the sickles gaping wide, the antennae busy; RUSH: running at it with the head up and the sickles half open;
 *  - ALARM: the drum (special 5), the feet planted.
 */
function sickleAntPath(w: World, a: Ant, out: AntView, st: number): void {
  const cycle = (special: number, q: number, gap: number) => {
    out.special = special;
    out.atk = q;
    out.atkGap = gap;
    out.atkVar = 0;
    out.atkSide = a.id & 1 ? 1 : -1;
    out.atkN = 0;
    out.atkSeq = true;
    out.antennaActivity = 1;
  };
  const aim = () => {
    if (out.aimX === undefined || out.aimY === undefined) return;
    let d = Math.atan2(out.aimY - a.y, out.aimX - a.x) - a.h;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    out.headYaw = Math.max(-0.6, Math.min(0.6, d));
  };
  if (st === AnimState.LUNGE) {
    cycle(7, Math.min(0.999, out.tStateT ?? 0), LUNGE_SEC);
    aim();
  } else if (st === AnimState.HOLD) {
    // the squirts' pulse runs faster as the secretion ramps (the kit's acid stream: 3 → 12 a second)
    const rate = 1.4 + 2.2 * (out.ramp ?? 0);
    cycle(a.state === AS.Hold ? 8 : 9, out.firing ? (w.time * rate + (a.id % 7) * 0.13) % 1 : 0.6, 1 / rate);
    aim();
  } else if (st === AnimState.ALARM) {
    cycle(5, (w.time * 6 + (a.id % 5) * 0.2) % 1, 1 / 6);
  } else if (st === AnimState.THREAT || st === AnimState.RUSH) {
    out.headPitch = (out.headPitch ?? 0) + (st === AnimState.THREAT ? 0.22 : 0.12);
    out.mandible = Math.max(out.mandible, st === AnimState.THREAT ? 0.85 + 0.15 * Math.sin(w.time * 3 + a.id) : 0.5);
    out.antennaActivity = 1;
  } else if (st === AnimState.CHEW) {
    out.headPitch = -0.3 + 0.08 * Math.sin(w.time * 9 + a.id);
    out.mandible = 0.45 + 0.4 * Math.sin(w.time * 11 + a.id);
  }
}

/**
 * Sickle-Jaw soldier render state (kit v2 wiring, claude/sickle-jaw-termites/kit/README.md):
 *  - lunge (sim Snap): LUNGE, stateT = elapsed / LUNGE_SEC; the sim grabs 6 ticks in (stateT 0.55) and the
 *    render keeps LUNGE until stateT reaches LUNGE_SNAP + 0.16, where its pose equals HOLD;
 *  - hold: HOLD with the ramp and the squirt, the head aimed at the victim's back (aimX/Y/Z);
 *  - a target too big to grab, in range: HOLD (the planted squirt pose) aimed at it; closing in: RUSH;
 *  - alerted and on the way: RUSH; drumming the alarm: ALARM; holding an escort slot: THREAT.
 * Returns the AnimState, or -1 to fall through to the shared termite states.
 */
function sicklePose(w: World, a: Ant, out: AntView, moving: boolean): number {
  const H = BALANCE.tickHz;
  if (a.state === AS.Snap) {
    out.tStateT = Math.min(1, a.st / LUNGE_SEC);
    out.holding = true;
    aimAt(w, a.tk, a.tgt, out);
    return AnimState.LUNGE;
  }
  if (a.state === AS.Hold) {
    const since = LUNGE_TICKS / H + a.st; // seconds since the lunge started
    out.firing = true;
    out.holding = true;
    aimAt(w, a.holdKind ?? 0, a.holdId ?? 0, out);
    if (since / LUNGE_SEC < LUNGE_SNAP + 0.16) {
      out.tStateT = since / LUNGE_SEC;
      return AnimState.LUNGE;
    }
    return AnimState.HOLD;
  }
  if (a.state === AS.Attack && a.tgt) {
    if (moving) return AnimState.RUSH;
    out.firing = (a.fire ?? 0) > 0;
    if (out.firing) {
      aimAt(w, a.tk, a.tgt, out, a);
      return AnimState.HOLD;
    }
    return AnimState.THREAT;
  }
  if ((a.alCd ?? 0) > SICKLE.alarm.cooldownSec - 1 && !moving) return AnimState.ALARM;
  if ((a.alertUntil ?? 0) > w.s.tick && moving) return AnimState.RUSH;
  if (a.state === AS.Rally && !moving) return AnimState.THREAT;
  return -1;
}

/**
 * Aim point for the squirt (plane x/y plus height in mm): a held victim's back; for a free target (`from` = the
 * squirting soldier) the near side of its body, so the jet is a short point-blank squirt, never a long shot to
 * the middle of a big creature.
 */
function aimAt(w: World, kind: number, id: number, out: AntView, from?: Ant): void {
  if (kind === 3) {
    const o = w.antById.get(id);
    if (!o) return;
    const L = casteOf(o.caste).length;
    out.aimX = o.x;
    out.aimY = o.y;
    out.aimZ = L * 0.22;
    if (from) {
      const d = Math.hypot(from.x - o.x, from.y - o.y) || 1;
      const k = Math.min(d * 0.9, L * 0.3) / d;
      out.aimX = o.x + (from.x - o.x) * k;
      out.aimY = o.y + (from.y - o.y) * k;
    }
  } else if (kind === 4) {
    const cr = w.creatureById.get(id);
    if (!cr) return;
    out.aimX = cr.x;
    out.aimY = cr.y;
    out.aimZ = cr.scale * 0.25;
    if (from) {
      // nearest point of its body capsule, a little inside the outline
      const b = bodyHook.body(cr);
      const c = Math.cos(cr.h);
      const sn = Math.sin(cr.h);
      const dx = from.x - cr.x;
      const dy = from.y - cr.y;
      const lx = Math.max(-b.hl, Math.min(b.hl, dx * c + dy * sn));
      const ex = cr.x + c * lx;
      const ey = cr.y + sn * lx;
      const d = Math.hypot(from.x - ex, from.y - ey) || 1;
      const r = Math.min(d * 0.9, b.r * 0.85);
      out.aimX = ex + ((from.x - ex) / d) * r;
      out.aimY = ey + ((from.y - ey) / d) * r;
      out.aimZ = Math.min(out.aimZ, b.r * 0.8);
    }
  }
}

/** Egg-pull progress (0..1) at each queen's tip this tick: the furthest along of the workers pulling from her. */
const pulls = new Map<number, number>();
let pullsTick = -1;
let pullsWorld: World | null = null;

function queenPull(w: World, id: number): number {
  if (pullsTick !== w.s.tick || pullsWorld !== w) {
    pullsTick = w.s.tick;
    pullsWorld = w;
    pulls.clear();
    for (const a of w.s.ants) {
      if (a.state !== AS.TendQueen || a.carry !== Carry.None || a.v > 0) continue;
      const c = w.colony(a.colony);
      if (!c || c.eggs <= 0) continue;
      const k = Math.min(1, a.st / BALANCE.eggPullSec);
      if (k > (pulls.get(c.queen) ?? 0)) pulls.set(c.queen, k);
    }
  }
  return pulls.get(id) ?? 0;
}

/** The termite king's ATTEND target: the nearest point on his queen's abdomen (false when she is not beside him). */
function attendPoint(w: World, a: Ant, out: AntView): boolean {
  const c = w.colony(a.colony);
  const q = c && c.king === a.id ? w.antById.get(c.queen) : undefined;
  if (!q || q.state === AS.Dead || q.space !== a.space) return false;
  queenBody(q, qb);
  const dx = qb.bx - qb.ax;
  const dy = qb.by - qb.ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((a.x - qb.ax) * dx + (a.y - qb.ay) * dy) / l2)) : 0;
  const px = qb.ax + dx * t;
  const py = qb.ay + dy * t;
  if (Math.hypot(px - a.x, py - a.y) > qb.r + casteOf(a.caste).length * 1.2) return false;
  out.aimX = px;
  out.aimY = py;
  return true;
}
const qb = { ax: 0, ay: 0, bx: 0, by: 0, r: 0 };

/** Hell ants: the mandibles' posture (hell-ant implementation plan, step 3). */
function hellPosture(a: Ant, out: AntView, L: number): void {
  switch (a.state) {
    case AS.Dead:
      out.mandible = 0.5; // relaxed open
      return;
    case AS.Hunt:
      // stalking: jaws fully cocked, antennae busy (user 2026-11-02: with the wide gape the head no longer dips and the
      // body no longer sinks — the renderer raises the head so the open scythes stay off the ground)
      out.mandible = 1;
      out.headPitch = 0.1;
      out.antennaActivity = 1;
      return;
    case AS.Snap:
      out.mandible = 0;
      out.snap = true; // an instant close
      out.headPitch = -0.3;
      return;
    case AS.Hold:
      out.mandible = 0;
      out.snap = a.st < 0.15;
      out.headPitch = a.exec ? 0 : -0.2; // (the finisher's lift raises the head: the LIFT attack pose)
      return;
  }
  if (out.carrying) {
    out.mandible = 0.05; // food clamped between the jaws and the horn
    return;
  }
  if ((a.state === AS.Attack || a.state === AS.Grapple) && (a.snapCd ?? 0) <= 0) {
    out.mandible = 1;
    return;
  }
  // idle and walking: the loose C below the horn, face down
  out.mandible = Math.max(out.mandible, 0.25);
  out.headPitch -= 0.25;
}

/** Ant corpses lying on the ground (food items made from dead ants). */
export function corpseToView(f: Food, out: AntView, space: number, morph: string): AntView {
  // (the dead ant's own id: its death animation carries on through the hand-over to a corpse — spec 04)
  out.id = f.v > 0 ? f.v : -f.id;
  out.cause = f.cause ?? 0;
  // its gloss fades as it dries, over the time it lies there
  out.dry = Math.min(1, f.age / Math.max(2, f.sinkAt ?? 2));
  out.morph = morph;
  out.space = space;
  out.x = f.x;
  out.y = f.y;
  out.px = f.px;
  out.py = f.py;
  out.heading = f.h;
  out.pheading = f.h;
  out.dead = true;
  out.carrying = false;
  out.hp = undefined;
  out.flung = false;
  out.heldCr = 0;
  out.sizeVar = 0;
  out.scale = 1;
  out.colorVar = -0.3;
  out.lift = f.heldBy ? 1.2 : 0;
  // its time is up: sinking into the ground (then the food item is deleted)
  if (f.sinkAt !== undefined && f.age > f.sinkAt && !f.heldBy) {
    const k = Math.min(1, (f.age - f.sinkAt) / BALANCE.corpse.sink);
    // (deep enough that a corpse on its back, its legs splayed, is gone: user rating A9)
    out.lift = -k * Math.max(2, f.size);
    out.colorVar = -0.3 - k * 0.5;
  }
  out.roll = 0;
  out.pitch = 0;
  out.front = 0;
  out.pivX = 0;
  out.selected = false;
  out.pose = 0;
  out.headYaw = 0;
  out.headPitch = 0;
  out.gaster = 0;
  out.mandible = 0.2;
  out.antennaPitch = -0.5;
  out.antennaActivity = 0;
  out.tState = undefined;
  out.snap = false;
  out.glue = 0;
  out.atk = undefined;
  out.tStateT = 1;
  out.gold = 0;
  out.exhausted = 0;
  return out;
}

/**
 * Termite brood on its tile, drawn with the model kit (render only): a
 * wriggling larva that grows from 0.27 to 0.66 of its mesh (sickle-jaws 0.3 → 0.85); soldier brood
 * shows as a pale, untanned presoldier for the final part of its growth.
 */
export function termiteBroodToView(b: Brood, out: AntView, space: number): AntView {
  const cd = casteOf(b.caste);
  const soldier = cd.termite === 'nasute' || cd.termite === 'major' || cd.termite === 'sickle';
  const rhy = cd.species === 'rhynchotermes';
  const preFrac = rhy ? SICKLE.presoldierFraction : NASUTE.presoldierFraction;
  const pre = soldier && b.t >= 1 - preFrac;
  out.id = -(2_000_000 + b.id);
  out.morph = pre ? (rhy ? 'termite_rhy_presoldier' : cd.morph) : rhy ? 'termite_rhy_larva' : 'termite_larva';
  out.space = space;
  out.x = out.px = b.x;
  out.y = out.py = b.y;
  out.heading = out.pheading = (b.id * 2.399) % (Math.PI * 2);
  out.dead = false;
  out.carrying = false;
  out.crop = 0;
  out.sizeVar = 0;
  out.colorVar = 0;
  out.lift = 0;
  out.roll = 0;
  out.pitch = 0;
  out.front = 0;
  out.pivX = 0;
  out.selected = false;
  out.pose = 0;
  out.glue = 0;
  out.atk = undefined;
  out.gold = undefined;
  out.variant = 0;
  out.tCarry = TCarry.NONE;
  out.ramp = 0;
  out.firing = false;
  out.aimX = out.aimY = undefined;
  if (pre) {
    out.scale = 0.92;
    out.tan = 0;
    out.tState = AnimState.IDLE;
    out.tRate = 0;
  } else {
    // kit v2.2: the nasute larva is built at 5.5 mm but the worker is now 4.2 mm, so it grows 0.27 → 0.66
    out.scale = (rhy ? 0.3 : 0.27) + (rhy ? 0.55 : 0.39) * Math.min(1, b.t / (soldier ? 1 - preFrac : 1));
    out.tan = 1;
    out.tState = AnimState.WRIGGLE;
    out.tRate = 1.1 + ((b.id * 0.37) % 0.4);
  }
  out.tStateT = 0;
  return out;
}

export function blankView(): AntView {
  return {
    id: 0,
    morph: '',
    space: 0,
    x: 0,
    y: 0,
    px: 0,
    py: 0,
    heading: 0,
    pheading: 0,
    pose: 0,
    mandible: 0,
    antennaPitch: 0,
    antennaActivity: 0,
    gaster: 0,
    headPitch: 0,
    headYaw: 0,
    dead: false,
    carrying: false,
    crop: 0,
    sizeVar: 0,
    colorVar: 0,
    lift: 0,
    crouch: 0,
    roll: 0,
    pitch: 0,
    selected: false,
  };
}

export { SURFACE };
