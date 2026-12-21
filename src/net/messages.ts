/**
 * Wire format between peers (multiplayer brief, Parts D and E).
 *
 * Byte 0 says what follows:
 *  1  a tick packet (sim/commands.ts `encodeTickPacket`): one player's
 *     commands for one tick, sent every tick even when empty;
 *  2  a control message as UTF-8 JSON (lobby, pings, hashes, chat…);
 *  3  a control message plus a binary blob (a snapshot for a rejoining
 *     player): [u32 json length][json][blob].
 */
import { Command, decodeTickPacket, encodeTickPacket } from '../sim/commands';
import type { GameSetup } from '../sim/mapGen';
import type { SpeciesId } from '../sim/species';
import type { MapId } from '../maps/types';

/**
 * (6: one entrance per nest, three holes per anthill; the `entrance` command is rejected — 2026-11-01. 7: nest hexes
 * 1.10 × instead of 1.25 × — 2026-11-02. 8: tiles and upgrades paid when ordered, full stores stop the gathering —
 * 2026-11-02. 9: the `callHelp` command and team-aware placement, CHANGE_PLAN §23 — 2026-11-02; titans raid nests (the lobby's
 * "Titans raid nests") — 2026-11-02, built at the same time and also numbered 9. 10: both together — 2026-11-02. 11: titans
 * open holes more easily (the slow from the damage rate, checkpoints, the work remembered on the hole), CHANGE_PLAN §26 —
 * 2026-11-03. 12: stag beetle males of four sizes in forest and rainforest skirmishes, nests that flood, the weather and
 * visiting colonies of the story's surprise events, claude/story/06-spec — 2026-11-06. 13: the shared underground — rock margins, tunnel routes between nests, the `digRoute` command (wire 26),
 * save version 4, CHANGE_PLAN §27 — 2026-11-07. 14: one tick of lockstep delay on a LAN (MIN_DELAY 1, the host's new
 * margin), CHANGE_PLAN §29 — 2026-11-07. 15: performance v3 — every ant one field order, so the state hash (which
 * follows the order of the fields) differs from 14's for the same state, CHANGE_PLAN §32 — 2026-11-07. 16: the Trees layer — the canopy space, trunks that block, the `sandboxSet trees`
 * key, the fall, save version 5, CHANGE_PLAN §33 — 2026-11-08. 17: trees v2 — branch tiers, sloping branches, a floor per
 * fine cell, the climb to the crotch's tier, save version 6, CHANGE_PLAN §trees-2026-11-21 — 2026-11-24)
 */
export const BUILD_ID = 'ud-mp-17';

/** A lobby slot (players 0–3; the slot number is the colony id). */
export interface Slot {
  /** 'open' | 'closed' | 'ai' | 'human' */
  kind: 'open' | 'closed' | 'ai' | 'human';
  name: string;
  species: SpeciesId;
  /** colony colour index */
  color: number;
  ready: boolean;
  /** peer id of the human in this slot */
  peer: string;
  /** round-trip time to the host (ms), measured by the host */
  ping: number;
  /** reconnect token (a rejoining player gets their slot back) */
  token: string;
  /** team 1–4 (colonies on one team are allies and win together); 0 = no team (everyone for themselves) */
  team: number;
  /** Mimic Ant (species plagiaria): the castes it raises besides its own workers (sim/species.ts BORROWABLE) */
  borrowed?: string[];
}

export interface LobbySettings {
  style: GameSetup['style'];
  /** an authored map (docs/maps/design.md); replaces the style and size when set */
  map?: MapId;
  /** storms flood the authored map's low ground (off by default) */
  floods?: boolean;
  /** titans now and then dig into a nest (on unless false) */
  titanRaids?: boolean;
  seed: number;
  /** starting food multiplier on the map */
  food: number;
  popLimit: number;
}

export type Control =
  // lobby
  | { t: 'join'; name: string; token: string; build: string }
  | { t: 'lobby'; slots: Slot[]; settings: LobbySettings; host: string }
  | { t: 'setSlot'; slot: number; patch: Partial<Pick<Slot, 'kind' | 'name' | 'species' | 'color' | 'ready' | 'team' | 'borrowed'>> }
  | { t: 'settings'; patch: Partial<LobbySettings> }
  | { t: 'chat'; from: string; text: string }
  | { t: 'start'; setup: GameSetup; you: number; slots: Slot[]; delay: number }
  | { t: 'refused'; reason: string }
  // in game
  | { t: 'ping'; at: number }
  /** (perf: the replying player's simulation tick and frame times, ms — performance pass: slow clients show) */
  | { t: 'pong'; at: number; perf?: [number, number] }
  | { t: 'delay'; d: number; pings?: Record<number, number>; perf?: Record<number, [number, number]> }
  | { t: 'hash'; tick: number; hash: string; player: number }
  | { t: 'desync'; tick: number; hashes: Record<string, string> }
  | { t: 'drop'; player: number; fromTick: number }
  | { t: 'rejoin'; player: number; fromTick: number }
  | { t: 'resync'; tick: number; you: number; slots: Slot[]; delay: number; fromTick: number; packets: Array<[number, number, string]>; players: Array<[number, number, number]> }
  | { t: 'over'; winner: number; stats: unknown }
  | { t: 'bye' };

const enc = new TextEncoder();
const dec = new TextDecoder();

export function packTick(tick: number, player: number, cmds: readonly Command[]): Uint8Array {
  const body = encodeTickPacket(tick, player, cmds);
  const out = new Uint8Array(body.length + 1);
  out[0] = 1;
  out.set(body, 1);
  return out;
}

export function packControl(c: Control, blob?: Uint8Array): Uint8Array {
  const json = enc.encode(JSON.stringify(c));
  if (!blob) {
    const out = new Uint8Array(json.length + 1);
    out[0] = 2;
    out.set(json, 1);
    return out;
  }
  const out = new Uint8Array(1 + 4 + json.length + blob.length);
  out[0] = 3;
  new DataView(out.buffer).setUint32(1, json.length, true);
  out.set(json, 5);
  out.set(blob, 5 + json.length);
  return out;
}

export type Incoming =
  | { kind: 'tick'; tick: number; player: number; cmds: Command[]; raw: Uint8Array }
  | { kind: 'control'; msg: Control; blob?: Uint8Array };

export function unpack(data: Uint8Array): Incoming | null {
  if (!data.length) return null;
  if (data[0] === 1) {
    const p = decodeTickPacket(data.subarray(1));
    return { kind: 'tick', tick: p.tick, player: p.player, cmds: p.cmds, raw: data };
  }
  if (data[0] === 2) return { kind: 'control', msg: JSON.parse(dec.decode(data.subarray(1))) as Control };
  if (data[0] === 3) {
    const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(1, true);
    const msg = JSON.parse(dec.decode(data.subarray(5, 5 + n))) as Control;
    return { kind: 'control', msg, blob: data.slice(5 + n) };
  }
  return null;
}

/** base64 helpers for packets carried inside JSON (resync) */
export function toB64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
