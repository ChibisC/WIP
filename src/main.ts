import { probeDisplay } from './core/display';
import { PLAYABLE_MAPS } from './maps';
import './ui/style.css';

import { runAntLab } from './dev/antLab';
import { runSwarmTest } from './dev/swarmTest';
import { runCreatureLab } from './dev/creatureLab';
import { runAnimLab } from './dev/animLab';
import { runSoundBoard } from './dev/soundBoard';
import { renderScenario } from './dev/audioRender';
import { GameSession } from './game/session';
import { showMenu, MenuChoice, teamOf, randomBorrowed } from './ui/menu';
import { SPECIES } from './sim/species';
import { MISSIONS } from './sim/missions';
import { GameUI } from './ui/gameUI';
import { GameSetup } from './sim/mapGen';
import { layoutDemo } from './dev/nestDemo';
import { battleDemo } from './dev/battleDemo';
import { TEAM_NAMES, arenaLayout } from './sim/arena';
import { ARENA } from './sim/balance';
import { chamberDemo } from './dev/chamberDemo';
import { tunnelDemo } from './dev/tunnelDemo';
import { creatureDemo } from './dev/creatureDemo';
import { runDeterminism } from './dev/determinism';
import { runStressPage } from './dev/stressPage';
import { runBenchScene, startBench } from './dev/bench';
import { runLagHuntScene, startLagHunt } from './dev/lagHunt';
import { decodeReplay } from './game/replay';
import { SaveSlot, decodeSave, deleteSave, getSave } from './game/saves';
import { settings, updateSettings } from './game/profile';
import { BUILD_ID } from './net/messages';
import { DebugOverlay } from './ui/debugOverlay';
import { fitMenus } from './ui/dom';
import { TOUCH, installTouchGuards } from './core/device';
import { LobbyView, savedName, showMultiplayerMenu, showTitle } from './ui/multiplayer';
import { NetHud } from './ui/netHud';
import { Lobby, StartInfo, newToken, roomCode } from './net/lobby';
import { NetGame } from './net/netGame';
import { BroadcastChannelTransport, NetSimTransport, Transport } from './net/transport';
import { ManualRtcTransport, installLanGuard } from './net/lanTransport';
import { openHostDialog, showLanJoin } from './ui/lanCodes';
import { runTreeLab } from './dev/treeLab';
import { showStoryHub } from './ui/storyHub';
import { storySetup } from './sim/story/runner';
import { STORY_LEVEL_IDS, type StoryLevelId } from './sim/story/types';
import { nightLen, nightStart } from './sim/story/dayNight';
import { missionDef, missionOf } from './sim/missions';
import { actorIndex, storyOf } from './sim/story/state';
import { campaign } from './game/campaign';
import { makeAnt } from './sim/factory';
import { SURFACE, TREES } from './sim/types';
import { startQuality } from './game/autoQuality';

installTouchGuards();
fitMenus();
const q = new URLSearchParams(location.search);
/** where Auto graphics quality starts: phones and tablets start a step lower (autoQuality.ts keeps them there) */
const AUTO_START = TOUCH ? 'medium' : 'high';
const canvas = document.getElementById('view') as HTMLCanvasElement;
const scene = q.get('scene');
// the display's rate while the page is still idle (the menu; performance v5: Low Power Mode holds Safari to 30 Hz) —
// not on the benchmark's scene pages (they load at once; the start screen measured it) nor the screenshot harness
if (!q.get('shot') && !q.get('bscene') && !q.get('lhscene')) void probeDisplay();
if (scene === 'antlab') runAntLab(canvas, q);
else if (scene === 'swarm') runSwarmTest(canvas, q);
else if (scene === 'crlab') runCreatureLab(canvas, q);
else if (scene === 'animlab') runAnimLab(canvas, q);
else if (scene === 'treelab') runTreeLab(canvas, q);
else if (scene === 'sounds' && q.get('render')) void renderScenario(q.get('render')!, Number(q.get('secs') || 8));
else if (scene === 'sounds') runSoundBoard(document.getElementById('ui')!);
else if (scene === 'determinism') runDeterminismPage(q);
else if (q.get('bench') && !q.get('bscene')) startBench(document.getElementById('ui')!, q);
else if (q.get('lagHunt') && !q.get('lhscene')) startLagHunt(document.getElementById('ui')!, q);
else if (q.get('stress')) void runStressPage(canvas, document.getElementById('ui')!, q);
else startGame();

/**
 * ?scene=determinism[&min=2]: runs the determinism check in this browser and shows the hashes.
 * Open it in two different browsers (Chrome, Firefox, Safari): the final hash must be the same,
 * and the same as `npm run test:determinism -- <min>` prints in Node.
 */
function runDeterminismPage(params: URLSearchParams): void {
  const ui = document.getElementById('ui')!;
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;inset:24px;color:#e8dcc0;font:14px/1.5 monospace;white-space:pre-wrap;z-index:10';
  const min = Number(params.get('min') || 2);
  box.textContent = `Determinism check: ${min} min of game time, run twice and once from a snapshot…`;
  ui.appendChild(box);
  setTimeout(() => {
    const r = runDeterminism(Math.round(min * 1200));
    const ok = r.bDiff < 0 && r.cDiff < 0;
    box.textContent = [
      `Determinism check — ${navigator.userAgent}`,
      `${min} min of game time (${r.ticks} ticks), ${r.a.length} checkpoints, ${r.ants} ants at the end`,
      `two runs from tick 0: ${r.bDiff < 0 ? 'identical' : 'DIFFER at tick ' + (r.bDiff + 1) * r.every}`,
      `restored from a snapshot: ${r.cDiff < 0 ? 'identical' : 'DIFFERS at tick ' + (r.cDiff + 1) * r.every}`,
      `final hash: ${r.a[r.a.length - 1]}`,
      `time: ${((r.ms.a + r.ms.b + r.ms.c) / 1000).toFixed(1)} s`,
      ok ? 'PASS' : 'FAIL',
    ].join('\n');
    (window as unknown as { __det: unknown }).__det = { ...r, ok, engine: navigator.userAgent };
  }, 50);
}

/**
 * Pre-warm a new match behind its loading screen (performance pass, CHANGE_PLAN §25): every model, buffer, shader and
 * texture of every area, so the first switch underground is as smooth as the tenth. The label shows the progress.
 */
async function prewarm(s: GameSession, label: HTMLElement | null): Promise<void> {
  const base = label?.textContent ?? '';
  await s.prewarm((d, n) => {
    if (label) label.textContent = `${base} ${Math.round((d / n) * 100)} %`;
  });
}

/** Prototype game bootstrap: start menu → GameSession + HUD. ?play=1 skips the menu. */
function startGame(): void {
  const ui = document.getElementById('ui')!;
  const launch = (c: MenuChoice) => {
    // Story without a level chosen: the island map first
    if (c.mode === 'story' && !c.story) return storyHub();
    const load = document.createElement('div');
    load.className = 'loading';
    load.textContent = c.mode === 'story' ? 'Washing ashore…' : 'Excavating the founding chamber…';
    ui.appendChild(load);
    setTimeout(async () => {
      if (c.mode === 'arena') return launchArena(c, load);
      const colonies: GameSetup['colonies'] = [{ species: c.species, player: true, ai: false, borrowed: c.species === 'plagiaria' ? c.borrowed : undefined, team: 0 }];
      // a mission brings its own map and rival; skirmish and sandbox use the menu's line-up
      const mission = c.mode === 'mission' ? MISSIONS[c.mission] : null;
      const ais: MenuChoice['ais'] = mission ? (mission.rival ? [{ species: mission.rival, borrowed: [], team: 'own' }] : []) : c.ais;
      for (const ai of ais) {
        const sp = SPECIES[ai.species];
        const team = teamOf(ai.team);
        colonies.push({
          species: ai.species,
          player: false,
          ai: true,
          developed: 6,
          startWorkers: 14,
          team,
          borrowed: ai.species === 'plagiaria' ? (ai.borrowed.length ? ai.borrowed : randomBorrowed()) : undefined,
          name: `${team === 0 ? 'Allied' : 'Rival'} ${sp.common.toLowerCase()} colony${ais.filter((x) => x.species === ai.species).length > 1 ? ' ' + ais.filter((x, k) => x.species === ai.species && k <= ais.indexOf(ai)).length : ''}`,
        });
      }
      // Underground areas besides the nests: a root hollow with a food cache; ?areas=1 builds the
      // four-area test level (adds an allied colony). No creature lairs on skirmish and sandbox maps (user 2026-11-07,
      // claude/trees/01-spec-trees-layer.md §7): wild creatures wander in from the map's edge; story levels keep theirs.
      const caves: NonNullable<GameSetup['caves']> = [{ name: 'Root hollow', kind: 'cave', food: 70 }];
      if (q.get('areas')) {
        if (!ais.length) colonies.push({ species: 'solenopsis', player: false, ai: true, developed: 6, startWorkers: 14 });
        colonies.push({ species: 'lasius', player: false, ai: true, team: 0, name: 'Allied black ants', developed: 3, startWorkers: 8 });
      }
      // the Trees layer (claude/trees/01-spec-trees-layer.md): ?trees=1 turns it on with a placeholder tree colony (plain
      // test ants, clearly a dev stand-in: no tree species exists yet) on the map's first nest site; never in normal games
      if (q.get('trees')) colonies.push({ species: 'lasius', player: false, ai: true, developed: 2, startWorkers: 6, treeSite: 0, name: 'Canopy test colony (dev placeholder)' });
      // ?developed=N: every colony starts grown by N tiles (test scenes and clips: tests/browser/ai_help.py)
      if (q.get('developed')) for (const col of colonies) col.developed = Number(q.get('developed'));
      // the map grows with the number of colonies so nests are not crowded
      const size = colonies.length <= 2 ? 640 : colonies.length <= 4 ? 800 : 980;
      // (story: the campaign's traits come along; ?retry=1 — a restart from the level-end screen — skips the opening flight)
      const setup: GameSetup = c.mode === 'story' && c.story ? storySetup(c.story.level, c.story.difficulty, c.story.loadout, Number(q.get('seed') || Math.floor(Math.random() * 1e6)), { traits: q.get('traits') !== null ? (q.get('traits') || '').split(',').filter(Boolean) : campaign().traits, retry: !!q.get('retry') }) : {
        seed: Number(q.get('seed') || Math.floor(Math.random() * 1e6)),
        style: mission ? mission.style : c.style,
        width: size,
        depth: size,
        colonies,
        caves,
        food: 1.2,
        // floods only on an authored map, and only when the player turned them on (off by default)
        settings: {
          creatures: q.get('creatures') ? Number(q.get('creatures')) : 1,
          ...((c.floods || q.get('floods')) && c.map && !mission ? { floods: true } : {}),
          // AI level (CHANGE_PLAN §23): the menu's choice, or ?ailevel=0..3
          ...(q.get('ailevel') || (c.aiLevel !== undefined && c.aiLevel !== 1) ? { aiLevel: q.get('ailevel') ? Number(q.get('ailevel')) : c.aiLevel } : {}),
          // titans raid nests (claude/creatures/01-spec-digging-titans.md): on unless the menu or ?titans=0 says no
          ...(c.titanRaids === false || q.get('titans') === '0' ? { titanRaids: false } : {}),
        },
        mission: mission?.id,
        sandbox: c.mode === 'sandbox',
        // the Trees layer: the sandbox setup's "Trees: On" or ?trees=1, built with the map
        ...(q.get('trees') || (c.trees && c.mode === 'sandbox') ? { trees: true } : {}),
        ...(q.get('titanRaid') ? { devTitanRaid: q.get('titanRaid')! } : {}),
        // dev: ?floodNest=<colony index>&floodAt=<s>[&floodFill=<s>] floods that colony's nest (sim/nestFlood.ts)
        ...(q.get('floodNest') ? { devNestFlood: { colony: Number(q.get('floodNest')), at: Number(q.get('floodAt') || 0), fillSec: q.get('floodFill') ? Number(q.get('floodFill')) : undefined } } : {}),
        ...(c.map && !mission ? { map: c.map, siteSet: q.get('sites') ? Number(q.get('sites')) : undefined } : {}),
      };
      if (!q.get('play')) updateSettings({ quality: c.quality });
      const s = new GameSession(canvas, setup, startQuality(c.quality, AUTO_START));
      await prewarm(s, load);
      s.build = BUILD_ID;
      s.autoQuality.choose(c.quality);
      if (q.get('reveal')) s.revealAreas = true;
      if (q.get('nocine')) s.noShots = true;
      // ?delay=N: give single-player an input delay of N ticks, to try the multiplayer pending feedback
      if (q.get('delay')) s.commands.delay = Math.max(0, Math.min(8, Number(q.get('delay'))));
      (window as unknown as { __session: GameSession }).__session = s;
      if (!q.get('noui')) {
        (window as unknown as { __ui: GameUI }).__ui = new GameUI(s, ui);
        new DebugOverlay(s, ui);
      }
      load.remove();
      if (q.get('layout')) layoutDemo(s);
      if (q.get('battle')) battleDemo(s, q.get('battle')!, !!q.get('raid'));
      if (q.get('chamber')) chamberDemo(s);
      if (q.get('tunnel')) tunnelDemo(s, q.get('tunnel')!);
      if (q.get('spawn')) creatureDemo(s, q.get('spawn')!);
      if (q.get('climbdebug')) s.setClimbDebug(true);
      if (q.get('hitboxes')) s.setHitboxes(true);
      if (q.get('combatdebug')) s.setCombatDebug(true);
      if (q.get('layout') || q.get('battle') || q.get('chamber') || q.get('spawn') || q.get('tunnel')) s.replayable = false; // test scenes edit the world directly
      // dev: a story level from any stage (?story=<level>&stage=N[&ants=N][&titan=1]), to test its scenes
      if (c.mode === 'story' && (q.get('stage') || q.get('night'))) {
        const m = missionOf(s.world);
        // (?night=N, the benchmark: the dusk just before night N)
        const night = Number(q.get('night') || 0);
        if (m) {
          m.stage = night ? night - 1 : Math.max(0, Number(q.get('stage')));
          m.entered = false;
          // a level with its own nights: the clock jumps to that stage's morning (the dawn after night N)
          const D = missionDef(m.id).story?.dayNight;
          if (D && night) s.world.s.time = nightStart(D, night) - 3;
          else if (D && m.stage > 0) s.world.s.time = nightStart(D, m.stage) + nightLen(D, m.stage) + 1;
        }
        const extra = Number(q.get('ants') || 0);
        const e0 = s.player.entrances[0];
        for (let i = 0; i < extra; i++) makeAnt(s.world, s.player.id, i % 4 ? 'termant_worker' : 'termant_soldier', SURFACE, e0.sx + ((i % 7) - 3) * 4, e0.sy + Math.floor(i / 7) * 4 + 8, 0);
        // &titan=1: straight to the stage's titan moment (claude/story/05-spec §1) — the last night's start (its titan comes
        // out), or a boss's health set just above the mark whose scene sends it to dig in
        if (q.get('titan') && m) {
          const L = missionDef(m.id).story!;
          if (L.dayNight && m.stage === L.stages.length - 1) s.world.s.time = nightStart(L.dayNight, L.dayNight.nights) - 3;
          s.loop.advance(2);
          const st = storyOf(s.world);
          for (const S of [...L.stages.flatMap((x) => x.scenes ?? []), ...(L.scenes ?? [])]) {
            const mk = S.cues.some((c) => 'digInto' in c) ? /^hp:([^:]+):(\d+)$/.exec(S.on ?? '') : null;
            const act = mk && st ? st.actors[actorIndex(st, mk[1])] : undefined;
            const cr = act?.ids.length ? s.world.creatureById.get(act.ids[0]) : undefined;
            if (cr && mk) cr.hp = cr.maxHp * (Number(mk[2]) / 100 - 0.005);
          }
        }
        s.replayable = false;
      }
      // The simulation runs in a Web Worker (the screenshot harness steps it synchronously in this thread; ?worker=0 too).
      if (!q.get('shot') && q.get('worker') !== '0') s.useWorker();
      if (q.get('shot')) {
        s.setStepped();
        const n = Number(q.get('ticks') || 0);
        s.loop.advance(n);
        if (q.get('view') === 'nest') s.view.space = 'nest';
        // the trees view (claude/trees/01-spec-trees-layer.md): straight up into the canopy
        if (q.get('view') === 'trees' && s.treesOn) {
          s.viewedArea = TREES;
          s.view.setActiveNest(TREES);
          s.view.space = 'nest';
          s.view.refreshBackdrop(true);
        }
        if (q.get('nest')) {
          const t = s.areaTabs()[Number(q.get('nest')) - 1];
          if (t) {
            s.viewedArea = t.space;
            s.view.setActiveNest(t.space);
          }
        }
        const r = s.view.space === 'nest' ? s.view.nestRig : s.view.surfaceRig;
        if (q.get('dist')) r.jumpTo(Number(q.get('cx') || r.goal.x), Number(q.get('cz') || r.goal.z), Number(q.get('dist')));
        if (q.get('yaw')) r.yaw = r.goalYaw = Number(q.get('yaw'));
        if (q.get('pitch')) r.pitchBias = Number(q.get('pitch'));
        // A virtual clock: each step is exactly `dt` seconds of frame time, however slow rendering is.
        let vt = performance.now();
        (window as unknown as { __step: (k: number, dt: number) => void }).__step = (k, dt) => {
          for (let i = 0; i < k; i++) s.loop.step((vt += dt * 1000));
        };
        s.loop.step(vt);
        s.loop.step((vt += 16));
        (window as unknown as { __ready: boolean }).__ready = true;
        return;
      }
      s.start();
      if (q.get('bscene')) runBenchScene(s, q);
      if (q.get('lhscene')) runLagHuntScene(s, q);
      setTimeout(() => ((window as unknown as { __ready: boolean }).__ready = true), 800);
    }, 30);
  };
  /** Battle arena (sim/arena.ts): one colony per team (nests out of the way), an empty field, no economy. */
  const launchArena = async (c: MenuChoice, load: HTMLElement) => {
    const n = Math.max(2, Math.min(4, c.teams ?? 2));
    const L = arenaLayout(ARENA.size, n);
    const setup: GameSetup = {
      seed: Number(q.get('seed') || Math.floor(Math.random() * 1e6)),
      style: c.style,
      width: ARENA.size,
      depth: ARENA.size,
      colonies: L.map((p, i) => ({ species: 'lasius' as const, player: i === 0, ai: false, startWorkers: 0, startFood: 0, at: { x: p.nx, y: p.ny }, name: `Team ${TEAM_NAMES[i]}` })),
      caves: [],
      food: 0,
      aphids: 0,
      plants: 0,
      puddles: 0,
      settings: { creatures: 0 },
      arena: true,
    };
    if (!q.get('play')) updateSettings({ quality: c.quality });
    const s = new GameSession(canvas, setup, startQuality(c.quality, AUTO_START));
    await prewarm(s, load);
    s.build = BUILD_ID;
    s.autoQuality.choose(c.quality);
    (window as unknown as { __session: GameSession }).__session = s;
    if (!q.get('noui')) {
      (window as unknown as { __ui: GameUI }).__ui = new GameUI(s, ui);
      new DebugOverlay(s, ui);
    }
    load.remove();
    // the climb debug overlay and hitboxes from the URL, as for the other games
    if (q.get('climbdebug')) s.setClimbDebug(true);
    if (q.get('hitboxes')) s.setHitboxes(true);
    if (q.get('combatdebug')) s.setCombatDebug(true);
    if (!q.get('shot') && q.get('worker') !== '0') s.useWorker();
    if (q.get('shot')) {
      s.setStepped();
      let vt = performance.now();
      (window as unknown as { __step: (k: number, dt: number) => void }).__step = (k, dt) => {
        for (let i = 0; i < k; i++) s.loop.step((vt += dt * 1000));
      };
      s.loop.step(vt);
      s.loop.step((vt += 16));
      (window as unknown as { __ready: boolean }).__ready = true;
      return;
    }
    s.start();
    if (q.get('bscene')) runBenchScene(s, q);
    if (q.get('lhscene')) runLagHuntScene(s, q);
    setTimeout(() => ((window as unknown as { __ready: boolean }).__ready = true), 800);
  };
  if (q.get('play')) {
    launch({ teams: Number(q.get('teams') || 2), mode: (q.get('mode') as MenuChoice['mode']) || (q.get('mission') ? 'mission' : 'skirmish'), mission: (q.get('mission') as MenuChoice['mission']) || 'meadow', species: (q.get('species') as MenuChoice['species']) || 'lasius', borrowed: (q.get('borrow') || 'formica_mortar,fire_major').split(','), ais: [
        ...(q.get('rival') || '').split(',').filter(Boolean).map((sp) => ({ species: sp as MenuChoice['species'], borrowed: [], team: 'own' as const })),
        // ?allies=: AI colonies on your team (CHANGE_PLAN §23)
        ...(q.get('allies') || '').split(',').filter(Boolean).map((sp) => ({ species: sp as MenuChoice['species'], borrowed: [], team: 'ally' as const })),
      ], style: (q.get('style') as MenuChoice['style']) || (q.get('mode') === 'arena' ? 'formicarium' : 'meadow'), map: (q.get('map') as MenuChoice['map']) || undefined, quality: (q.get('q') as MenuChoice['quality']) || 'high' });
    return;
  }
  const title = () => showTitle(ui, () => showMenu(ui, launch), () => mpMenu(), (bytes) => watchReplay(bytes), { slot: (sl) => void loadSlot(sl), file: (b) => void loadGame(b) }, () => storyHub());

  // ------------------------------------------------------------------ story mode: the island map (claude/story/02-spec)
  function storyHub(): void {
    history.replaceState(null, '', location.pathname);
    showStoryHub(ui, (st) => launch({ mode: 'story', story: st, mission: 'meadow', species: 'termant', borrowed: [], ais: [], style: 'meadow', quality: settings().quality }), () => title());
  }

  // ------------------------------------------------------------------ saved games (Phase 14)
  const loadSlot = async (slot: SaveSlot) => {
    const rec = await getSave(slot);
    if (slot === 'import') void deleteSave('import');
    if (!rec) {
      title();
      return failToast('That save is no longer here (saves live in this browser only).');
    }
    await loadGame(rec.bytes);
  };
  const failToast = (text: string) => {
    const t = document.createElement('div');
    t.className = 'load-error';
    t.textContent = text;
    ui.appendChild(t);
    setTimeout(() => t.remove(), 6000);
  };
  const loadGame = async (bytes: Uint8Array) => {
    const wait = loading('Opening the saved colony…');
    let snap: Awaited<ReturnType<typeof decodeSave>>;
    try {
      snap = await decodeSave(bytes);
    } catch (e) {
      wait.remove();
      title();
      return failToast(e instanceof Error ? e.message : String(e));
    }
    setTimeout(async () => {
      const qc = settings().quality;
      let s: GameSession;
      try {
        s = new GameSession(canvas, { snapshot: snap.snapshot }, startQuality(qc, AUTO_START), snap.header.local);
      } catch (e) {
        wait.remove();
        title();
        return failToast(`This save could not be opened${snap.header.build !== BUILD_ID ? ' (it is from another version of the game)' : ''}: ${e instanceof Error ? e.message : String(e)}`);
      }
      await prewarm(s, wait);
      s.build = BUILD_ID;
      s.autoQuality.choose(qc);
      (window as unknown as { __session: GameSession }).__session = s;
      (window as unknown as { __ui: GameUI }).__ui = new GameUI(s, ui);
      new DebugOverlay(s, ui);
      wait.remove();
      s.onEvent?.({ t: 'message', text: `Loaded: ${snap.header.title}, ${Math.floor(snap.header.time / 60)} min in.`, kind: 'good' });
      if (q.get('worker') !== '0') s.useWorker();
      s.start();
      setTimeout(() => ((window as unknown as { __ready: boolean }).__ready = true), 800);
    }, 30);
  };

  // ------------------------------------------------------------------ replays (brief Part F)
  const watchReplay = (bytes: Uint8Array) => {
    let r: ReturnType<typeof decodeReplay>;
    try {
      r = decodeReplay(bytes);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
      return title();
    }
    const wait = loading('Loading the replay…');
    setTimeout(async () => {
      const s = new GameSession(canvas, r.snapshot ? { snapshot: r.snapshot } : r.header.setup!, mpQuality, r.header.local);
      await prewarm(s, wait);
      s.autoQuality.enabled = !q.get('q');
      if (q.get('worker') !== '0') s.useWorker();
      s.playReplay(r.commands, r.header.ticks, r.header.finalHash);
      (window as unknown as { __session: GameSession }).__session = s;
      (window as unknown as { __ui: GameUI }).__ui = new GameUI(s, ui);
      new DebugOverlay(s, ui);
      wait.remove();
      s.onEvent?.({ t: 'message', text: `Watching a replay (${Math.floor(r.header.ticks / 1200)} min ${Math.floor((r.header.ticks % 1200) / 20)} s). Orders are off; speed keys work.`, kind: 'info' });
      s.start();
      (window as unknown as { __ready: boolean }).__ready = true;
    }, 30);
  };
  const mpMenu = (error = '') =>
    showMultiplayerMenu(
      ui,
      { create: (name, local) => void createGame(name, local), join: (name, code, local) => void joinGame(name, code, local), lanHost: (name) => lanHost(name), lanJoin: (name) => lanJoin(name), back: title },
      error,
    );

  // ------------------------------------------------------------------ multiplayer (brief Part E)
  const loading = (text: string) => {
    const el = document.createElement('div');
    el.className = 'loading';
    el.textContent = text;
    ui.appendChild(el);
    return el;
  };
  const peerId = () => 'tab-' + Math.random().toString(36).slice(2, 10);

  // ?netsim=150,20,0.01: add latency (ms round trip), jitter (ms) and loss to this client's connection
  const netsim = (t: Transport): Transport => {
    const v = q.get('netsim');
    if (!v) return t;
    const [lat, jit, loss] = v.split(',').map(Number);
    return new NetSimTransport(t, { latency: lat || 0, jitter: jit || 0, loss: loss || 0 });
  };

  const openLobby = (raw: Transport, room: string, name: string, token: string, local: boolean) => {
    const transport = netsim(raw);
    const lobby = new Lobby(transport, room, name, token);
    // the host starts on the first authored map (the old random styles left the menus with the five maps)
    if (lobby.isHost && !lobby.settings.map) lobby.settings.map = PLAYABLE_MAPS[0];
    // LAN host: each open slot gets an Add player button (a connection-code exchange)
    const addPlayer = raw instanceof ManualRtcTransport && raw.isHost ? (slot: number) => void openHostDialog(ui, raw, slot, { title: `Add player ${slot + 1}` }) : undefined;
    const view = new LobbyView(
      ui,
      lobby,
      local,
      () => {
        transport.close();
        view.close();
        history.replaceState(null, '', location.pathname);
        mpMenu();
      },
      addPlayer,
    );
    lobby.onStart = (info) => {
      view.close();
      // Build the match after this message handler returns: the lobby keeps whatever arrives meanwhile.
      const wait = loading(info.kind === 'start' ? 'Founding the colonies…' : 'Rejoining the match…');
      setTimeout(() => {
        void startMatch(info, lobby);
        wait.remove();
      }, 30);
    };
  };

  // PeerJS is loaded only for online games: on import it probes WebRTC with an RTCPeerConnection
  // configured with its default STUN and TURN servers (and installs a WebRTC shim), which LAN play
  // must never do.
  const onlineTransport = async (room: string, isHost: boolean): Promise<Transport> => {
    const [{ PeerTransport }, { onlineIceServers }] = await Promise.all([import('./net/peerTransport'), import('./net/relay')]);
    const t = new PeerTransport(room, isHost, await onlineIceServers());
    await t.ready;
    return t;
  };

  const createGame = async (name: string, local: boolean) => {
    const room = roomCode();
    const wait = loading('Creating the game…');
    try {
      const transport = local ? new BroadcastChannelTransport(room, peerId(), true) : await onlineTransport(room, true);
      wait.remove();
      openLobby(transport, room, name, newToken(), local);
    } catch (e) {
      wait.remove();
      mpMenu(e instanceof Error ? e.message : String(e));
    }
  };

  const joinGame = async (name: string, room: string, local: boolean) => {
    // the same token comes back after a reload, so a dropped player gets their colony back
    const key = `ud-token-${room}`;
    let token = '';
    try {
      token = sessionStorage.getItem(key) || '';
      if (!token) sessionStorage.setItem(key, (token = newToken()));
    } catch {
      token = newToken();
    }
    history.replaceState(null, '', `${location.pathname}?room=${room}${local ? '&local=1' : ''}`);
    const wait = loading(`Joining game ${room}…`);
    try {
      const transport = local ? new BroadcastChannelTransport(room, peerId(), false) : await onlineTransport(room, false);
      wait.remove();
      openLobby(transport, room, name, token, local);
    } catch (e) {
      wait.remove();
      history.replaceState(null, '', location.pathname);
      mpMenu(e instanceof Error ? e.message : String(e));
    }
  };

  // ------------------------------------------------------------------ LAN play: connection codes, no servers
  /** The token that gives a LAN player their colony back after a reconnect (kept for this tab). */
  const lanToken = (): string => {
    try {
      let t = sessionStorage.getItem('ud-lan-token') || '';
      if (!t) sessionStorage.setItem('ud-lan-token', (t = newToken()));
      return t;
    } catch {
      return newToken();
    }
  };
  const lanHost = (name: string) => {
    installLanGuard();
    openLobby(ManualRtcTransport.host(), 'LAN', name, newToken(), false);
  };
  const lanJoin = (name: string, rejoin = false, message = '') => {
    installLanGuard();
    try {
      sessionStorage.setItem('ud-lan-name', name);
    } catch {
      // private mode
    }
    showLanJoin(ui, {
      rejoin,
      message,
      connected: (t) => {
        history.replaceState(null, '', location.pathname);
        openLobby(t, 'LAN', name, lanToken(), false);
      },
      back: () => {
        history.replaceState(null, '', location.pathname);
        mpMenu();
      },
    });
  };
  /** A LAN player who lost the host comes back through the join screen (the tab keeps its token). */
  const lanRejoinPage = (why = '') => {
    const qual = q.get('q');
    location.href = `${location.pathname}?lanjoin=1${why ? `&why=${why}` : ''}${qual ? `&q=${qual}` : ''}`;
  };

  const mpQuality = (q.get('q') as 'low' | 'medium' | 'high' | null) || AUTO_START;
  const startMatch = async (info: StartInfo, lobby: Lobby) => {
    const transport = lobby.transport;
    let s: GameSession;
    let net: NetGame;
    if (info.kind === 'start') {
      s = new GameSession(canvas, info.msg.setup, mpQuality, info.msg.you);
      s.useWorker();
      net = new NetGame(transport, info.msg.you, info.msg.slots, s.sim, { delay: info.msg.delay });
    } else {
      // back in a match in progress: the host's snapshot, then fast-forward
      s = new GameSession(canvas, { snapshot: info.snapshot }, mpQuality, info.msg.you);
      s.useWorker();
      net = NetGame.fromResync(transport, info.msg, s.sim);
    }
    for (const [from, data] of lobby.takeBuffered()) net.receive(from, data);
    // dropped while still connected (too slow): come back the way a reconnecting player does
    const lan = transport instanceof ManualRtcTransport ? transport : null;
    net.onSelfDropped = () => setTimeout(() => (lan ? lanRejoinPage('dropped') : location.reload()), 1500);
    s.autoQuality.enabled = !q.get('q');
    s.attachNet(net);
    const w = window as unknown as { __session: GameSession; __net: NetGame; __ready: boolean };
    w.__session = s;
    w.__net = net;
    (window as unknown as { __ui: GameUI }).__ui = new GameUI(s, ui);
    new DebugOverlay(s, ui);
    new NetHud(
      s,
      ui,
      () => {
        net.close();
        location.href = location.pathname;
      },
      lan
        ? lan.isHost
          ? { reconnect: (slot) => void openHostDialog(ui, lan, slot, { title: `Reconnect ${net.slots[slot]?.name || `player ${slot + 1}`}` }) }
          : { rejoin: () => lanRejoinPage() }
        : {},
    );
    const wait = loading('Preparing the colony…');
    await prewarm(s, wait);
    wait.remove();
    s.start();
    setTimeout(() => (w.__ready = true), 800);
  };

  // ?story=1: the island map (a level's end screen comes back here); ?story=<level>[&diff=…&loadout=…]: that level
  const storyParam = q.get('story');
  if (storyParam === '1') return storyHub();
  if ((STORY_LEVEL_IDS as readonly string[]).includes(storyParam ?? '')) {
    const level = storyParam as StoryLevelId;
    const cs = campaign();
    const diff = (q.get('diff') as NonNullable<MenuChoice['story']>['difficulty']) || cs.difficulty[level] || 'normal';
    const loadout = (q.get('loadout') || '').split(',').filter(Boolean);
    launch({ mode: 'story', story: { level, difficulty: diff, loadout }, mission: 'meadow', species: 'termant', borrowed: [], ais: [], style: 'meadow', quality: (q.get('q') as MenuChoice['quality']) || settings().quality });
    if (!q.get('shot')) history.replaceState(null, '', location.pathname);
    return;
  }

  // ?load=slot: the pause menu's Load restarts the page into a save
  const loadParam = q.get('load') as SaveSlot | null;
  if (loadParam) {
    history.replaceState(null, '', location.pathname);
    void loadSlot(loadParam);
    return;
  }
  const room = q.get('room');
  if (q.get('lanjoin')) {
    let name = savedName() || 'Player';
    try {
      name = sessionStorage.getItem('ud-lan-name') || name;
    } catch {
      // private mode
    }
    const why = q.get('why') === 'dropped' ? 'The host’s game stopped waiting for you (your connection stalled) and the AI is running your colony.' : '';
    lanJoin(name, true, why);
  } else if (room && /^[A-Za-z]{6}$/.test(room)) void joinGame(q.get('name') || savedName() || 'Player', room.toUpperCase(), !!q.get('local'));
  else title();
}
