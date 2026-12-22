# Underground Dominion — Design Document

A 3D ant colony management / real-time strategy game. Grow a colony from a single
queen in an underground nest, build it out of hexagonal brood tiles, and command
its ant groups through five pheromone markers against rival colonies, predators and
bosses. Every creature is a real species and must look, move and behave like it.

> **Revision 2026-10-24 — change of plans.** The nest is now a flat plane seen from
> above (not a vertical cross-section). The old "chambers you expand" model is
> replaced by the **hex brood tile system**, and the old rally flags by **five
> numbered markers** commanded from a drag-and-drop **marker panel**. Sections 2,
> 3.4, 3.6, 3.7, 3.8, 3.10, 4, 5 and 6 below describe the new design. See
> `CHANGE_PLAN.md` for what was kept, refactored and replaced.

Everything is made for the game in code: models, textures and music at load, the sound effects rendered offline by `tools/audio/sfx` into `public/audio` (audio v3). No downloaded assets.

---

## 1. Technology and layout

TypeScript + Three.js (r186) + Vite. Runs in any WebGL2 browser.

```
src/
  core/     game loop (fixed 20 Hz sim tick + interpolated render), time scaling,
            event bus, seeded RNG, save/load, settings, profile (mission medals)
  sim/      pure simulation, no Three.js imports:
            state.ts (SimState + entity types), colony.ts, ant AI, brood, digging,
            foraging, pheromones, flow fields, spatial hash, combat, creatures AI,
            bosses, rival-colony utility AI, species definitions
  world/    terrain heightfield + map generation, nest grid, nest generation
  render/   scenes, cameras, lighting, post-processing, procedural textures,
            materials, ant models (GPU-animated instancing), creature rigs,
            top-down nest terrain + tile floors, props, grass, effects, overlays
  ui/       DOM UI kit: top bar, nest tabs, minimaps, marker panel (drag and
            drop), build panel, in-world marker labels, menus, tooltips, settings
  modes/    sandbox, skirmish, outdoor missions
  audio/    Web Audio engine (effects from public/audio, ambience, adaptive music)
  game/     GameSession (input, views, the replica World), commands issued by
            the player, where the simulation runs (LocalSim / WorkerSim), replays
  worker/   the simulation Web Worker, its message protocol and frame builder
  net/      multiplayer: transports, wire format, lockstep, the running match,
            lobby, match setup
docs/creatures/   biological reference note per species (written before modelling)
tests/            headless simulation tests (vite-node)
tools/            headless screenshot harness (Playwright) for visual review
```

The sim never imports from `render/`, `ui/` or `audio/`. Those read the sim state
each frame and consume sim events from the event bus. This keeps the sim
testable headless and serializable for saves.

**Working rule (2026-10-24, multiplayer upgrade): every new gameplay system must
be deterministic and change the simulation only through commands.** That means:
- seeded `w.rng` and `sim/dmath.ts` only;
- no wall clock, no hidden module state, and no reads of UI or render state;
- every player action is a `sim/commands.ts` command.

`tools/check-determinism.ts` enforces the mechanical part in `npm test`, and the determinism test (§8) catches the rest.

## 2. Units, spaces and coordinates

* **1 world unit = 1 millimetre.** Real body sizes are used directly:
  Solenopsis worker ≈ 3 mm, Lasius worker ≈ 4 mm, Formica rufa worker ≈ 7 mm,
  Atta soldier ≈ 15 mm, wolf spider ≈ 18 mm body, stag beetle ≈ 60 mm,
  Scolopendra ≈ 200 mm. Bosses are shown at 1.2–2× real size.
* Every mobile entity lives in a **space**: the shared **surface** (space 0),
  or one of up to six **underground areas** (3.12). A colony's home nest is
  space `colony + 1`; neutral caves and lairs get spaces from 64 (`CAVE_BASE`). Positions are 2D plane coordinates `(x, y)`
  and **both spaces are horizontal planes seen from above**:
  * surface: `(x, y)` maps to world `(x, terrainHeight(x, y), y)` (y = world z);
  * nest: `(x, y)` maps to world `(x, nestFloorHeight(x, y), y)` in the nest
    scene. Undug soil is a raised plateau; ants only walk on the dug floor.
* Each nest has **one entrance**: a wide 7-hex "flower" in the nest plane whose floor
  climbs out of view toward the surface, joined to the queen's chamber by a passage. On
  the surface the colony's anthill has **three holes**, all leading into it (3.12b). Ants
  walk up the flower and come out of one of the holes (and the reverse). Digging never
  makes another entrance (since 2026-11-01).
* The nest hex grid's radius scales with the species (≈ 3 workers wide; see 3.7),
  so ants stay at real size while tile counts are the same for every species: R =
  1.5 × the basic worker's length × `NEST_HEX_SCALE`, within 5–11 mm × it (`hexRadiusFor`;
  the scale was 1.25 from 2026-11-01, **1.10** since 2026-11-02 at the user's request).
  A save keeps the hex size it was made with.

## 3. Simulation core

### 3.1 Loop
`core/loop.ts` runs the sim at a fixed **20 ticks/s**.
- In single-player the rate is scaled by game speed (0.25×–8×; at high speed several ticks run per frame, capped per frame to avoid a spiral of death).
- In multiplayer each tick runs only when every player's commands for it have arrived (lockstep, §8). The loop then waits, and keeps up to 250 ms of debt to catch up.
- The simulation runs in a Web Worker (`worker/simWorker.ts`). The main thread holds a replica World updated from the worker's per-tick frames, and renders it by interpolating each entity between its previous and current tick position and heading. Alpha comes from the time since the latest frame arrived.
- The screenshot harness (`?shot=1`), tests and `?worker=0` run the simulation in the main thread instead (`LocalSim`).

### 3.2 State (`sim/state.ts`)
`SimState` is plain data (JSON serializable). Entities reference each other by
numeric id, never by object reference.

| Collection | Contents |
|---|---|
| `colonies` | species, food, foodCap, popLimit, castes available, **tiles**, **groups**, entrances, **markers[5]**, aggression, stats, AI flag |
| `ants` | id, colony, caste, **home tile**, space, pos/prev pos, heading, speed, hp, state machine fields, carried item, grapple link, venom stacks, alarm level, crop (liquid food), age |
| `brood` | id, colony, stage (egg/larva/pupa), caste, **tile it is raised on**, progress, fed, position (nest), carrier |
| `creatures` | id, kind, pos, heading, hp, AI state, latched ant ids, phase (bosses), territory |
| `food` | id, kind (insect, seed, fruit, honeydew, leaf, corpse), amount, mass, space, pos, carriers |
| `nests` | per colony `NestGrid` (hex soil, dig designation, fine walk raster, its entrance: flower hexes and ramp spine) |
| `phero` | surface pheromone grid: per-colony trail channel, shared alarm channel |
| `waves`, `mode` | scripted encounter state, objectives, timers |

Hot loops avoid allocation; arrays are compacted on death at the end of a tick.

### 3.3 Spatial queries
`sim/spatial.ts`: uniform spatial hash per space (cell 8 mm), rebuilt every tick
(O(n)). Used for neighbour avoidance, target search, antennation encounters,
alarm spread and grapple checks.

### 3.4 Navigation
* **Nest:** weighted shortest-path fields over the fine walk raster of the nest
  plane (`sim/flow.ts`), shared per destination: a tile type, the entrances,
  the dig frontier, or the hex an ant is heading for (it steers straight in once
  inside).
  - Nest cells only ever change from soil to air during play, so a field is *extended* from the grid's dug-cell log rather than recomputed.
  - Step costs are multiples of 1/32 and distances are exact in float32, so an extended field is bit-identical to a fresh one. Caches stay a pure function of the state, and the determinism test audits this.
  - At most 64 fields are kept per map (least recently used are dropped).
  - Ants descend the gradient. Invaders path to the queen through the real tunnel layout, so narrow tunnels become chokepoints.
* **Surface:** open ground; ants climb over litter. Water is impassable.
  A per-colony home distance field on a coarse grid (4 mm) gives path
  integration back to the nearest entrance. Marker distance fields are cached
  per marker. Local steering: separation from neighbours, wander, pheromone
  gradient sampling with three forward antennal sensors.

### 3.5 Pheromones (`sim/pheromones.ts`)
Surface grid (2 mm cells). Channels:
* **trail[colony]** — laid by foragers returning with food (strength ∝ food
  quality); evaporates exponentially; mild diffusion. Outbound foragers follow
  trail gradient weighted toward increasing home distance; inbound use the home
  field. Depleted sources stop being reinforced and their trails fade.
* **alarm** — emitted by damaged/alarmed ants, fast diffusion, fast decay.
  Ants above threshold enter the alarm response.
The nest grid has its own alarm channel for invasions.

### 3.6 Ant state machine (`sim/antAI.ts`)
`idle, groom, scout, followTrail, collect, carry, return, dig, haulSpoil, nurse,
carryBrood, tendQueen, trophallaxis, tendAphids, cutLeaf, garden,
rally, defend, attack, grapple, climb, flee, enterNest, exitNest, dead`
(co-op hauling, necrophoresis and the army-ant bivouac were removed on 2026-10-25).

**Nest jobs (Revision 2, `sim/jobs.ts`).**
- All nest work is done physically by **workers**; soldiers never take nest jobs.
- Each colony keeps a **job board**. Job types, in strict priority order:
  1. **Dig**: a marked soil hex. Up to 2 workers per hex.
  2. **Build**: a planned tile. Upgrade and delete jobs are build jobs too. One worker each.
  3. **Spawn**: pull an egg from the tip of the queen's abdomen and carry it to a brood tile. One worker each.
- **Points.** Every dig, build, upgrade or delete job needs **6 completion points**. A worker adds **2 / 4 / 6 points per second** at tile level 1 / 2 / 3 (nanitics count as level 1). A thin progress ring shows over a hex while it is being worked.
- **Who takes what.** Workers in the **home column** take any job anywhere in the nest. Workers whose group is out at a marker take only jobs within their marker's radius (when that marker is in the nest).
- **On the job.** A worker ignores food and enemies until the job is finished or cancelled.
- **Reachability.** A job is reachable only if its hex touches dug floor that the worker can path to; unreachable jobs wait.
- **Cancelling.** Clicking a marked hex again cancels its job.
- **Throughput.** More workers in the home group means faster rebuilding and respawning (tooltips say so).

**Other home behaviour.**
- **Home workers stay inside (EotU; user decision 2026-10-24, §9.4-6).** With no job to do they carry floor food (seeds from refunds, dropped loads) to storage, tend gardens and rest on their tiles. Food is gathered only by groups sent to markers. The one exception is Lasius *mass recruitment*: while it runs, idle home workers pour out to forage round the nest.
- Home soldiers guard the nest.
- Ants whose group is at a marker run the **marker behaviour** instead (3.9).

Behavioural texture (required for realism): walking happens in bursts with
pauses; scouts zigzag with correlated random turns; trail followers walk
straight with antennae low; ants that meet antennate; idle ants groom
(antenna through front-leg strigil, leg rubbing); occasional trophallaxis;
workers pull eggs from the queen's abdomen and carry them to the brood tiles.

**Foraging (Phase 7).**
- **A full store stops the gathering** (EotU; user note 2026-11-02 12:06; `sim/stores.ts`). While the food store is full, foragers at a marker collect nothing and hold the marker like fighters, home foragers (Lasius mass recruitment) and haulers stand down, aphid tenders stop milking, and a load already carried is still brought home. Leafcutters keep cutting while their fungus garden has room; the garden turns leaves into food only while the food store has room, so it fills and then the cutting stops too. The player is told once each time the stores fill.
- **Finding food.**
  - Food is found by odour: the detection radius grows with the item's size (seeds the least).
  - Each scout leaves the nest with a heading of its own (directional persistence, biased outward). It searches for up to 110 s before giving up.
- **Memory.** A forager remembers its source (`tk`) and walks straight back to it after delivering:
  - 1 / 9: a food item;
  - 2 / 8: a leafy plant;
  - 5 / 7: an aphid colony.
  - Combat uses 3 (ant target) and 4 (creature target).
- **Trails.** Returning foragers lay trail in proportion to what is left at the source.
- **Species foraging** (`sim/speciesAI.ts`):
  - *Leafcutters* (Atta medias) also cut leaves; every caste collects ordinary food (user note). Within a marker's area they smell plants from 110 mm, cut a body-sized fragment (~3.5 s of sawing), carry it to a fungus garden and go back.
  - *Honeydew* (Lasius, Formica workers): ants stroke an aphid colony until the crop is full. A crowded colony is skipped, and a tended colony is claimed for 30 s.
  - The crop's fullness swells the rendered gaster.
- **Trophallaxis.** It has its own partner field and contact timer. Liquid foragers hand part of their crop to a resting nestmate at the store (forager → receiver).
- **Harvest (2026-10-25, replaces co-op hauling).** Each ant takes its own load from a source: its caste's carry × its level (×1, ×1.25 at level II, ×1.5 at level III, `BALANCE.levelCarry`). A small item it can lift goes whole; anything bigger shrinks as the ants harvest it.
- **Corpses (2026-10-25, replaces necrophoresis).** A dead ant falls over (0.5 s), then lies as food for **enemies only** for 2 s; a dead termite is food for any ant for 7 s. Then the body sinks into the ground (0.6 s) and is deleted. Creature carcasses are unchanged (`BALANCE.corpse`).
- **Map support.** Every nest gets an aphid-infested plant and a leafy plant within reach.
- **Respawn.** Surface food respawns toward a target *amount* (12 per 100 cm²), not an item count.

### 3.7 Colony: the hex tile system (`sim/tiles.ts`, `sim/colony.ts`, `sim/brood.ts`, `sim/balance.ts`)

All numbers below are defaults in **`sim/balance.ts`**, the single tuning file.

The nest floor is laid out on a hidden **flat-top hex grid**, shown only while placing tiles or with the grid overlay. Hex radius = 1.5 × the species' worker length, clamped to 5–11 mm. Tiles can only be placed on fully dug hexes.

**Queen's chamber**
- 7 **queen tiles**: the queen's hex and its six neighbours.
- They cannot be built, upgraded or deleted.
- Each queen tile is a **brood tile for one nanitic worker** (the queen's first brood: a smaller, weaker worker of the species) and a **food store holding 10**.
- A colony starts with the queen and **3 workers**.
- **Failsafe:** if the colony has no workers and no food, one nanitic is born for free.
- The queen only makes eggs. **Every queen of every species stays exactly where she was placed and never fights back** (2026-10-25): she takes the damage and lays until the game ends or she dies. She is immune to knockback and stuns, and her death loses the colony. The screen edges flash red while she is below 25% health.

**Tile types** (build cost / hatch cost)

| Tile | Costs | Notes |
|---|---|---|
| Worker brood | 10 / 2 | Workers, minims, medias, nanitic-sized castes. |
| Soldier brood | 25 / 5 | Formica and fire-ant majors. |
| Heavy (major) brood | 150 / 15 | Atta and Eciton soldiers. |
| Food storage | 5 | Holds **10 / 40 / 100** at levels 1 / 2 / 3. |
| **Highway** | 5 | Ants move **+10 / 20 / 25%** at levels 1 / 2 / 3. Looks like packed, worn earth. |
| Species tiles | — | Fungus garden (Atta), root-aphid pasture (Lasius), thatch (Formica), sun-warmed brood mound (Solenopsis). Same rules; per-level effects in balance.ts. |

**Placement and grouping**
- **Placing a tile takes its food at once** and creates a planned tile (a ghost on the floor) with a build job; a worker builds it. **A tile the colony can't afford can't be placed** (the button's cost turns red, the ghost shows red and says "Not enough food: needs N"). Cancelling a plan (clicking it again, or Delete) gives the food back in full; what no longer fits in the store lies on the tile as seeds for the workers to carry in. (EotU; user note 2026-11-02 12:06. Until then the food was paid when the worker finished, and the job waited when there wasn't enough. Plans saved before the change still pay when finished: save migration, `Tile.paid`.)
- Adjacent tiles of the same type (and caste) form a **chamber**. All living ants of a brood chamber form one **control group**: one card in the marker panel, starting in the home column. Splitting a group means splitting the chamber by deleting tiles between.

**Population**
- Shown as **workers active / max** and **soldiers active / max**. Max = the brood capacity of that role's tiles; the queen is not counted.
- Per-tile capacity is 1, but balance.ts may give 2 at level 3 (fire-ant minors).
- Modes may cap the number of brood tiles.

**Spawning and egg delivery** (core loop)
1. The queen **always has an egg ready inside her** (EotU; user note 2026-10-25: "they should get eggs out of the queen no matter what"); nothing piles up beside her. Until 2026-10-25 she made one every few seconds (`eggInterval`, now unused) and spawn jobs were capped at the eggs on hand + 2, so only a couple of workers fetched eggs while brood tiles stood empty. Growth is set by the brood tiles, the workers carrying eggs and the food the larvae eat (25-minute AI economies came out within a few ants of before).
2. Every empty brood tile creates a **spawn job**, and every one gets a free home worker at once. The worker walks to the **tip of her abdomen** (EotU), takes one of five places on an arc round it, works an egg free (0.6 s, `BALANCE.eggPullSec`), and carries it in its mandibles (carry pose, head raised) along the nest paths to the tile.
3. The egg is set down in the tile's centre; the tile is **incubating**.
4. The larva grows on the tile over the caste's grow time, **only while the colony has food**. The hatch cost is drawn gradually. With no food, growth pauses and the status line reads "The colony is starving. There is not enough food to feed the new brood."
5. At 100% it hatches into an adult of the tile's caste, standing on the tile and joining its group.
6. **Pre-staging:** right after a hatch, a spawn job delivers a new egg to the same tile. That larva grows to **50% and pauses** while the tile's ant lives. When the ant dies, it resumes, so replacements come faster than a fresh spawn.
7. A tile incubates one egg or larva at a time.

Edge cases:
- If the carrier is killed, the egg drops on the floor and another worker finishes the job.
- Enemies can destroy or steal larvae; the tile then has a short cooldown.
- Deleting a tile kills its ant and drops its larva as food.

**Upgrades** (the only upgrade system)
- **Applying.** The **Upgrade tool** marks an upgrade job; a worker completes it (6 points). It costs the tile's build cost, **taken when the job is marked** (refused when the colony can't afford it; given back when it is called off or replaced by a delete; `Tile.upPaid`). Max level is 3.
- **Upgrade points.** A tile needs **6** to reach level 2 and **12** to reach level 3. Points come from its neighbours:
  - each adjacent tile **of the same type** adds 1 / 2 / 3 (its level);
  - each adjacent **soil/wall** hex adds 1;
  - each adjacent **highway** adds 1 / 2 / 3 (its level) to any tile;
  - a highway receives the level of every adjacent built tile.
- **Chamber shape.** Inner tiles of big chambers upgrade best. A **19-tile hexagon** (centre plus two rings) walled by soil can be taken entirely to level 3, inner tiles first (verified by test). Edge tiles of small chambers cannot.
- **Short of points.** The message reads "The workers have done all they can to prepare this brood chamber."
- **Effects**
  - **Brood tiles:** the ant's level rises: hp ×1 / 1.25 / 1.5, damage ×1 / 1.2 / 1.4, speed ×1 / 1.05 / 1.1, job speed 2 / 4 / 6. It is fully healed. Its size grows slightly and a rank pip shows on the info card. Level 3 gives a caste perk: soldiers/majors spray acid 40% farther (formicines) or stun on bite (heavies); workers carry 50% more.
  - **Storage:** 10 / 40 / 100.
  - **Highways:** 10 / 20 / 25%.
  - **Species tiles:** see balance.ts.
- **Delete tool.** It downgrades a tile one level at a time, healing its ant. At level 1 it removes the tile: the ant dies, and **two-thirds of the build cost** is dropped as seeds that workers carry to storage.

**Nest movement**
- Ants move **35% slower on any built tile**, at normal speed on bare floor, and faster on highways.
- Nest pathfinding is a **weighted Dijkstra** over the cell grid, with costs from these speed factors. Ants therefore prefer highways and walk round chambers when that is quicker.

**Tile info overlay** (toggle under Missions)
- It shows level pips, upgrade points have/need and incubation progress on every tile.
- With the Upgrade tool, hovering a tile highlights its neighbours with the points each gives.

### 3.8 Combat (`sim/combat.ts`, Phase 8)
Units: hp, damage, attack interval, armor, speed, range, mass, grip.

**Damage types**
* **Bite**: melee. Armour subtracts from each bite, floored at 30%.
* **Formic acid** (Formica, Lasius, Mimic Ant): a ranged jet that mostly ignores armour (75% floor, a quarter of the armour applies).
* **Sting** (Solenopsis, Eciton): each sting adds a venom stack, up to 12. The stacks deal damage over time and expire a few seconds after the last sting.

**Grappling and attack slots** (combat v2, 2026-10-31, CHANGE_PLAN §16; first version 2026-10-25; `sim/slots.ts`, `BALANCE.combat2`)
* **Only a limited number fight one target** (EotU). Its slots are sized by its outline: n = ⌊P / (0.28 La × 5.6)⌋, clamped 2–24, P the line the attackers' centres stand on (the outline pushed out by half the attacker's length). A worker has room for 3 attackers of its own size, a 16 mm ground beetle 6–9 round it, a titan 24; smaller attackers get more; a queen at least 8.
  - Ants: n equal sectors of **world angle** round the victim (a victim turning does not swing its attackers round it). Creatures: n places evenly along the body outline (a capsule per kind), in the creature's frame.
  - **Under large creatures** (EotU): an ant that fits under a creature (combat v2.2, below: its model's height against the creature's model's clearance where it stands) walks and fights under it — the body does not push it, only its feet push ants aside — and has a second ring of slots under the body edge, among the legs. (Combat v2 took every ant as 0.3 × its length tall and one belly height per kind, `combat2.clearance`, still the fallback for a kind without model data.)
* **Stop at reach, no overlap.** A victim ant's outline is an ellipse (half its length along, 0.14 of it across). An attacker holds where its front half (0.5 − 0.08 of its length) meets that outline in its slot's direction: head to the outline, only the mandibles over. Two ants going for each other meet **head to head** at 0.46 × their summed lengths. A grappler latches where it stands within its slot, at the hold distance (not inside the foe's outline), and is then **anchored** (combat v2.1, below) — it walks into place, it never snaps.
* **Reserved on approach.** Closing in (within 2.5 body lengths), an ant reserves a free slot (`Ant.rsv`), the one where it is if that is free, else the nearest; the holders and reservers of each target are gathered once a tick in `World.tickCache`, ants in id order, so two ants never head for the same slot. A slot round the far side of a foe that stands is reached by **going round** (combat v2.1, below); a foe still moving is kept up with on the ant's own side.
* **Overflow** (EotU). Choosing a foe, each nestmate already on it counts heavily (× 1 + 2.5 per attacker on the squared distance), so a clash breaks into 1v1 and 2v1 duels; a foe with every slot taken is chosen only when no foe in sight has room (the waiting spread by the same crowd count). Then the ant **waits in a loose crowd** from just inside a ring a personal space out to 3 of its lengths beyond it, standing where it stopped, facing the fight, and checks every 0.5 s for a free slot or another foe with room; waiting ants keep a body length from each other (not a personal space) and a personal space from teammates fighting. **Focus fire:** a marker within 6 mm of the foe (an order: its full ring is worth waiting in, no crowd penalty); the side outnumbering the foes in sight 4 to 1 only drops the crowd penalty — full foes are still passed over while another has room (2026-10-31, CHANGE_PLAN §19: with it, every ant took the nearest foe and dozens waited shoulder to shoulder on an exact ring round one ant, stepping back on to it as they were pushed — a slow spiral). A bitten ant turns on the biter only when its own target is out of reach.
* **Reposition** (EotU): replaced in combat v2.1 by **back off and go round** (below). (v2: an attacker that had not come 0.1 body lengths closer in 1 s paused 0.5–1 s and sidestepped.)
* **Planted on creatures** (user note, 2026-10-25; anchored since combat v2.1): a grappler stands still on the ground beside the body (or under it) and never swings round with it. It faces the body's middle line (turning only in a bite's wind-up) and bites while it is within reach of its stance. It no longer steps after a body that moves off: a little off, one small step between bites; farther, the hold ends where it stands. A body turning into it, or a creature walking into it, cancels its attack: it plants again at a free place.
* **Spacing** (`sim/separation.ts`). Two allies who are both fighting keep a **personal space** of 1.6 × the larger one's length centre to centre, pushed harder than walking ants (0.8 of the overlap a tick, twice the cap); allies at the slots of one foe are spaced by the slots. Enemies keep only their bodies' radii, so lines meet. Guard lines keep their own spacing (1.9 × the radii). Since combat v2.1 an anchored fighter is never pushed: the one walking takes the whole push (and v2's drifting apart of separate duels is gone: two anchored ants planted with their bodies overlapping take one small step clear instead). Measured (`tools/duels.ts`, arena, 60 Black garden workers v 60 fire-ant soldiers, mean over the clash): before v2 8.3 separate clusters, 11 % of fighters in duels and groups of up to 4, 24 % of bodies overlapping, nearest teammate 0.59 body lengths; combat v2 (seeds 3, 4, 7) 20.2, 31 %, 14 %, 0.99; combat v2.1 13.5–15.2, 16–22 %, 7–9 %, 0.79–0.86 — less spread than v2's drifting duels, half the overlap, and nothing slides.
* Creatures choose which ant to attack with a bias to the front (one straight behind counts as √2 × as far: `creatureFrontBias`), so a ring of ants does not make them swing from side to side.
* Two grapplers on opposite sides **spread-eagle** the victim. A pinned ant cannot move, takes +50% damage, and fights back at half speed.
* Two ants biting each other hold still and face each other.
* **Stable facing.** Fighters turn at most 360°/s and ignore changes under 5°; at near-zero distance they keep their heading. No wobble, no pivoting round a bite. Targets roughly ahead are preferred, and the next target is taken at once when one dies. Closing in from farther than 1.5 body lengths an ant turns while it walks (at least half speed, no tighter than a body length's radius) rather than pivoting (combat v2.1).
* **Room in a fight** (2026-10-25, superseded by the personal space above): fighters kept 1.9 × the separation radius friend or foe and a mild crowd penalty (0.8); measured then (`tools/fightspread.ts`): fighters within half a body of a teammate 88 → 40 %. Creatures are kept apart too: two living creatures closer than their radii (the ones their bites reach from) are pushed apart, teammates to 1.3 ×; foes still bite at that distance.
* **Alarm rush.** An ant with no foe in sight but alarm scent about rushes up the scent's gradient, the heading chosen on its scan tick (every 4th) and walked one tick at a time. It used to take a four-tick step on top of its own walk, so ants that had just won a fight lurched to and fro in the lingering scent (user note 2026-10-25: "a weird glitchy movement"); ants under a marker no longer chase the scent at all — they hold the marker.
* **Hitboxes** (all maths, never meshes; user note 2026-10-25): an ant is a circle (hit radius 0.45 × its length for bites, stings and sprays; a body circle 0.22 × its length for crowding); a creature is a capsule (`bodyHook.body`: half-length along its heading and a radius, per body plan) that ants approach, latch round and are pushed out of, with a bite reach from that outline (2026-10-31, below; it was from its centre); a termite queen's abdomen is a capsule too. F3 (or `?hitboxes=1`) draws them on the ground (`game/hitboxOverlay.ts`).
* **Soft separation** (`sim/separation.ts`, every other tick): ants closer than 0.8 × their body widths are pushed apart gently (capped, shared by mass); creature bodies push out the ants too tall to go under them, and their feet push everyone aside. Anchored ants (combat v2.1: holding, firing, recovering, stepping), hell ants holding prey, a holding sickle-jaw, the pinned and queens push but are not pushed; a creature moves an anchored ant only while it walks, and that cancels the ant's attack. Between teammates the **right of way** decides who gives way (anchored > holding or closing in on a reserved slot > looking for a slot, waiting or going round > the rest), and a teammate's push never moves a fighting ant toward its target. An ant small enough squeezes in under a creature between its teammates' legs. Climbers take no part. Swarms still squeeze through tunnels (`tools/spin-check.ts`).

**Anchored attacks** (combat v2.1, 2026-10-31, CHANGE_PLAN §17, user spec `claude/combat/03-spec-anchor-and-flow-around.md`; `BALANCE.combat21`)
* **What anchors** (`slots.ts anchored`): holding a foe (Grapple, on an ant or planted at a creature), a spray shot from the gaster curling forward to the end of its recovery (formic acid, mortar, rapid sprayer), a shooter holding its range between shots, holding prey, a recovery of 0.3 s after a hold ends (`Ant.anc`), a small planned step (`Ant.stp` to `stx`, `sty`). An anchored ant does not move: nothing steers it, separation never moves it (to others it is a fixed obstacle).
* **Only these move it:** knockback, flings and splash hits (they cancel the attack); its own planned moves — a small step, a lunge, a pounce, being dragged in a wolf spider's jaws; a large creature walking (not attacking) into it, which cancels its attack (it plants again).
* **Facing.** A bite's wind-up is the last 0.25 s before it (`a.cd`); only then does a holder turn toward its foe, at most 3 rad/s. From the bite to the next wind-up its facing is locked. A sprayer turns only before the jet; a shooter holding its range turns at most 2 rad/s.
* **Reach.** A holder checks its distance to its foe every tick (a distance: the foe shifting sideways only needs a turn in the wind-up). Within 0.35 of its length of its hold distance it bites on its timer. Off by up to 0.6 of its length, it takes **one small step** back (0.8 × its walking speed) between bites — not in the wind-up, nor until 0.3 s after a bite — and plants again; in a mutual hold only the higher id steps. Farther, the foe has left reach: the hold ends where it stands, a recovery, then it closes in again. It never slides after its foe. A grip drags on the ant held: it walks at half speed.
* **Planted too close.** Two anchored ants whose bodies overlap (they latched close; neither is pushed any more): the higher id (or the one not pinned) takes one small step clear, round its own foe so it stays in reach (at most 0.3 of its length).
* **Creatures.** Every bite has a **wind-up** (0.3 s, `CS.WindUp`, still, turning at most 3 rad/s toward its ant), the bite (`CS.Attack`: a miss if the ant has left reach — it never follows) and a **recovery** (0.3 s, still, facing locked): hunters (ground beetle, rove beetle — its display is the 0.8 s telegraphed wind-up —, centipedes, spiderlings), the stag beetle's pinch (only standing), the arena's creature-on-creature bites. Splash attacks turn to their aim *before* the wind-up starts (the stag beetle's clamp, the tarantula's lunge, the giant centipede's coil): the area telegraphed at the start of the wind-up is where it lands; lunges and pounces go straight along the heading they had when they sprang. Wind-ups, strikes, recoveries, the slam, the whip, the hair flick, the shake-off: still. A creature backs off only between attacks, and is not moved by other creatures during one.
* **Creature reach** (2026-10-31, CHANGE_PLAN §18, `BALANCE.creatureReach`): measured from the body outline, no longer from the centre. Per kind, how far its jaws, fangs or forelegs reach beyond the outline (× its length) and the strike arc each side of its heading, seen from the front of its body: ground beetle 0.12 / ±1.3 rad, rove beetle 0.12 / ±2.2 (it curls), stone centipede 0.12 / ±2.4 and giant centipede 0.1 / ±2.0 (the head swings round), wolf spiders, spiderlings and the wolf-spider mother 0.35 / ±1.0 and tarantula 0.35 / ±0.9 (front legs and palps), mantis 0.3 / ±0.45 and giant mantis 0.3 / ±0.65 (raptorial forelegs, past the head), stag beetle 0.15 / ±0.6 (the antler tips). An ant is in reach when its centre is within that reach plus half its own length of the outline — an ant planted on it always is. **Reach first:** in reach, a creature stands and strikes — an ant in its arc first, then the most threat, then the one nearest its heading, keeping its target while it stays in reach; an ant with 1.3 × the threat still draws it round (retaliation). One in reach outside the arc it turns to at 3 rad/s, standing — but a long body never turns to an ant planted beside it (it would sweep the others off). Only with nothing in reach does it walk. A bite lands within 1.3 × the reach and arc. The wolf spiders grab an ant in reach without the sprint; the tarantula's fangs come down on its front legs' reach in front of it (the body lurches a tenth of its length); the giant centipede's head strikes an ant in its arc while the body stays; arena creatures reach capsule to capsule. An ant holding a creature steps back between bites when the body comes a little way into its hold distance, and lets go only over 0.6 of its length inside. Measured (`tools/fight-motion.ts`, 40 ants on each creature): creatures walk 0–1 % of their length a second while fighting (was 2–15 %; the wolf spiders 24 and 14, was 122 and 51), turn 0–3°/s (was 9–65; the mantis 15, was 28), and the ants' grips are lost 0.2–10 times an ant-minute (was 1.8–82).
* **Render.** Nothing to change: interpolation adds nothing to a unit that stays put, and ant and creature gaits move only with distance walked (a standing ant settles its feet). Measured on the base (`tools/drift-probe.ts`): holders moved 95–314 % of a body length a second, sprayers 52–117 %, planted ants 33–116 %; now 0, besides planned steps.

**Back off and go round** (combat v2.1; EotU)
* **Blocked** — closing in, no `blockedGain` (0.05) × its length closer in 0.3 s while its target stands (a teammate in front, or anything else in the way): it **backs off** 0.75 of its length over 0.4 s, still facing the fight, turning a little to the side it picks.
* **The side** (`slots.ts pickSide`): more free slots on that half of the ring, minus half the teammates already on the way to the nearest one (`allyWeight`); a side with nothing left over is no way to go (it waits, or picks another foe); ties by its id (odd: counter-clockwise), so neighbours split between both sides. Already going round, it takes the other way. The slot it was making for is remembered (`Ant.bkS` on `bkI`) and not tried again straight away.
* **Going round** (`Ant.garT`, the side `Ant.flk`): it walks a ring a personal space outside the slots (outline + reach + 1.6 × its length; for a creature, along its outline), at walking speed, aiming 0.6 rad ahead, steering round teammates; level with the middle of a free slot it reserves it, closes in and anchors. Half a circle at most each way; stuck on the ring, the other way once; nothing free: another foe with room, or it waits on the outer ring. A slot round the far side of a foe that stands is reached this way (no sidling through the fight); a foe still on the move is kept up with on its own side.
* **Avoidance instead of pushing** (`movement.ts steerAvoid`): closing in, going round and waiting, an ant steers aside round the nearest teammate in its path (2 body lengths ahead, ±0.7 rad, close enough to touch), by up to 0.9 rad, away from the side it is on (dead ahead: by its id). Squads walking to a marker steer round fights on their route the same way.
* Measured: a swarm of 30 charging a 16 mm ground beetle from the west — on the base (v2) 2 held it on the north side and 1 on the south after 5 s; now 4 and 4, and 5 on the far side after 10 s; the longest press into a teammate 0.65 → 0.35 s. In a clash, a teammate's body against an ant's front: 3 → 2 % of closing-in ticks, the longest 0.35 → 0.25 s. Cost: 400 v 400 with four full titans 12.0 → 14.7 ms a tick (target 15).
* **Debug view** `?combatdebug=1` (and the arena panel's *Combat* button; `game/combatDebugOverlay.ts`): a white pin on anchored ants, a red ring on blocked ones, an orange arrow backing off, a cyan arrow along the ring going round, a green line to a reserved slot, and the free (cyan) and taken (amber) slots round every target being fought.

**Unit heights and the under-pass** (combat v2.2, 2026-10-31, CHANGE_PLAN §20, user spec `claude/combat/04-spec-height-and-underpass.md`, research and the table `docs/combat/underpass.md`; `sim/underpass.ts`, `BALANCE.underpass`)
* **Heights from the models** (`tools/height-data.ts` → `sim/heightData.ts`; `tests/underpass.ts` fails when it is stale): every ant morph (termites too) and creature kind standing on flat ground — its height (the body's highest point, no antennae, hairs or legs), the lowest point under its body in three zones along it (rear: gaster; middle: between the legs; front: head and mandibles; the limits per model), its half-width and its feet, as fractions of its length. Regenerate after any model change; the published build (realism + main) is regenerated from its own models.
* **The rule.** A fits under B where it stands when A's height + `margin` (10 %) ≤ B's clearance over it (the zone of B's body over A), in B's pose (`underpass.pose`): a braced bite (Atta majors and soldiers, Eciton soldiers, `underpass.braced`) lowers the front × 0.5; a porter carrying (`underpass.porters`) drops the middle to 0; rearing to spray raises the front × 1.3; dead or flung, nothing fits. Allies (`underpass.allies`) and, by default, enemies (`underpass.enemies`) alike; creatures the same way.
* **Collisions.** A pair where one fits under the other is not pushed apart while it is under the body: only the tall one's feet (circles `footR` × its length, at least `footMinMm`) push the ants under it. At most `stackCap` = ⌊L_B / (`stackLen` 3 × L_A)⌋ (1–`maxStack` 4) stand under one ant at once; the next stays beside it. `Ant.udr`: what an ant is under (an ant's id, a creature's −id; 0 none), written by separation.
* **Pose changes push no one.** One under B that no longer fits (B braced, started carrying) steps out sideways, clear of the body by `stepOut` (0.3) of its length, at the small-step speed — only it moves. Mid-attack it stays until the attack is done, and B's braced front waits to lower (`Ant.fhd`, sim state).
* **Fighting from beneath** (two-layer slots, `slots.ts`). A slot held by one teammate the attacker fits under at that spot is free to it (round creatures on the outer ring, round ants in the sector): two can hold the same place, the small one between the tall one's legs. With every slot round a tall enemy ant taken, a short attacker takes a place under its body (`Ant.gUn`; its sides first, at most the stack), held while it still fits. Reach rules are unchanged: it still has to be in its own reach.
* **Movement.** Avoidance ignores teammates you pass under or that pass under you; in tunnels too. Tall ants do not walk round small ones.
* **Seen and picked.** An ant under a taller unit is outlined through it in its team's colour (`render/game/underOutline.ts`); clicking the same spot again cycles through the units there. `?combatdebug` shows the zones, feet, who is under whom, under slots and step-outs.
* **`Ant.udr`, `fhd`, `gUn`** are set to 0 in `makeAnt`: added only when first used, they gave ants many V8 object shapes and slowed everything that reads ants by about a fifth.
* Measured: see `docs/combat/underpass.md` §7 (walking under: no detour, no shove; creature fights about the same; small ants under tall enemy ants; 400 v 400 + titans within 4 % of `main`).

**Mounting large creatures and titans** (EotU; combat v2, 2026-10-31; first version 2026-10-25; `sim/climbing.ts`, `sim/creatures/climb.ts`, `BALANCE.mount`)
* **Who.** Only ants and termites. Small castes mount large and huge creatures; large castes (7 mm and longer, or flagged `mount: 'large'`: Atta medias and majors, army-ant medias and Soldiers, Formica workers and soldiers, Termant soldiers, fire-ant and nasute majors) mount only huge ones (the bosses); the shooters (Formica mortar and rapid sprayer, nasute soldiers), queens and kings never. Caste cards say which.
* **How many.** A fixed cap per creature class, not by size: titans 12, large creatures 8 — fewer where the creature's authored mount slots run out (a 16 mm ground beetle 2, a wolf spider or rove beetle 3, Lithobius 4, the cutworm 6). And a colony's riders on a creature (counting those walking to a leg) are at most **30 %** of its ants fighting it (riders + ground attackers; ants climbing back down count with the ground force): no ground force, no mounting; when the ground force dies or stops attacking, the longest on the creature (since it got on the leg) climb down first until the ratio holds (`enforceMountRatio`, every tick).
* **Mount bonus.** With riders ≥ half the cap, the creature takes **+25 %** damage from everyone; its health bar (or the boss bar) shows riders / cap and a ✦.
* **The ride.** An ant attacking it with its climb ready takes the free mount slot **farthest from the taken ones** (riders spread front to back, both sides), gets on the nearest leg where it meets it, climbs (1.5 s from the foot), **rides 8 s**, climbs down (1.5 s) and waits **6 s**. Riders use their **basic attack only** — a bite; fire ants also sting; no acid, glue or spray.
* From the first step up to the step off the ant is **untouchable**: nothing damages, flings or targets it — except a titan's **shake-off** (below).
* **Off.** Time up; the marker's no-attacking or no-climbing order (they climb down); the creature dies (they drop off with a harmless tumble); it leaves the map, as a fleeing mantis does (they are lost with it); a titan's shake-off throws them down.
* **Placement** (`tools/climb-data.ts` → `climbData.ts`): per creature, **climbing points** (the feet), **rails** up each climbable leg (foot → ankle → knee → hip, from the model's own legs), **weak points** (neck, thorax–abdomen joint or pedicel, top of the abdomen, pronotum or carapace, leg bases; segment joints on centipedes and the cutworm) and **mount slots** on the body surface round them, each with its surface normal and the weak point it faces, never closer than 1.2 × a 4.5 mm rider. A rider sits belly to the surface, lifted clear, head toward its weak point, on the animated frames (`CreatureRenderer.mountPose`). F3 (or `?climbdebug=1`) draws climbing points (white), rails (green), weak points (magenta) and free / taken slots (cyan / amber).
* In the sim a climber is one transform a tick (root × rest-pose rail or slot); the renderer places it on the **animated** leg or body.

**Large enemies** (combat v2 AI, `sim/creatures/creatureAI.ts`)
* **Threat.** Every hit adds the damage × (1 + the caste's threat) to the biter's entry (`Creature.thr`, at most 8, fading 10 % a second). A creature retaliates against the ant with the most threat in reach, and changes target only for 1.3 × the current one's threat; with nobody threatening in reach it picks as before (the nearest, ahead first; bosses the thickest crowd).
* **Splash attacks are aimed and telegraphed.** Sweeps, slams, clamps, flicks and whips go where the most ground ants are, out of 8 directions round the creature, counted in id order; it turns there first (the stag beetle's clamp, the tarantula's lunge and hair flick, the giant centipede's whip, the mantis strike). Each shows its area and wind-up on the ground; it hits every ground ant in it, knocks them back and flings some, which spreads the swarm out again. Riders are never hit.
* **Shake-off** (titans): once riders reach half the cap, at most every 20 s, a telegraphed 1 s wind-up and every rider is thrown to the ground (stunned, a little hurt): the stag beetle rears and shakes, the tarantula and the wolf-spider mother rear up, the giant centipede thrashes, the giant mantis flares its wings.
* **Backing off.** Surrounded (10 ants within 0.6 of its length) and under half health, a creature backs off 0.15 of its length from the crowd (then 5 s before it does again).
* **Wolf spiders** pounce, bite and **drag** their catch 1.5 body lengths out of the cluster before eating it.
* They can shake off latched ants.
* They turn at a limited rate and never toward an ant latched beside them or riding them (turning toward the ring round it would only spin it); those are bitten where they are or shaken off. Long bodies turn more slowly whatever they do (`maxTurn`: Lithobius 2.5, Scolopendra 1.8, the cutworm 1.2 rad/s).

**Alarm**
* On the surface, damage leaves alarm pheromone. Alarmed ants open their mandibles, raise their gasters and run up the alarm gradient.
* Inside a nest, alarm spreads ant to ant: full alarm within 90 mm of an intruder.

**Aggression toggle** (marker panel)
* *Attack*: ants engage any enemy they detect.
* *Defend only*: outside the home nest, unalarmed ants ignore enemies unless touched.

**Nest invasions**
* **Getting in.** A group sent to a marker in another colony's nest crosses the surface along that colony's own way-home flow field, walks down its ramp, and paths through the tunnels to the marker.
* **Brood raids.** Raiding workers with nothing to fight carry off enemy eggs, larvae and pupae as food (`stats.stolen`).
* **Defence.** While enemies are inside (`World.intruders`, refreshed each second):
  - home soldiers and workers within 70 mm converge on the nearest intruder, so tunnels become chokepoints;
  - the **nest alarm** (`colony.alarmT`, 25 s) calls home-column foragers back from the surface;
  - workers not needed at the fight close in round the queen;
  - nurses keep to the brood.
  - Groups out at markers keep the player's orders.
* **Queens.** Queens are much tougher (500–1200 hp, armour 3–5), so a scouting party cannot assassinate one. They never move or fight back.
* **Kings** (termites and Termants; user note 2026-10-25) are never targeted by ants or creatures, take no damage at all, bite weakly (half a baseline worker's bite for the termite kings, 1 per 1.2 s for the Termant king) and die the moment their queen does (antAI.killAnt); intruders go for the queen. **No nest duties** (user note 2026-11-02): a king never takes a nest job (`isJobWorker`), never forages or follows markers; he walks round his queen inside her seven-tile chamber — every `BALANCE.king.wanderS` (6) s a new spot on a ring round her body (`ringMin`–`ringMax` of his length out, `step` rad further round than the last, a hash of his id and the time, so no random draws), at `walkMul` of his speed, standing there tapping and grooming her until the next — and bites intruders inside the chamber; he never leaves it (`termites.ts kingTick`, shared by the Termant king). A job an old save gave him is dropped.
* **Losing the queen.** Queen death loses the colony (toggle in sandbox). A fallen nest's brood lies uncared for for 90 s.

**Safety net.** An ant pushed into solid soil (e.g. a grapple beside a wall) is eased out to the nearest open floor.

**Effects** (`render/game/combatFx.ts`, one particle pool per scene, driven by events):
* bites throw flecks of hemolymph and grit;
* stings give a hot flash and venom droplets;
* acid is a fan of fine droplets from gaster to target, then a faint mist;
* a thrown ant raises a dust puff;
* creatures: a dying creature raises dust; a boss slam throws a dust ring; the tarantula's hairs drift as a tawny cloud;
* **telegraphs**: a boss's wind-up draws a red ground circle or cone that fills until the strike lands, so you can pull your ants out.

**Animation (render only; spec 04, pilot: fire ants — `docs/realism/combat.md`):**
* attacks move the body over planted feet in three beats (wind-up, a strike of a few frames on the damage tick, recovery); jaws, sting and gaster attack, the legs only plant, brace, lift and step;
* fire ant workers fight in bouts: a series of 3–5 stings on one grip, pivoting round it, then jaws-only attacks; majors crush and swing the head; alarm is the gaster-flagging threat display;
* a heavy hit (over a fifth of an ant's life) knocks it back a step;
* deaths by cause: the sim records what last hurt an ant (`Ant.lastHit`: bite, venom, acid, crush, fall, drown, starve, decapitation; deterministic) and the render plays that death; corpses dry and sink.
* realism rollout (overnight 2026-10-31, `docs/realism/OVERNIGHT-REPORT.md`): Lasius, Formica (and the Mimic Ant's
  Formica), Atta and Eciton are realism morphs on the same animation — formicine jaws as flat triangular blades under a
  down-tilted face, Formica's sprayers rearing and recoiling by spray kind, Lasius trophallaxis and aphid drumming;
  Atta castes fight differently (minims cling, medias bite and hold, soldiers bite and head-slam, majors a braced
  scissor crush) and cut leaves with an arcing body; Eciton workers bite and hold, soldiers hook and hold.

**Tools:**
* `tools/battle.ts`: equal-cost matchups.
* `tools/raid.ts`: a party raids a rival nest grown by the builder brain.
* Dev URL `?battle=formica_major:6,fire_minor:30` stages a fight; add `&raid=1` to raid the rival nest instead.

### 3.9 Markers and command (`sim/markers.ts`)

Each colony has **five pheromone markers I–V** (gold, green, teal, purple,
red). A marker is either unplaced or placed at a point in the nest or on the
surface. Every nest group is assigned to the **home** column or to one marker.

* Placing a marker sends every group assigned to it there as a swarm (nest flow
  fields / surface steering and trails). Around the marker, **workers** collect
  and haul food found within its radius and come back to it after delivering;
  **soldiers** hold the area and engage enemies (subject to the aggression
  toggle). Assigned ants that die are replaced on their tiles and rejoin.
* Moving a group to another column redirects its ants immediately.
* Removing a marker sends its ants home to their tiles; the groups stay in that
  column so re-placing the marker sends them out again.
* **Recall** sends every group back to the home column. The species ability
  button triggers the species power (Phase 10).
* The marker's in-world icon shows the number of ants currently assigned.
* **A marker placed on a surface entrance** sends its groups down that entrance into its underground area (3.12). There they gather near the ramp and can be given markers inside the area. Ants keep their group wherever they are, and every group stays controllable from the marker panel.
* **Guard line** (`sim/guardLine.ts`; user note 2026-10-25). On the surface, the fighters at a marker that are not gathering there — every unit in the battle arena, elsewhere the castes that do not forage or a group told not to gather — stand in rows across the marker instead of milling: places 1.35 × the largest body apart, rows 1.25 × it behind one another and staggered, about √(5n) to a row (24 ants: 2 rows of 12), by id order. The front faces the nearest enemy within 120 mm (looked for every second) and keeps that facing once the enemy is gone; a new front must differ by 0.5 rad before the line wheels; with no enemy ever seen it faces away from the nest (the arena: the field centre). The facing is marker state (`MarkerSlot.face`). An ant walks back to its place only when pushed 0.6 body lengths off it. Fights start from the line as before and the fighters come back to their places after. Termite soldiers keep their own escort ring / majors' line / sickle-jaw rows, and army-ant Soldiers their trail posts.
* **Marker orders** (user note 2026-10-25, "like EotU"): three toggles under each marker in the marker panel — and under the Home column, for the nest-job groups (`Colony.homeOrders`, marker −1) — through the command `markerOrder` (multiplayer, replays and saves carry them). At home, no attacking leaves even intruders alone unless they bite, and no gathering stops the hauling of food on the nest floor to the stores (and Lasius mass recruitment) — at a marker: **no attacking** — they go after no enemy (no scan, no alarm rush, no new target when a fight ends) and only bite back when bitten; **no gathering** — they pick up no food, carry off no brood, and hold the marker in a guard line; **no climbing** — they fight big creatures from the ground. A struck-through red icon shows an order that is on. The AI does not use them.

### 3.10 Creatures and bosses (`sim/creatures/`)
One behaviour module per species following its real hunting style:
ambush (mantis, antlion pit), stalk-and-pounce (wolf spider), active pursuit
(carabid, centipede, rove beetle), passive (aphids, woodlice — pill bugs roll
into a ball when attacked), colony (termites). Predators hold territory and
flee below a health threshold. Bosses run scripted phases with telegraphed
attacks (wind-up pose + ground marker before each big attack).

**Titans dig into nests** (2026-11-02, `sim/creatures/titanDig.ts`, claude/creatures/01-spec-digging-titans.md; holes
made easier 2026-11-03, claude/creatures/02-spec-easier-titan-holes.md; the game's own twist — in Empires of the
Undergrowth titans never enter nests). Diggers carry `dig: { can, speed, style }` (tarantula 1.6 and wolf spider mother
1.5 rake, fast; giant centipede 1.15 squeezes; stag beetle 0.8 bulldozes, slowest; the giant mantis never digs). A
raid: walk to one of the colony's three holes (the colony is warned `TITAN_DIG.warnSec` before: a toast with the time to
the breakthrough — "about 35 s" — that jumps the camera there, a rumble and a sound; another toast when the digging
starts), then dig it wider:
* **Time**: `holeWork` (16 s) ÷ its dig speed × (its size ÷ `sizeRef`)^`sizeExp` — undefended about 10 s for the
  burrowers, 15 s for the centipede, 20 s for the stag beetle (`tools/titan-holes.ts`, `docs/creatures/titans.md`).
* **Defence slows it by damage rate**, not by "any hit": the damage it takes a second as a share of its health,
  smoothed over `rateSec`; pace = `slowFloor` (55 %) + (1 − `slowFloor`) ÷ (1 + (rate ÷ `slowRate`)²). A few ants
  barely matter (0.2 %/s: 97 %), 20 soldiers about 1.2–1.5 × the time, a big army near the floor (up to 1.8 ×).
* **Checkpoints** at 25 / 50 / 75 %: a blow of `heavyFrac` of its health in one tick knocks back `heavyBack` (8 %),
  never below the last checkpoint reached. The hole shows them: the rim crumbling, a wider crater, soil fountaining
  out, then the breach (drawn `breachHoleMm` × √(size ÷ `sizeRef`) wide); a progress ring over the hole for everyone
  (`render/game/digRings.ts`, the checkpoints as ticks); the rumble rises in pitch and grows with the work.
* **Memory**: the work stays on the hole (`Entrance.dprog`, `dT`) for `holeMemorySec` (60 s): a titan that comes back
  carries on; after that the colony fills it in. An open breach is still walked into at once.
* **Stopping it** (skirmish): below `giveUpHealth` (55 %) while digging it gives up (its work stays on the hole); a
  titan only sets out above `raidMinHealth` (85 %). So a big army drives off a slow digger (the centipede, the stag
  beetle) but not a fast one with much health; hurting it, not stalling it, is the defence.

Then it walks into the nest through the flower and straight through the ground: every soil or stone hex its body
touches opens at once (`NestGrid.breakHex`: stone too; logged like any dig, so flow fields extend). Built tiles stand on
dug floor and never break. It bites what is in reach (standing still), heads for the queen (then brood, stores), and
walks back out below `fleeHealth`, after `maxStay`, once the queen is dead, or when a story ends the raid; killed
inside, its carcass stays in the nest. The hole stays a breach until the colony repairs it over `repairSec`. Skirmish
and multiplayer: "Titans raid nests" in the lobby (on by default, `settings.titanRaids`): after `peaceMin`, a titan off
its `raidCooldown` raids with a `raidChance` a minute a colony within `raidRange` (weighted by ants and food, never one
already raided), at most `maxRaiding` at once. AI colonies defend as against any hostile creature at their holes or
inside, and once warned they meet the titan at the hole it will dig (`warAI.ts threat`: a hole opens in 10–20 s now,
too fast to gather after it starts; `tools/titan-ai-defence.ts`). Dev: `?titanRaid=<kind>`; clips
`tests/browser/titan_dig.py` → `docs/creatures/digging/`.

**Story titans always get in** (2026-11-03, claude/story/05-spec-story-titans-get-inside.md; why they never did:
CHANGE_PLAN §26.1 — killed at the hole, or crawling under the army's grip on the way, or stopped on its walk by every
hit). The director's cue `digInto` (`sim/story/director.ts`) starts the raid and **owns the titan until it is inside**:
* done only when every titan of it has been inside (`data.rinside`) or is dead; a start that fails is tried again
  every `STORY.titanRaid.retrySec` and logged (the dev view); in a lair (a cave) it walks up the tunnel and out first;
* a scene that would start on it waits until it is in (boss phase events — the spiderlings — still happen:
  `hognaPhases` runs in the raid too); only the level's `endRaid` (dawn) or death ends the raid;
* the approach walks the surface route field (round banks, up the ramps) at no less than `minPace` (60 %) of its
  speed whatever holds it, sidesteps after `stuckSec` without getting nearer, and pushes other creatures aside (a
  guard at a ramp's top stopped the tarantula for good before: `separation.ts pushesThrough`);
* it digs at no less than `minPace`, with no knock-backs, and breaks through by `digCap` (12 / 15 / 18 / 20 s, Easy →
  Brutal) whatever happens;
* a titan the level sends to dig in can't drop below `hpFloor` (10 %) of its health until it has been inside
  (`data.hpFloor`, held by every kind of damage: `combat.ts holdHpFloor`); the boss bar shows a padlock and the floor's
  mark meanwhile; once in it can be killed normally;
* inside, its bites on the queen do `queenBite` (40 / 60 / 80 / 100 %) — with no army at all the queen lasts about two
  minutes (CHANGE_PLAN §26.3); breaking in shows "It’s in the nest!".
The Long Nights' tarantula walks its path to the hollow without stopping to fight (passive), then digs in; "kill the
tarantula before dawn" stays. The Spider Mother rushes to the nest at 30 % (`digInto` `speed` 1.5); her bonus is now
"kill her within a minute of her breaking in" (`killWithin`). Skirmish raids get none of this. Dev:
`?story=<level>&stage=N&titan=1` starts at the titan's moment; `tools/titan-raid-probe.ts` logs a raid tick by tick.

**Rendering** (`render/creatures/`, Phase 11):
- Every creature is built each frame from three shared instanced primitives: ellipsoids (segments, heads, eyes), tapered tubes (legs, antennae, jaws) and cones (fangs, claws, spines). Each instance has its own colour and surface (roughness, gloss, and a pattern drawn in the shape's own coordinates: segment rings, hair, elytra striae, speckle, wing veins, Scolopendra rear bands, the antlion's funnel). So the whole bestiary is three draw calls per scene.
- `builders.ts` holds one body plan per kind, from the reference notes in `docs/creatures/` (proportions as fractions of body length). `rig.ts` poses them: a base frame tilted to the ground, two-bone IK legs with tarsi along the ground, and tripod, tetrapod and wave gaits.
- `creatureRenderer.ts` keeps per-creature animation state: the gait phase advances with the distance walked (slow walkers take shorter, quicker steps so planted feet hold still), and the caterpillar and centipedes keep a trail of head positions their segments follow. Off-screen creatures are culled; tiny ones are drawn as a single blob.
- States have poses: rolling, curling, tail-raising, rearing, flicking hairs, coiling, swaying and striking; the dead lie on their backs with legs drawn up and shrink as they are eaten. A bitten creature flashes.
- A boss in view gets a health bar with its phase; boss footfalls shake the camera.
- `?scene=crlab&kinds=…&state=…&st=…&walk=…` shows models in any state; `tools/crsheet.py` makes contact sheets.
- **Climbing riders** (2026-10-25; combat v2 2026-10-31): builders record each climbable leg's joints and the body frames as they pose (`Rig.recLeg`, `Rig.recFrame`); `CreatureRenderer.mountPose` puts a climbing ant on the animated leg (pitched along it, belly to the leg) or a rider on its mount slot on the animated body — belly along the slot's surface normal, lifted clear, head toward its weak point — with a slight sway. Creatures are drawn before ants for this.

### 3.11 Rival AI (`sim/colonyAI.ts` builder and forager, `sim/warAI.ts` war)
Rival colonies run the full simulation with the same tiles, groups and markers.

**Placement with allies (CHANGE_PLAN §23, `world/teamSites.ts`; user spec `claude/ai/01-spec-ai-allies-chambers.md`, 2026-11-02).** When no colony brings its own `at`, `createWorld` asks `pickTeamSites(layout, teams)` for the sites; it returns null (the old order: the balanced set for the colony count, rotated by the seed) unless some team has two or more colonies.
- **Land routes.** `siteRoutes` measures every pair of the map's 10 sites by a breadth-first walk over the surface hex layout (ground and walkways, from main entrance hex to main entrance hex) × the hex step; water and walls are gone round, and on layered ground (story maps, `world/layers.ts`) a step between hexes of different levels counts only where both lie on a ramp, so routes climb the ramps. Cached per layout.
- **Team shape.** Teams of two or more, largest first (ties by their first colony), then the colonies alone: `2v2`, `2v1v1`, `3v3`…
- **Authored sets first.** A map may list `teamSets[shape]` (every map has `2v2`, `2v1`, `3v1`, `2v2v2`, `2v1v1`, `3v3`); a set that passes the hard limits is used as it stands.
- **Otherwise an exhaustive search**: every way to choose the teams' site groups among the 10 sites (each team's sites as a set; singles last), scored `violations × 10⁶ + allies' routes (wAlly) + unfairness (wFair: the spread of the teams' food and middle routes, the smaller side's food route × smallSideFood in an uneven match) − nearest enemy (wEnemy)`; the first best in index order wins (strict `<`), so every client agrees. Hard limits: each ally's route to its nearest teammate ≤ `allyMaxRoute` × the map's width, each colony's route to its nearest enemy ≥ `enemyMinRoute`. Within a team, colonies take its sites in slot order (the seed does not move them).
- **Validator and tools.** `tools/validate-maps.ts` checks each `teamSets` entry's structure and prints its routes and any limit broken; `tools/team-sites.ts` prints every map's placements (and `docs/maps/team-sites.md` holds them with sketches). Known: on Meadow Pond and Rainforest the 2v2v2 cannot meet both limits (the best placement is used and the validator reports it).
- **Lobby.** The map cards ring each team's sites (yours green, others in the team colours, colonies alone grey) and dim the sites nobody uses (`ui/mapPreview.ts`).

**Builder brain (EotU-style chambers, rewritten 2026-11-02).** It runs every 2 s for each colony with `ai: true`. Numbers in `BALANCE.aiBuild`.
- **Chambers.** Every room is a **7-hex rosette** (radius 1) or a **19-hex hexagon** (radius 2) of one tile type — one caste's brood, food stores or one special — filled from the centre outward (the inner tiles collect the most upgrade points). The founding ring round the queen's chamber is the first worker room. 19-hex chambers come from **mid game** (`chamber19From`: 45 ants and 10 min) for the colony's main castes (≥ `mainShare` of the mix: workers, its main fighter) and for leafcutter fungus; a second store chamber is a 19 once the colony is big (`bigColony`).
- **Dig.** When a tile's rooms are nearly full, the next chamber is planned for it (`need`; stores before specials before brood): solid soil with `rimGapMin`–`rimGapMax` hexes of soil to the other rooms, never beside the entrance flower, joined by the shortest tunnel (≤ `tunnelMax` hexes, through soil only, never through another room; it may open into the founding ring or the passage). Candidates are scored by distance (to the queen; stores to the entrance) and tunnel length × `tunnelWeight`, ties by a hash of the hex. A need with no place is skipped for `planRetry` s so the others go on. It designates 3–16 hexes at a time in dig order (breadth-first out from the dug floor, so diggers never wait behind solid soil).
- **Stores.** At most `maxStoreChambers` (2) store chambers, within `storeNearEntrance` hexes of the entrance (foragers unload quickly); past them, food tiles are upgraded instead (stores rank high in upgrades once both are full). No more store tiles past `foodCapMax`.
- **Build**, at most one tile per think: a store when food ≥ `storeFull` of capacity; species specials up to their share (aphid pastures 1 per 10 brood tiles, thatch 1 per 9, fire-ant brood mounds 1 per 8, fungus gardens 1 + leaf-workers ÷ 6); a brood tile for the caste furthest below the mix. Fighters wait for 12 workers; it saves for a caste ≥ 2 tiles behind; it builds only when it can pay for the ant too, at most one tile is empty and the nurses can keep up.
- **Highways** on the tunnels and the passage (never on the entrance, in a room or in the queen's chamber), from `highwayFrom` ants with `highwayReserve` food left: the passage from the entrance and the store tunnels first, then the 19s' mouths. They speed the traffic and give the rooms' rim tiles their upgrade points.
- **Upgrades** from mid game (`upgradeFrom`: 12 min, 50 ants, 60 food; × the AI level), one job per think, at most `upgradesInFlight` waiting, none while invaded. Brood comes first: it keeps `upgradeReserve` + the larvae's food (only the growing still to do: a pre-staged larva on a full tile waits at `BALANCE.prestage`, so it counts only up to there) + the dearest brood tile and its ant. The AI's tiles and upgrades are paid when ordered (main's EotU rule); a developed head start is placed instant. Only tiles with the points (no wasted orders), 19-hex chambers first (their middles reach level III; a 7's ring stops at II), most points first; fighters first while defending or raiding, stores once both store chambers are full, then workers, fighters, specials, highways.
- **AI level** (`settings.aiLevel`, the menu's AI level chips or `?ailevel=`: 0 Easy, 1 Normal, 2 Hard, 3 Brutal): × `levelFrom` on the mid-game thresholds (Easy later, Brutal sooner) and × `levelInFlight` on the upgrade jobs.
- **Groups** follow the rooms: a group is connected same-type tiles, and chambers are walled apart by soil and hold one type each, so each chamber is one commandable group (a 19 can hold up to 19 tiles; the old cap of 8 is gone).
- **A developed head start** (`developed`: rivals from the menu, tests) follows the same layout (`developChambers`): workers in the founding ring, then the stores and each other caste in chambers of their own, planned as above and dug whole at once with their tunnels. (Before, those tiles were scattered round the founding ring, mixing castes; a player's colony keeps that plain layout.)
- Replaced (2026-11-02): 7-hex chambers only, bare tunnels, groups of 8, no upgrades.

`tools/econ.ts` runs this brain on one colony for N minutes and prints growth and the nest's shape (chambers 7/19, tiles by level, highways); `tests/browser/ai_nests.py` renders AI nests at 10/30/45 min (`docs/ai/chambers/`).

**Measured growth** (900 mm map, steady play; before Revision 2 — with EotU foraging through markers and soldier castes, Lasius reached 98 and red wood ants 60 at 24 min; for the 2026-11-02 builder see PROGRESS):

| Species | 10 min | 20 min | 30 min |
|---|---|---|---|
| Lasius | 36 | 91 | 187 |
| Red wood ant | 35 | 95 | 182 |
| Atta | 40 | 91 | 183 |
| Fire ant | 38 | 78 | 136 |
| Mimic Ant | 25 | 55 | 102 |

The default population limit is 300.

**Forage brain (Revision 2, done).** Every 5 s the AI keeps marker I on the richest food source within 420 mm of its nest (loose food; leaves for leafcutters while the garden is hungry; aphids for tenders), re-chosen every 25 s or when it runs dry. **The queen's group and about a third of the workers always stay home on nest jobs** (2026-10-25: pulling eggs, nursing, storing, digging; whole groups, lowest ids first, without overshooting much past a third); the other worker groups forage there, and gardener groups stay home. Only a founding colony whose sole workers are the queen's own sends them out, while food is under 10, until it has about 45. When intruders are in the nest it lifts the marker so the foragers run home. Growth is a little slower than before (Lasius 23.7 ants at 10 min, mean of three seeds).

**War brain (Phase 12, `sim/warAI.ts`).** Every 4 s, for each colony with `ai: true` (rivals, and a dropped multiplayer player's colony):
- **Defend.** The nearest threat — enemy ants or hostile creatures inside the nest, or within 90 mm of a surface entrance — gets marker II, and every fighter group (soldier and major castes) goes there. After 12 s clear the marker is lifted and the groups go home. A threat inside the nest calls off a raid.
- **Raid.** After the opening peace (8 min), with at least 10 fighters, it picks the rival with the weakest defence for its distance. Fighting weight is health × damage rate, acid included. It raids when its own weight is 1.8 × the target's, divided by `settings.aggression`. Marker III goes on the target queen and follows her; the fighter groups go.
- **Call off.** The raid ends when the rival has fallen, when 60 % of the fighters it set out with are dead, or after 4 min. Then there is a 150 s cooldown (half after a win).
- Workers keep foraging on marker I and the queen's group stays home.
- **Joint raids** (2026-11-02). A new raid records `joined` (the leader) and a **gather point** `gatherDist` mm short of the target's holes on the way from home. Marker III waits there until `gatherShare` of each joined colony's sent fighters are within `gatherR` (or `gatherMax` s pass); then the leader sets `go` and everyone's marker moves onto the target queen, so they arrive together. An AI ally at peace with at least `joinMinFighters` fighters joins a teammate's raid younger than `joinWindow` s on the same target.
- **Shared targets.** An enemy seen attacking any teammate within `foeMemory` s scores × `sharedTargetMul` when picking a raid target, so the team hits it first.
- No new raid while the colony is helping an ally.
- **All-out** (a story's `forceAllOut`, 3.12c): it overrides all of this — every group but the queen's on the target's queen, no defence, retreat, gathering or help, until she or the colony is dead.
- `tools/ecology.ts` runs four AI colonies; `tools/ecology-teams.ts` a 2v2 on Meadow Pond with the ally brain on or off. Typically the strongest raids the weakest from about 8 min; a well-grown colony can beat off a raid.
- The tuning lives in `BALANCE.aiWar` (joint raids and shared targets in `BALANCE.aiAllies`).

**Ally brain (2026-11-02, `warAI.ts` `allyTick`; called first in `warTick`, every `every` = 2 s).** Numbers in `BALANCE.aiAllies`.
- **Danger** (`allyDanger`): the enemies' fighting weight at an ally (health × damage rate; creatures by health × bite rate × `creatureWeight`) × where they are — by its queen `locQueen` (within `queenRadius`), deep in its nest `locDeep`, at its entrance flower `locEntrance`, at its holes `locSiege`, near them on the surface `locNear` — minus its defenders' weight, plus its losses a second × `lossWeight`; × `queenMul` when its queen is hurt below `queenHurt` or enemies are by her. A human ally's **call for help** (command `callHelp`, wire 25, `BUILD_ID` `ud-mp-9`; the ✋ button by the markers; only with allies) lasts `callHelpSec` s: its danger × `callBoost`, at least `callMin`.
- **Whether.** Never while threatened at home (enemies in the nest or at the holes) or defending; never an ally whose defenders already have `allyWinningRatio` × the attackers' weight, or under `assistMinDanger`; never one farther than `assistMaxTravel` s by land route unless its queen is in danger. Several allies: the highest danger ÷ travel time. **Never a lost cause:** when all it can spare + the ally's defenders would still be under `assistMinOdds` × the attackers (`assistMinOddsQueen` with the ally's queen in danger), it keeps its fighters (a human who called for help is told so, once). Found in the 2v2 ecology runs: helpers sent into a hopeless fight died, and the helper fell sooner.
- **How many.** Whole fighter groups, enough that help + the ally's defenders reach `assistOvermatch` × the attackers' weight, keeping a home guard of `homeGuardShare` of the weight (and at least `homeGuardMin` fighters). They go to **marker V** (help). While helping, if help + defenders fall short again (the ally's defenders dying, more enemies), more groups follow, at most every `reinforceEvery` s, still keeping the guard.
- **Where.** While the enemy is inside the ally's nest, marker V goes on the ally's hole nearest us (it snaps down to the entrance flower); once `insideShare` of the helpers are inside, it moves onto the threat. Enemies on the surface: straight to the threat.
- **Raids give way** when the ally's danger is over `raidValue`, its queen is in danger, or the raid is on the very enemy attacking it; otherwise the raid goes on and nobody is sent.
- **Stop** (marker V lifted, the groups go home): at once when threatened at home; after `clearFor` s under `clearDanger`; when `assistMaxLoss` of those sent are dead; when outmatched (help on the way + defenders under `assistQuitOdds` × the attackers); after `assistMaxTime`; or when the ally falls. Then a `cooldown`; and an ally helped and left (home, losses, time) is not helped again until its danger has cleared once, so it never flip-flops.
- **Messages** to a human ally: soldiers coming, going home (the danger has passed / to defend their own nest / they lost too many).
- `help: false` turns all this and joint raids off (AI allies leave each other alone, as before). `tools/ally-probe.ts` prints the brain at work in a staged invasion (`tools/allyScenes.ts`); `tests/aiAllies.ts` checks it.

### 3.11b Species specials (Phase 12)
- **Caste balance (2026-11-02, `docs/balance/castes.md`):** every species' workers are alike for their cost (all build
  for 10; within ±0.18 of the black garden ant worker in equal-food fights) but keep their own shapes; soldiers are tuned
  against the black garden ant soldier at 300 food, majors against the fire ant major at 420. Tools:
  `tools/caste-table.ts` (the numbers), `tools/balance-matrix.ts` (equal-food fights, creature fights),
  `tools/balance-tune.ts` (the stat scale at which a caste ties its reference).
- **Black garden ant (Lasius):** tends aphids on the surface; root-aphid pastures in the nest trickle honeydew.
- **Red wood ant (Formica):** acid (opener sprays; mortar and rapid sprayers). Thatch stores warm the nest, so brood grows faster.
- **Leafcutter (Atta):** cuts leaves, with minims riding on them as hitchhikers. Fungus gardens turn the leaves into food.
- **Tropical fire ant (Solenopsis):** venom. A mound with no central opening: the dome of worked soil (drawn on the surface, growing with the colony; ants walk over it) has the anthill's three small holes at its edge (since 2026-11-01; before, a single tunnel surfaced about 70 mm away).
  - The **sun-warmed brood mound** tile speeds brood by 8 / 12 / 16 % per tile by day, a quarter of that at night. In the nest, brood is shown piled on it by day.
  - Thatch and mound bonuses together are capped at +50 %.
- **Mimic Ant:** brood tiles for the castes it borrowed.
- **Caste abilities** (2026-10-31, the user after Empires of the Undergrowth; `sim/casteAbilities.ts`, numbers in
  `BALANCE.casteAbility`). Automatic, like EotU's:
  - **Taunt: leafcutter majors only.** When the major bites while above 30 % health, there is a 30 % chance it taunts.
    Every enemy ant within 2.5 of its body lengths drops its fight and comes for the major. It stays on the major while
    the taunt lasts (5 s), even when something else bites it, and doesn't switch to a free foe. Creatures there turn
    on it too: they target it first and walk to it while it is out of reach. Cooldown 10 s. Render: it rears on its
    hind legs, fore legs up, head thrown back with the jaws gaping, and stridulates (`ATK.TAUNT`), with a ring across its
    reach.
  - **Rage: army-ant soldiers only.** Each kill (an ant or a creature) adds a stack, up to five. Each stack adds 9 % bite
    damage (+45 % at the cap, EotU's cap) for the soldier and every nestmate within 3 of its lengths; with several
    soldiers nearby, the strongest counts. One stack fades 8 s after the last kill. Render: a pulse at each kill (the
    sickles snapping, the head tossing; `ATK.RAGE`) and a red flush on every ant in the aura, deeper as it grows and
    pulsing at the cap.
  - **Stings.** Leafcutters have no sting: none on their models either, and no gaster-flagging threat display in alarm
    (user 2026-12-20; they bite only and walk normally). Army ants sting only every third bite (`sting.every`). Each sting is a
    little stronger than a fire ant's (worker 1.4 v 1.2 venom/s a stack, porter 1.6, media 1.8, soldier 2.0). Fire
    ants sting every bite and stack twice as many (12 v 6), so in the same fight they deal about twice the venom and
    stay the venom specialists. The render shows the quick sting on the stinging bites only.

### 3.11c New species: Nasute Termites, hell ants, Saiy-Ants, Sickle-Jaw Termites (2026-10-25)
Three playable, AI-usable colonies, built from the user's design packages (kept in the project "Ant game": `claude/nasute-termites/`, `claude/hell-ants/`, `claude/saiy-ants/`). Every number is in `sim/balance.ts` (`NASUTE`, `BALANCE.snap`, `BALANCE.surge`, the caste rows); visual-only state is derived in the render layer and never feeds back into the sim. Existing species are unchanged: their snapshots and hashes are identical (new optional fields are skipped when undefined, wood only spawns in games with termites).

**Where each concept lives**

| Concept | Code |
|---|---|
| Species, castes, display names | `sim/species.ts` (`nasutitermes`, `hell`, `aurimyrmex`; `SPECIES_DISPLAY_NAME`, `isTermiteSpecies`, `resourceName`) |
| Brood costs and times | `BALANCE.castes` (resolved from the multipliers, comments keep them) |
| Termite combat, king, positioning, idle life | `sim/termites.ts` |
| Wood (food kind `wood`), who eats what | `sim/diet.ts`, `sim/mapGen.ts` (`placeWood`, `spawnWood`), chewing in `sim/antAI.ts` |
| Hell-ant snap | `sim/hellAnts.ts` (states `AS.Hunt / Snap / Hold`) |
| Sickle-jaw grab-and-squirt | `sim/sickleJaws.ts` (reuses `AS.Snap` for the lunge and `AS.Hold`; `heldBy` on the victim) |
| Leaf litter (food kind `wood`, `from: 'litter'`) | `sim/mapGen.ts` (`placeLitter`, `spawnLitter`), `sim/diet.ts` (`isLitter`) |
| Gold surge | `sim/surge.ts`, command `surgeGroup` (type 16) |
| Abilities | `sim/abilities.ts` (Drumming Alarm, Ambush, Second Wind) |
| AI | `sim/colonyAI.ts` (mix, soldier-first termite foraging), `sim/warAI.ts` (the ramp counts in fighter weight) |
| Termite models and animation | `render/termite/` (the user's model kit, copied verbatim) + `termiteLayer.ts` (game glue) |
| Hell-ant and Saiy-Ant models | `render/ants/hellBuilder.ts`, `hellMorphs.ts`, `saiyHair.ts`, `saiyMorphs.ts`; shader in `antMaterial.ts` (`aE`, vertical mandibles, gold, hair) |
| Sim → render hints | `game/antViews.ts` (`speciesExtras`, `hellPosture`, `termiteBroodToView`, glue on targets) |
| Effects and sounds | `render/game/combatFx.ts` (snap, glue burst, headbang, surge, gold sparks, speed lines), `audio/gameAudio.ts` |

#### Nasute Termites (*Nasutitermes corniger*) — reference `docs/creatures/nasutitermes.md`
- **Castes.** Worker (4.2 mm, model kit v2.2: small and round with a pale-straw domed head, unlike the sickle-jaw worker; drawn 3.9 / 4.5 mm by `hash(id) & 1`, females +10 % health), nasute soldier (5 mm, ranged), major soldier (6.5 mm, melee, a game caste), king (8.4 mm) and queen (25.4 mm, 22 of them physogastric abdomen; immobile). The royals' lengths, abdomen and egg-lay point come from the model kit (v2.1) through the generated `sim/termiteRoyalData.ts` (`tools/termite-royal-data.ts`; `tests/royals.ts` fails if it is stale). Ratio 80 / 15 / 5. Termites are slower than ants (× 0.75–0.85) and prefer walls (nest cells beside soil cost × 0.9).
- **Wood.** Termites eat only wood; ants never eat it; ants eat termite corpses (× 0.7 / 0.7 / 2 / 3 / 6 of the baseline worker corpse). Deadwood (twig 10, branch 40, bamboo 60, palm frond 30, log 150, stump 300) is placed only on maps that have a termite colony (and the sandbox), at least two twigs or branches near each termite nest, and falls again on the food schedule while termites live. Workers chew 4 bites × 0.3 s per fragment of 3 wood (calibrated, below) at slots round the source.
- **Royal chamber.** The queen's seven-tile chamber holds the queen and the king, two separate bodies. One queen per colony (the user's call, 2026-10-25). She lies along the chamber's long axis (centre hex to the middle of an edge), her body centred on it. Her abdomen is a solid capsule: separation pushes everyone fully out of it and the nest paths cost × 4 through it, so workers walk round her. Egg pullers stand on an arc around her tip, at the kit's `Bone.EGG_LAY` point (+ the egg's 0.75 mm slide); the render shows the egg sliding out as the worker pulls (QUEEN `stateT`). Workers groom her beside her abdomen and feed her at her head. The king walks slowly round her inside the chamber, pausing beside her (2026-11-02; before, he held one place by the front third of her abdomen, `NASUTE.royals`, still his fallback spot); the render plays the kit's ATTEND with his head turned to her while he stands within reach of her, and a slow WALK between spots. He is leashed to the chamber, ignores markers, takes no damage while the queen lives, is never targeted (2026-10-25: intruders go for the queen), bites only intruders inside the chamber and dies with her. The egg loop is the ants' (no pupa); soldier brood shows a pale presoldier for the last 25 % of growth (render only).
- **The nasute's ramp** (the user's values, exact). State on the ant: `rampN` (firing ticks on this target), `rampG` (grace ticks), the target. Each tick, in id order: if the target is alive, in range (25 mm, centre to edge), in sight and the nasute is planted and not disabled, it deals `total(n+1) − total(n)` and `rampN += 1`; otherwise `rampG += 1`, the ramp is held, and after 0.5 s (more than 10 ticks) it resets and the target is dropped. A new target resets at once. Sticky targeting; acquisition = nearest in range and sight, ties by lowest id. Pure damage (ignores armour).
  - `total(n) = (s·n + (c − s)·n² / 2R) / H` for n ≤ R, then `+ c·(n − R) / H`, with s = 2, c = 20 HP/s, R = 120 ticks (6 s), H = 20. Tests: 66 HP after 6 s, 146 after 10 s, 32 for 3 s + 0.4 s gap + 1 s, 23 for a 0.6 s gap.
  - Line of sight is a ray march over the walkable map (the game had no LOS system).
  - Keep distance: with an enemy closer than 1.5 body lengths and a friendly major within 6, it steps back behind the major; otherwise it holds and keeps firing.
- **Major soldier.** Charge (× 1.6 for up to 1.5 s when the target is within 4 body lengths but out of reach, cooldown 4 s); ram with normal, armour-respecting damage; glue burst on contact (root 1 s, half on targets ≥ 8 mass / 20 mm, cooldown 6 s, no re-root for 2 s after a hold); drumming alarm when hurt or engaging (12 body lengths, 8 s, cooldown 3 s): alerted idle soldiers go to the alarm, ants on a player's marker keep their orders. At home majors hold the entrance choke: the inner edge of the nest's flower (3.12b).
- **Workers fight and soldiers gather like ants** (the user's note, 2026-10-25): workers attack like ant workers (no more last-resort-only bites, no falling back on the alarm), and nasute and major soldiers forage at a marker on food like ant soldiers (carry 2 / 3). With nothing to do in the nest they groom the queen or a larva, or feed a soldier, the king or the queen for 2–4 s (no economic effect).
- **Markers** (the game's five markers are generic: a group goes where its marker is and works / fights there):

| Marker use | Workers | Nasute soldiers | Major soldiers |
|---|---|---|---|
| Gather (a marker on wood) | chew the sources round the marker | gather with the workers; on a marker with no food in reach: escort ring, marker radius + 3 body lengths, evenly spaced by id, facing out | gather; with no food: the marker front (away from the nest, or toward a known threat) |
| Attack (a marker on enemies or a nest) | follow and bite only when bitten | fire from range; with majors and a known threat, a line 2 body lengths behind them | charge, glue burst, front line |
| Defend (a marker at home or a choke) | — | ring / line behind the majors | hold the line at the marker front |
| Recall | home | home | home |
| King, queen | ignore markers | | |

- **AI.** Brood mix 80 / 15 / 5 (soldiers 20 %, 3 nasutes per major), workers first. Soldier-first foraging: a nasute escort (at least 2 soldiers) scouts each new wood source under marker IV; once it has held it 3 s with no enemy within 60 mm, marker I moves there and the workers follow, the nasutes staying as their ring; when enemies have been seen there in the last 30 s a major group joins the column. Nest defence and raids use the shared war AI (the ramp counts at its mean, 11 HP/s, in fighter weight).
- **Balance notes.** Wood income: `tools/termite-income.ts` (AI colonies, three seeds, 8 min) gives a median of 1.53 wood per worker-minute against Lasius' 1.61 food (× 0.95; one Lasius seed starved and is left out of the mean). One nasute beats one Lasius soldier (44 HP, bite 5) only with about 3 s of uninterrupted fire before contact (`tools/nasute-duel.ts`: it loses with ≤ 2.6 s, wins with ≥ 3.6 s).
- **Simplifications.** One queen and one king (polygyny and replacement reproductives are documented in the reference only); no push priority (the game has no body-push system, so majors "hold" a choke by standing in it); covered galleries (phase 9b) were cut — they would need a new surface-structure and targeting system; far termites use the kit's LOD2 mesh rather than its baked impostors (the LOD2 mesh is ~290 triangles); glue on creatures is not drawn.

- **Looks and motion (realism rework, 2026-11-02; CHANGE_PLAN §22).** Render only, nasute castes only (the sickle-jaw castes share the kit and are unchanged: identical geometry hashes and pixel-identical lab renders, `docs/realism/hell-nasute/termite-hashes.md`). A per-caste `real` entry (rig texture column `REAL`) turns on: an irregular lobed gut lying under the cuticle (the segment margins run over it), sunken paler segment membranes, a mottled, finely wrinkled soft cuticle with a wet glint and deeper subsurface light (warm translucent edges), barrel-shaped antennal articles and rounder legs at LOD0, more fine setae at the tergite margins, a breathing abdomen (alive only), stronger peristaltic waves and eggs seen faintly through the queen's membrane, her plates as dark islands. The glue is stringy (`NASUTE_GLUE`: beads on a thread that sags). **Round 3 (CHANGE_PLAN §22.7): the worker, the nasute soldier and the major now run on the ant pipeline** (`render/ants/nasuteBuilder.ts`, rebuilt from the photos: a saddle pronotum, a soft ten-segment abdomen with the gut showing through, long splayed legs, beaded antennae, the glassy pear head and nasus), with the ants' animation — planted feet, attack poses (workers tug, rip, lunge; soldiers jab, lunge, rip; majors crush, bulldoze, toss), the glue spray (`GLUE`) and the alarm drum (`DRUM`) as attack cycles, hit reactions and deaths; the king, the queen and the larvae stay on the kit. The kit melee below now applies to no nasute caste. Melee (the user's ratings, CHANGE_PLAN §22.6), nasute castes only: workers bite three ways (snap; grab and tug; a nibbling flurry), majors ram three ways (lunge; head swing; rear and crush), chosen per attack (`TermiteInstances.setMelee`); the body moves while the legs swing to keep the feet where they stand, so the termite layer no longer slides the whole nasute body. The major drums the alarm with its feet planted (only the head moves); the soldier sways its aim and each squirt jolts it back. Palettes nudged to the photos (worker creamy amber, soldier less saturated, queen's membrane pale tan, the king's membranes darker).

#### Hell ants (Haidomyrmecinae, extinct) — reference `docs/creatures/hell-ant.md`
- Worker 5 mm (pin), soldier 6.5 mm (impale, a game caste), queen 7.6 mm. Hunters more than gatherers; slow breeding. Ability **Ambush**: every snap ready at once, and for 15 s it recharges straight after each catch (cooldown 80 s).
- **The snap** (`sim/hellAnts.ts`): `Attack → Hunt` when small prey (ants up to the caste's `maxPreyMass`, latchable creatures up to 12 mm, never bosses, queens or the termite king) is within 0.9 body lengths of its edge and the snap is ready. **Hunt**: creep in at × 0.35 with the jaws cocked; after the wind-up (0.6 / 0.8 s) and within 0.5 body lengths it **Snaps** (2 ticks). **Hold**: the prey is pinned at the jaw–horn socket (0.5 body lengths ahead, lifted off the ground in the render), stunned, bled every 0.5 s (3.5 / 2 HP/s) and stung (slowed 2 s); soldiers first drive it onto the paddle for a 14 HP burst. Release: hold over (4 / 3 s), the prey dead (after 0.8 s of feeding), the hell ant hurt, stunned, pinned or flung (half cooldown), or the space changed; the prey is dropped dazed (0.4 s). Cooldown 5 / 7 s. Larger prey is grappled by the legs as usual; a grappling hell ant whose snap comes ready on small prey lets go and stalks it again. Snap states count as fighting everywhere (task allocation, markers, jobs).
- **Presentation only:** the jaws close instantly (mandible easing × 60); an impale throws pale droplets and, when the camera is closer than 60 mm, jolts the camera and holds the picture back 0.08 s (single player only; the sim is untouched).
- **Simplifications.** A held creature is pinned in place but not drawn lifted (the creature renderers have no lift).
- **Looks and motion (realism rework, 2026-11-02; CHANGE_PLAN §22, `docs/realism/hell-nasute/`).** Render only; the sim's only change is the regenerated `sim/heightData.ts` (the hell ants' foot points moved by under 0.001 body lengths). Baked cuticle detail (`bake/recipes.ts` `HELL`: reticulate-punctate satin head and mesosoma, faintly striate pleura, a glossier shagreened gaster with pale tergite margins, smooth striate jaws and horn); 12-segment antennae (a club-ended scape, an 11-article funiculus through a spline, each article narrow at its base); club femora, slim tibiae with spurs 1-2-2, five tarsomeres and claws, a soft knee; erect setae and a fine decumbent pubescence; four trigger hairs on the worker and soldier, two on the queen; dark jaws, near black at the tips; bulging bronze eyes. The planted-feet animation set (`ANIM_V2_PREFIXES` has `hell_`: `rig.foot` and `plantHomes`); melee is the new `ATK.SNAP` (the jaws cocked wide and down, a tremble, the snap in the last 2.5 % of the wind-up, the head jerking up, a hit-stop of 7 % of the cycle, then the prey lifted) and the soldier's `ATK.IMPALE` (rear up, drive the paddle down, pull free); never a sideways jaw. Each snap emits `ANIM_SFX.SNAP` (the hell-ant crack) and a puff of dust (`animHooks.fx` → `CombatFx.dust`). The ant lab's `?amber=1` shows a unit in a block of amber (lab only, never in the game).
- **Attacks and the finisher (the user's ratings, 2026-11-02 afternoon; CHANGE_PLAN §22.6).** The jaws gape about 2.6× wider (`openExtra` 1.45), the head raised until the open blades clear the ground. Three attacks, never the same twice running: the snap (the soldier: its paddle impale), the chomp (a lunge with the jaws working open and shut) and the slam (rear, hold, slam the head down, hit-stop). **The finisher** is a game rule: a grapple bite on a foe at `BALANCE.snap.finisherHp` (25 %) of its health or less, never a queen or king, reaches round its neck and closes (`ATK.EXECUTE` / `EXECUTE_P`); the foe is lifted into the air by the neck (`combat.startExecution` → `AS.Hold` with `exec`), pulled in over 0.3 s, held stunned in front of the jaws facing the hell ant for `finisherLift` (1 s) while the hell ant shakes it (`ATK.LIFT`) and it kicks (`execHeld`), then its head is cut off (`executeAnt`, `HIT.EXEC` = 9: the head comes away in the air and the body drops).

#### Melee attack animations (all ants and termites; `render/ants/attackPoses.ts`)
- Inspired by *Empires of the Undergrowth*, where an attack plays once per attack (attack speed = attacks per second) and special attacks reuse the basic attack's animation, so every attack lands on the same beat. Each biting unit cycles through **three attacks of exactly one attack interval each**, the jaws closing at the same point (`ATTACK_CONTACT` = 0.7 of the cycle) in all three:
  1. **lunge bite** — draw back with the jaws agape, thrust forward 0.12 body lengths, snap;
  2. **rear-up chomp** — rear up on the hind legs (the threat display), crash down onto the target and chomp;
  3. **side clamp and tug** — twist and clamp from one side, then pull back (the tug of war over a held leg); the side alternates.
- Render only: `game/antViews.ts` reads the phase from the unit's bite cooldown. The cooldown is reset to the next gap on the tick the bite lands, so that jump gives the gap (jitter, frenzy and gold surge included) and the contact falls exactly on the damage tick. The next attack is chosen at each new cycle, never the same twice running (half the units go round the other way).
- Ants: body lunge / rear / twist on the instance frame (rearing keeps the hind legs planted), head pitch and yaw, mandibles (horizontal jaws, or the hell ants' vertical snap). Termites (workers, majors, the king): the same body motions around the kit's BITE / RAM, whose peak is phased onto the contact. Ranged units (nasutes, Formica sprayers) and the hell-ant snap keep their own animations.
- Lab: `?scene=antlab&ants=…&atk=0..1&atkvar=0|1|2&atkside=±1`; sheets in `docs/creatures/attack-renders/` (`tests/browser/attack_renders.py`).

#### Saiy-Ants (*Aurimyrmex fulgurans*, fictional) — reference `docs/creatures/aurimyrmex-fulgurans.md`
- A formicine body plan, worker 6 / soldier 9 / queen 14 mm, fighting with **bites only** (no sting and, by the user's decision, no formic acid: pure physical damage), glossy jet black with six swept-back hair locks grown from the head mesh (an original design, not modelled on any character's hairstyle). The display name comes from one value (`SPECIES_DISPLAY_NAME.aurimyrmex`, fallback "Gilded Ants").
- **Gold surge** (`sim/surge.ts`): `surgeT` (seconds left) and `surgeCd` on the ant. On entering combat (or by the group's **Gold Surge** button → command `surgeGroup`, so it works in multiplayer) a ready ant turns gold for 10 s (12 s from tile level 3; 4 / 5 s before the Blaster spec, claude/saiy-ants/09): speed × 1.5, damage × 1.6, attack rate × 1.25; then 30 s of recovery (22 s from level 2), looking dull with drooping antennae and flattened locks. The queen never transforms. Ability **Second Wind** resets every recovery (cooldown 75 s).
- **Render:** gold ripples in from the locks with a small overshoot and out from the gaster; the locks stretch × 1.3 along their own direction, sway on a 2 Hz spring when the ant turns, flutter when it runs; far away the impostor turns gold too; surge sparkles, gold bite sparks and speed lines off the lock tips (close camera only, at most 200 ants); the head never pitches below −0.3 rad so the low lock stays clear of the thorax.
- **Blaster** (`aurimyrmex_blaster`, `sim/saiyBlaster.ts`; CHANGE_PLAN §31, claude/saiy-ants/09): a light, worker-sized ranged caste (6.6 mm, 12 hp, no armour, cost 30 + 6). It holds 40 mm off and spits glowing orbs from its mouth (5 damage, physical: armour applies; every 1.5 s, faster in gold), each hitting the first enemy on its path (walls stop them; allies are never hit). In the gold form every fifth shot is a beam: 9 body lengths down the densest line of enemies, 3 s, a pulse every 0.25 s on everything crossing it, the Blaster planted the whole time (a fling, a grab or death ends it; the gold ending does not), then 2.5 s before the next shot. It backs off from melee only at a walk (60 % of its own speed, gold or not), so melee that reaches it catches it. Model `saiy_blaster` (rounder, larger head, wide jaws round a mouth that glows white-blue, gold in gold form; the six locks swept back further); effects `render/game/blastFx.ts` (instanced orbs and beams played from the events in closed form); sounds `species.blaster_*`. AI colonies raise them (brood mix 0.14) and keep them behind the melee line (they shoot from the shooters' marker spot, as the sprayers do). Termants steal it as "Saiy-Ant Blaster".

#### Sickle-Jaw Termites (*Rhynchotermes perarmatus*) — reference `docs/creatures/rhynchotermes-perarmatus.md`
Built from the user's package `claude/sickle-jaw-termites/` (model kit v2.1, used as built). Species id `rhynchotermes`, castes `rhy_worker`, `rhy_soldier`, `rhy_king`, `rhy_queen` (the kit's caste ids; sim morphs `termite_<caste>`). All numbers live in `SICKLE` (`sim/balance.ts`); the castes' stats are resolved from its multipliers × the baseline Lasius worker (16 HP, 16 mm/s), with the multiplier kept in a comment.

- **Castes.** Worker 5.8 mm (larger than the soldier; 12 HP, × 0.8 speed), soldier ("Sickle-jaw", 4.5 mm, 12.8 HP, × 0.9 speed), king 8.5 mm and queen (the kit models, sizes through `sim/termiteRoyalData.ts` like the Nasute royals). Brood mix 82 / 18; soldier brood costs × 2 and takes × 1.4 as long, paid in plant matter, and shows the pale presoldier for the last 25 %. Royals, the chamber, eggs, the king's guard and death work exactly as for the Nasute Termites (one queen; she is lost, the colony is lost).
- **Food: leaf litter.** A new source kind beside deadwood: food kind `wood` (the plant-matter store shared with the Nasute Termites), `from: 'litter'`, 25 units a patch. Placed from their own RNG stream on maps with a Sickle-Jaw colony (4 per colony, at least 6, two of them 35–60 mm from each Sickle-Jaw nest), 60 % near plant bases and the rest in the open, and topped up on the food schedule while a Sickle-Jaw colony lives. Workers chew 3 bites × 0.3 s per fragment of 1 unit (`litterchip`, drawn as a leaf scrap) and also eat deadwood; Nasute Termites stay on wood; ants never eat plant matter. Corpses as food for ants: × 0.75 / 0.7 / 3 / 6 (worker / soldier / king / queen).
- **Termites fight and gather like ants** (user note 2026-10-25): workers bite like ant workers (0.87 DPS), soldiers forage at a marker on food (carry 2).

**The grab-and-squirt** (`sim/sickleJaws.ts`). State on the soldier: the target in `tgt` / `tk`, the hold in `holdId` / `holdKind` (shared with the hell ants), squirt ticks `rampN`, the free target's id `rampT`, the miss cooldown `snapCd`, the alarm cooldown `alCd`; on the victim `heldBy` (ants) or `data.heldBy` (creatures). All in the snapshot and hash.

1. **Acquire.** From Attack (`combat.attackUpdate`, after the climbing check): a target is *grabbable* if it is an enemy ant or a latchable creature no longer than 2 × the soldier, not a boss, queen or termite king, not held, and not being lunged at by another soldier this tick (a per-tick map on `World.tickCache`; ants update in id order, so the lowest id wins and the other drops the target and takes another). Within 0.6 of its body length (centre to edge: just past its nasus tip; the spec's 1 body length made it grab from too far, user note 2026-10-25) and with the miss cooldown over, it starts the **lunge** (`AS.Snap`); otherwise it closes in.
2. **Lunge.** The grab resolves `round(0.58 × 0.55 s × 20)` = **6 ticks** in (the kit's `LUNGE_SNAP` × `LUNGE_SEC`). Hooked if the target is alive, free and within 0.85 body lengths: a 3-damage bite, the victim's `heldBy` is set, its target cleared, `grab` event, the colony alarm. Otherwise a **miss**: `grabMiss`, back to Attack with a 1 s cooldown.
3. **Hold** (`AS.Hold`). Every tick the victim is pinned with its front in the crossed mandible tips (`SICKLE_SOCKET` from the kit, scaled to the soldier: the socket distance plus the victim's half length), facing the soldier, speed 0 and stunned (so it cannot move, attack or obey orders), and takes the ramp's acid; the soldier is planted (no orders, not pushed by separation, not flung, never releases when hurt). **It ends only when** the victim dies (the soldier drops the corpse, the ramp resets, it takes the next target; `grabRelease` 'victimDied') or the soldier dies (`termites.onTermiteDied` → `holderDied`; the victim is free the next tick: `hellAnts.isHeld` checks the holder; 'holderDied'). Allies free a victim only by killing the soldier.
4. **Free target** (too big to grab, or a boss): at contact range (0.45 body lengths, edge distance: the nasus touching it; 0.7 once squirting, so small shoves don't break it) it squirts with the same ramp and bites (3) once a second; the ramp resets on any tick the target is out of range or a new target is taken; the target moves and fights back as usual. The jet is drawn to the near side of its body, a short point-blank squirt.
5. **The ramp** (pure damage, ignores armour; each soldier ramps on its own): with R = 6 s × 20, s = 2, c = 18 HP/s, H = 20,
   `total(n) = (s·n + (c − s)·n² / 2R) / H` for n ≤ R, then `total(R) + c·(n − R) / H`; the tick deals `total(n + 1) − total(n)`, rounded to 1/1024 HP so the sums are exact. 18 / 60 / 132 HP after 3 / 6 / 10 s; a 90 HP victim dies on squirt tick 150.

- **Alarm** (`sickleAlarm`, cooldown 3 s): a Sickle-Jaw termite hurt, or a soldier grabbing, alerts the colony's termites within 12 body lengths for 8 s; idle or automatic soldiers rush there with the mandibles open (render RUSH); units on a player's marker keep their orders; the alarming termite drums (render ALARM, the `headbang` event).
- **Markers.**

| Marker use | Workers | Soldiers |
|---|---|---|
| Gather (a marker on leaf litter or wood) | chew the sources round the marker, open columns | gather there like other species' soldiers; with nothing to gather in reach they hold the escort ring round the work area (the nasutes' ring, facing outward with the sickles agape: THREAT) and fight what comes. (Spec 09 §2.4, user 2026-11-03: the defensive rows along the route — Eisner's row, `sickleTrail`, the guard posts — are gone.) |
| Attack | follow and fight like ant workers | advance; lunge at grabbable enemies one by one; bite and squirt the big ones |
| Defend | — | the row (in the nest: a ring round the marker); rush on the alarm |
| Recall | home | home (a holding soldier finishes its hold first: holds ignore orders) |
| King, queen | ignore markers | |

- **AI** (same command path as players): brood mix 82 / 18, workers first; open foraging columns with soldiers in the row; in defence the soldiers lock attackers down one by one but **commit at most 60 % of the soldiers within 12 body lengths to holds and keep 2 free** (`mayCommit`; the others bite and squirt and turn on whoever attacks a holder). Raids and nest defence use the shared war AI.
- **Rendering** (`render/termite/termiteLayer.ts` with the kit's `TermiteInstances`, sim hints from `game/antViews.ts`): Snap → the kit's LUNGE on the renderer's own clock from the lunge start (LUNGE until stateT ≥ 0.74, then HOLD with blend 0); in the hold `solveHoldOnVictim` places the head and the jet aim every frame, the jet is `GlueStreams` with `ACID_STREAM` from the nasus tip to the hit point (thickening with the ramp) and `AcidFizz` sits on the victim; free targets use `solveFreeSquirt` (aim clamped to ± 0.4 rad, cached every 4 frames). Held termites play STRUGGLE with acid on an `fxShell` herd; held ants flail (`victimStruggle` mapped onto the ant fields) with acid drawn by the ant glue shell (`max(glue, acid)`). Escort THREAT, alarm ALARM / RUSH, carried leaf scraps `Carry.LEAF`, the rhy larva and presoldier for brood. The nest is dark damp soil (the nest shader's `uCarton` 2, a port of the kit's `createDampSoilMaterial` look: crumbly walls, glossy wet patches, a darker trodden floor, dense soil brood cells) and leaf-litter patches use the kit's `buildLeafLitterGeometry` / `createLeafLitterMaterial`.
- **Sound:** a grab plays the crossed blades snapping (`species.sickle_snap`) and a struggle, a miss the snap on air, the alarm the shared termite drumming (`headbang`); the nearest three holds within earshot repeat the acid smear's fizz (`species.sickle_acid`, faster and louder with the ramp) and the victim's struggle (`combat.struggle`, by its health).

**Balance notes** (`tools/sickle-calibrate.ts`, `tools/termite-income.ts`):
- The spec's "6–8 s to kill a baseline worker" assumed a 90 HP worker (the ramp kills 90 HP on tick 150, as the tests check). This game's baseline Lasius worker has 16 HP, so with the user's ramp unchanged a hold kills it in 2.8 s from the lunge; a Lasius soldier (44 HP) in 5.3 s, a Formica worker in 3.9 s, a Formica soldier (120 HP) in 9.6 s.
- Rescue: two Lasius workers that are beside the soldier when it grabs free their friend 10 times out of 10; starting 3 body lengths away, 1 in 10 (the victim dies first); three workers 3 body lengths away, 9 in 10. One worker never does.
- Plant income (AI colonies, three seeds, 8 min): median 1.52 per forager-minute against Lasius' 1.58 (× 0.96, within ± 10 %; one Lasius seed starved, as before). Soldiers forage too, so they count as foragers.
- **Simplifications.** Covered foraging trails are not built (as for the Nasute Termites); the spec's "workers retreat on the alarm" and "workers bite as a last resort" were replaced by the user's note (workers fight like ants); far termites use the kit's LOD2 mesh, not its baked impostors; acid on a held creature is not drawn (the creature renderers have no shell pass), only the jet and the fizz; a held creature is pinned at the socket but not lifted.

#### Army ants (*Eciton burchellii*) — reference `docs/creatures/eciton-burchellii.md`
Upgraded from the user's package `claude/army-ants/` (2026-10-25). User decisions: **no bivouac** (army ants dig a nest, a queen chamber and brood tiles like every other species; the dormant `colony.bivouac` branch is untouched), **no nomadic/statary phases** (the queen's physogastry is fixed at `ECITON.queenSwell` 0.5), **no queen attendants**. Every number is in `ECITON` (`sim/balance.ts`); the behaviour is in `sim/eciton.ts`, the shared trail in `sim/route.ts`.

- **Castes** (species `eciton`; brood mix 60 / 20 / 12 / 8): Worker `eciton_minor` 4 mm (14 HP, sting), **Porter** `eciton_submajor` 6.5 mm (carry 5, the lankiest legs, loads under the body), Media `eciton_media` 8 mm (role soldier, escorts porters), **Soldier** `eciton_major` 11 mm (70 HP, bite 11, armour 2, never carries, the hook), Queen 22 mm. Costs: 10/2, 16/3, 28/5, 90/12. The old id `eciton_soldier` is an alias of `eciton_major` (`CASTE_ALIAS`: `casteOf`, the `?battle=` URL, and `restoreWorld`, which renames old ids in saved states; the morph registry keeps the alias too).
- **Diet:** insects, corpses and crumbs of them (`ECITON.foodKinds`, `diet.edible`): no seeds, fruit, honeydew or fungus. The food view highlights only what they eat.
- **Swarm raid** (any army-ant group at a surface marker; `c.ecRaid[marker]` in the state): the front is an arc across the raid direction (nest entrance → marker), half-width 2.2 × √(raiders) Worker lengths, capped at ¾ of the raid area; the raiders fill a band behind it ~1.3 body lengths apart (lateral place by roll index with a little jitter, depth by id). The front starts on the marker's near edge and creeps on at 0.35 × a Worker's speed while 30 % of the raiders keep up with it, roams 2 × the marker radius round the marker and swings back in (0.9 rad either side of the marker, alternately) at the edge, at water or rock. Each raider **pulses**: runs 1.6 body lengths past its place, falls back 0.5 without turning, waits 1.2–2.4 s (a hash of id and pulse count, no RNG draw) and goes again. Food within 3 body lengths is bitten up and carried home (porters pass over crumbs under 1.5 units). Raiders with water or rock between them and their place go round on the front's own flow field. Small creatures (≤ 30 mm, not bosses, not held) within 36 mm of the front centre run from it for 2.5 s (flushed).
- **Three lanes** (Couzin & Franks 2003): laden ants walk home down the middle (the home flow field); outbound ants follow the trail 0.9 body lengths to one side (by id parity, so both edges carry outbound traffic) and step further aside (× 1.8) for 0.6 s when a laden nestmate comes head-on.
- **Soldier posts:** with at least `guard.minMajors` (3) Soldiers alive, the Soldiers sent to a raid man posts along the whole trail, entrance → marker → front (`R.posts`, recomputed every second in the state so a restored game has the same posts): one per Soldier after `guard.reserve` (1) who stays with the raid, at most one per 6 Soldier lengths plus 2 + 2 extra, spread so they are densest at both ends (arc length warped by u − ½·sin 2πu / 2π), alternating sides 1.2 lengths off the trail, facing out. At a post: `AS.Guard`, pose GUARD (fore legs raised, body pitched up 15°, head up, mandibles open); it engages enemies within 8 of its lengths, then walks back. With fewer Soldiers there are no posts and they raid with the others (the user's rule).
- **Porters** carry the load under the body (`porter.underFwd` 0.1 L ahead of the middle; render pose PORTER, the item drawn at 0.2 L and ≤ 0.45 L long). **Team carries:** a porter at an item up to 3 × its load takes it whole when 2 unladen raiders are within 4 of its lengths; they walk beside the load (`helpOf`) and the team moves at 0.8 ×. A media walks beside a laden porter heading home (two per porter at most).
- **Living bridges** (`c.ecLinks`, kind 1): where the trail runs over water (the 8 mm flow cells cut the corner of a puddle) or detours round water by ≥ 1.4 × a span of at most 12 links, Workers walking out fill the slots one by one from the nest end (`AS.Bridge`, pose BRIDGE, on the water surface) once the trail is busy (≥ 3 ants passing an end per 10 s). Finished, laden ants at the marker end and outbound ants at the nest end walk across it (`xing`) at 0.9 ×; after 15 s of low traffic the links let go from the far end and walk off to dry ground. **Pothole plugs** (kind 2): dips of ≥ 0.15 mm in the trail (up to 6, 10 mm apart) slow army ants to 0.6 × until a Worker lies in each (`AS.Plug`, pose PLUG). Link ants hold still: they are not crowded, do not fight back and stay out of the separation.
- **Combat:** the Soldier's hook pins an ant it bites for 4 s and bites × 1.5 through no armour; a creature shaking off its riders loses a hooked Soldier only 30 % of the time. Three or more army ants holding (or riding) an ant or a non-boss creature spread-eagle it (pinned; a creature can turn and bite but not walk).
- **Render** (`render/ants/antGeometry.ts`, `antMaterial.ts`, `morphs.ts`, `game/antViews.ts`): builder options `mandible.hook / barb` (fishhook tips, barbed points), `head.frontMix` (front-of-head gradient; replaces the old `eciton_soldier` special case), `head.sockets`, `waist.thick`, `gaster.segs / stripes / stripeW / physo` (`uPhyso`: the queen's `swell`), `gait.lift / duty` (high stepping), `rig.carryUnder`; poses 10 PORTER, 11 GUARD, 12 BRIDGE, 13 PLUG (8 and 9 were already the sim's ALARM and CARRY). Antennae sweep 1.6 × faster. Every other species' geometry hashes the same as before (`tools/morph-hash.ts`, checked by `tests/eciton.ts`).
- **Sound:** quicker, lighter footsteps; a dry clack when a Soldier's hook goes in; a struggle when a victim is spread-eagled; a rustle as a bridge link joins.
- **AI** (`sim/colonyAI.ts`): brood mix 60 / 18 / 10 / 12 (Soldiers early enough to man the posts); marker I goes on the richest insect food in reach, and moves on once less than `aiRecallFood` (10) is left round it; the Media and Soldier groups go out with the raid once there are 3 or more Soldiers (with fewer they stay home and defend).
- **Performance** (`tools/eciton-stress.ts`): 600 army ants raiding one marker take 8.2 ms a simulation tick against 4.4 ms for 600 black garden ants foraging on the same map (every raider moves all the time). One flow field per raid (to the front centre) — a field per ant's own slot was rebuilt on every call (119 ms a tick).
- **Also fixed:** the surface flow field compared Float64 heap priorities with Float32 distances, so a live entry whose distance rounded down looked stale and its cell was never expanded: invisible walls that sent routes on long detours (every species). It now compares at float32 precision.

#### Termants (*Chimaeromyrmex termitoides*, fictional) — reference `docs/creatures/chimaeromyrmex-termitoides.md`
From the user's package `claude/termyrms/` (2026-10-25). An ant–termite hybrid that raises the castes of the species it eats. Not EotU's design: names, text and numbers are original. Every number is in `TERMANT` (`sim/balance.ts`); the behaviour is in `sim/termants.ts`; the models in `render/ants/termantMorphs.ts` (shared builder, new opt-in options: frontal pore, no eyes, bead antennae, soft striped gaster with a gut patch, smooth mesosoma; `uSoft` abdomen jiggle that deflates on death).

- **Castes:** worker 5 mm (formic-acid opener, gathers wood), soldier 7 mm (glue burst; gathers and fights like an ant's soldier), king 7.5 mm (spawned beside the queen; role `king`, never in caste ratios), queen 12 mm. Ratio 85 / 15. One queen and no replacement queens (user note, 2026-10-25): when she dies the colony is lost, king or not.
- **Genes → stolen castes:** samples credited at the store (`termantDeposit`) from enemy corpses only (size classes 1 / 2 / 4 / 7, creatures 3; pieces cut from a corpse carry their share). 12 samples (18 heavy) unlock the source species' caste from `STOLEN_CASTES`; it joins `colony.castes`, so everything about it is that species' own. Max 3; a fourth waits until one is forgotten (command `forgetCaste`: tiles refunded, living ants stay, samples to half). Tiles ×1.5. Corpses linger 25 s in Termant games so they can be carried home. Command `corpsePriority` makes workers fetch the corpses of still-short species first.
- **Glue burst** (`glueT` on ants and creatures): +3 damage, speed ×0.4 for 3 s, formic acid ×2 meanwhile. **One food store** (user 2026-11-02): dead wood, leaf litter and leaves go into the food store with everything else (wood at `TERMANT.wood.toFood` 0.5 food a unit, leaves 1); an old save's wood store turns into food on load. **Carton walls:** tile `carton`, paid from the food store, 120 HP, blocks enemies (they chew it), own ants pass, wall points for upgrades.
- **Ability:** Alarm Drumming (colony alarmed 15 s, every glue burst ready; 70 s). **UI:** Genome tab, wood in the top bar, stolen names on tiles and cards. **Render:** stolen-caste amber tint (code in `aD.z`, see `antMaterial.TINT_GLSL`). **AI:** mix follows the stolen castes, forgets the least-used, carton walls when invaded, raids sooner a rival whose genes it nearly has.

### 3.12 Underground areas (`sim/areas.ts`, Revision 2)
**Structure**
- A level has one **surface** and **up to 6 underground areas**. Each is a self-contained top-down hex map (its own `NestGrid`, flow fields, scene and camera), with the same rendering and rules as the home nest.
- Area kinds:
  - **home nest**: always area 1;
  - **enemy nests**: rival colonies, each with a queen, tiles and brood;
  - **neutral caves/lairs**: pre-dug caverns holding food or creatures, such as a spider's burrow or a beetle den;
  - **allied nests**: friendly AI colonies on the player's team, as in special missions.
- Each area has a **number (1–6) and a colour**. Home is 1; the others are numbered in the order they appear in the level.

**Entrances**
- Areas connect to the surface **only through entrances** (3.12b). A colony's nest has one, a wide 7-hex flower with three holes in the anthill above; a creature cave or lair keeps its single tunnel and hole (decision 2026-11-01: the one-entrance rework leaves caves as they were; they share the code — `entranceTop`, `entranceInner`, the exit field — through a tunnel's top and bottom).
- Anything that walks into an entrance is moved to the matching spot on the other map, with a short scurry-in fade on both sides.

**Control and survival**
- Placing a marker on an entrance sends a group into that area (3.9).
- Ants that cannot find a route back to their own queen (no path to any exit, or their colony has fallen) take damage over time and die, as in EotU.

**Teams.** Colonies have a team. Allies share the player's team: they never fight each other, and allied ants count for area access.

**Simulation.** All areas simulate at full detail at all times. Only the viewed one is rendered (others at reduced animation detail).

**Implementation (done).**
- Spaces: colony nests are `colony + 1`; caves start at 64. `World.grids` / `gridFlows` hold every underground map keyed by space; `entrancesOf(space)` and `areaCentre(space)` serve nests and caves alike. Saves from version 1 (keyed by colony) are converted on load.
- `areasFor(w, colony)` numbers the areas from the viewer's side (home 1, then colony nests, then caves; at most 6) with colours `#d9a441, #d0554a, #5b8ed6, #a874d8, #4fb595, #e0873c`.
- `areaOpen` applies the access rule; `teamPresence` counts your and allied ants (and allied creatures) per space.
- Caves (`createCave`): a 26 × 22 hex map with an irregular cavern of radius 3 plus two side pockets, a tunnel to one ramp, food scattered on the floor (seeds, dead insects). Lairs get their creature in Phase 10.
- A marker dropped within 12 mm of another area's surface entrance moves to the top of that entrance's ramp in the area (`entranceAt`). Marker ants on the surface walk there (`goToArea`) and go down; foragers in a cave or another nest pick up loose food near their marker and carry it home (`collectUnderground`).
- No route home: once a second, an ant whose colony has fallen, which is outside with no entrance home, or which is underground with no path to any exit loses health so that it dies after `BALANCE.lostDeathTime` (30 s).
- Scurry fade: on the surface an ant shrinks and sinks as it reaches a hole; underground it grows in from the ramp for 0.45 s after arriving.

### 3.12b Entrances (`sim/entrances.ts`; claude/maps/02-spec-nest-entrances 2026-10-26; one-entrance rework 2026-11-01)
**History.** 2026-10-26: one main entrance (a 3-hex tunnel) plus up to two extra entrances the player dug out of marked spots, plugged and reopened. 2026-11-01 (user spec "One Wide Underground Entrance per Nest, Three Surface Holes per Anthill", decisions: a 7-hex flower; the three holes share it; always open): extra entrances, spots, shafts, entrance digs, plugging and the `entrance` command are gone. Kept from the first spec: species surface models, the validator, throughput, invasion, collapse, markers, the transition fade.

**Underground: one wide entrance.**
- Each colony's nest has exactly one entrance: a hex and its six neighbours (`NestGrid.flowers[0]`, centre first; `entrances = [centre]`), all dug at founding. `createColony` walks the passage north from the queen's hex (every species alike) and centres the flower on its second-last hex whose neighbours all lie inside the grid (`flowerOver`), so its top edge sits where the old tunnel's top did; the ring round it stays soil except for the passage. `tunnels[0]` is its **spine** — the top hex (farthest from the queen), the centre, the inner hex — the line the floor ramps along. `flowerEdges(0)`: `top`, the three hexes farthest out (ants arrive and leave there), and `inner`, the three nearest the nest.
- `isEntrance` covers all seven: no tiles; ants move on them at `ENTRANCE.tunnelSpeed` (a level I highway). Digging anywhere never makes an entrance, for the player or the AI; Dig and Delete do nothing special there.
- **Look.** `NestTerrain.heightAt` ramps the flower as one wide slope (flat 1.75 R either side of the spine, fading over 0.75 R) rising to the surface at its top edge; the floor shader treats it as one opening (pale loose soil worn along the middle, fading into the floor at its rim, its top edge darkening toward the surface) with one soft shaft of daylight (moonlight at night) across its upper middle (`uEnt`, `uEntR`); the species' bits (thatch, leaf scraps, carton flakes, frass, worked soil) lie round its rim (`tileDecor`); a wide light shaft hangs over it. A fallen-in entrance is capped with soil over all seven hexes.
- **Arriving.** An ant coming down any hole appears on one of the three top hexes, picked by a hash of its id and the tick (not the simulation's random numbers), at a hashed point inside it, facing down into the nest. **Leaving:** the exit field leads to the three top hexes' cores; an ant on one of them climbs out (`tryExit`).
- **Defenders** (home guards, and termite majors, who all hold the choke) post on its inner-edge hexes, spread by id (`entranceInner`).

**Surface: three holes per anthill.**
- `Colony.entrances` holds the anthill's three holes (`ENTRANCE.holes`): one `Entrance` record per hole, all with the flower's centre as `q`, each with its own throughput credit (`cr`, `crT`), cave-in `fall` and traffic count `n`. `entrancesOf(space)` returns them for a nest (one per hole; a cave's single hole).
- **Placement** (`holeSpots`, no random numbers): an authored map — the colony site's main entrance spot and its two extra spots (`SiteHexes.entrances[0]`, `extras`; the authored ones or two dry hexes on the inner ring about 120° either side). Elsewhere (generated maps, the formicarium, the arena) — three points `ENTRANCE.holeR[species]` (16–26 mm) from the colony's centre, 120° apart, the first toward the flower's side, each moved to the nearest walkable ground and kept `ENTRANCE.holeGap` (16 mm) from the others. The map validator checks that every site has its three holes, dry, off water, walls and flood zones, reachable by land, and at least `holeGap` apart.
- **Leaving** (`exitHole`): the hole nearest where the ant is going — its marker (distance along the marker's shared surface field `mk:<colony>:<i>`, the one its walk there uses; straight distance when the field reaches no hole), the food, ant or creature it is after (straight distance) — else one by its id. While that hole has no credit it takes another of the anthill's with credit not much farther on its way (`switchMm` 14 + `switchFrac` 0.25 of the way; any for an ant going nowhere in particular), in turn by id, so a crowd spreads over all three; otherwise it waits in the flower, facing up.
- **Coming in** (`holeIn`; home, raiders, visitors): the nearest open hole; while it is busy, another with credit at most `switchMm` farther. Enemies and creatures may go down any hole and arrive in the flower — the nest's one chokepoint, wider than before.
- **Throughput**: each hole lets `ENTRANCE.passPerS` (10) ants through a second, in and out together, with a burst of `ENTRANCE.burst` (4), so an anthill moves three times one hole's traffic (a crowd of 60 leaves in about half the time it took through one hole: `tests/entrances.ts`).
- **Always open.** Nothing plugs a hole. A fallen colony's three holes (and its flower) cave in over `ENTRANCE.collapseS` (60 s): nobody goes in at once; ants can climb out until they have fallen in.
- **Markers**: a marker dropped within `ENTRANCE_SNAP` (12 mm) of any hole of another area means "this entrance": it goes down to the flower's centre (`entranceAt`). One placed in the flower is a marker in that nest.
- **Refuse**: the dead and waste go to `refuseSpot` — beside the anthill, `ENTRANCE.refuseMm` beyond its holes, between the first two (the leafcutters' dump is drawn there).

**Commands, saves, multiplayer.**
- `entrance` (wire id 23) stays in the codec so old replays parse, and is always rejected ("Entrances are always open"); `speedVote` keeps 24. `BUILD_ID` was `ud-mp-6` for this rework (`ud-mp-7` with the 1.10 × nest hexes; `ud-mp-8` with tiles paid when ordered; `ud-mp-9` with the AI allies' `callHelp`, wire 25, §3.11): older builds cannot join.
- Save version 3. `upgradeWorldEntrances` (World constructor; again in `restoreWorld` once a binary snapshot's grids are attached) is idempotent: an older nest's extra entrances, spots and shafts are dropped (their dug hexes stay plain dug floor); the flower goes over the old main tunnel as a new nest's goes over its passage, its 7 hexes dug; a tile on one of them moves to the nearest free dug hex (or its cost is refunded) and the load log says so; ants and food stay where they are (the old tunnels stay dug); the three holes are rebuilt from the site or the fallback, keeping the old main hole's credit and cave-in. `normalizeEntrance` drops `shut` and `work` and adds `n` in a fixed order (canonical snapshots). The worker sends `entrances`, `tunnels` and `flowers` with each grid delta.

**Surface models** (`render/game/entranceModels.ts`, notes in `docs/creatures/entrances.md`): one structure per colony centred between its three holes, which are alike (no main/extra sizes): black garden ants and Plagiaria — a low crater of crumbly soil pellets, the holes in its rampart (a flat stone over one); Termants — the same, carton-reinforced, carton collars in each throat; red wood ants — the thatch dome, holes in its flanks, worn trails out past each; leafcutters — a wide bare-soil mound with three big craters, leaf fragments and trails leading in, the refuse dump beside it; fire ants — the worked-soil dome (`render/game/mounds.ts`, now centred over the holes) with three small holes at its edge; army ants — the bivouac with three gaps in its skirt (the ants stream in and out of them); hell ants — three small neat holes on a minimal soil ring in leaf litter (a reconstruction); Gilded Ants — the stump with a root running out to each hole, frass below; nasute termites — the carton nest with three openings at its base, gallery tubes leading away between them; sickle-jaw termites — three small openings with soil collars in the litter. Craters and mounds of loose soil fade into the ground at their edge; grass does not grow through anthills. Meshes rebuild only when the anthill grows a size step or caves in.

**Minimap and UI.** Surface: a queen crown in the colony's colour at each anthill's centre, a dot on each of its three holes (caves and fallen nests: an arrow). Nest: one arrow on the flower. Hovering a hole or the flower: area, owner, open or caving in, and the ants through each hole over the last `ENTRANCE.trafficS` (10) s (`Entrance.n`, sampled by the session).

### 3.12c Nest floods and the all-out raid (`sim/nestFlood.ts`; claude/story/06-spec-levels-5-7-and-lengths.md §4, level 6 "High Water"; 2026-11-03)
Nothing floods in a skirmish: only a story (or the dev URL) calls the API. All numbers are `NEST_FLOOD` in balance.ts.

**API** (`sim/nestFlood.ts`)
- `startNestFlood(w, colonyId, opts?: { fillSec?, delaySec? }): boolean` — the water starts pouring into that colony's nest now (or after `delaySec`) and fills it in about `fillSec` (default `fillSec` 45 s). False when the colony has no nest or is already flooding or flooded.
- `nestFloodFraction(w, colonyId)` — 0..1 of its open hexes under water; `isHexFlooded(w, colonyId, q)`; `floodedAt(w, space, x, y)`.
- `forceAllOut(w, colonyId, targetId)` — the all-out raid (below); its state is `c.aiWar.allOut` (and `c.aiWar.target`). Nothing happens when either colony has fallen or they are on one team.
- The system `nestFlood` runs every tick after the storms (`mapGen.registerSystems`). Events: `{ t: 'nestFlood', colony, phase: 'start' | 'full', x, y }` (x, y its anthill on the surface).
- State: `Colony.nestFlood = { phase 0 waiting / 1 filling / 2 full, t0, fill, q: hexes under water in the order they went under, at: when each did }`; per unit `uw` (seconds of breath used; ants, brood, creatures) and on ants `fl` (driven to higher ground) and `flB` (brood it is fetching). Plain data, optional: saves and snapshots round-trip, older saves load. The fill plan (each hex's depth, the order) and the mask of flooded hexes are caches on the World (`floodCache`), a pure function of the grid and that state.

**The water.** It pours in at the entrance and fills the nest from its lowest part back up to the entrance. The nest plane is flat, so "low" is how far a hex lies from the entrance's top along the tunnels (a breadth-first walk over the open hexes — real nests run downhill from their entrance and the galleries farthest in are the deepest); among hexes as far in, the one farther from the entrance in a straight line first, then the lower index. The open volume (dug hexes and hexes being dug) fills at a steady inflow, one hex at a time: a big chamber takes longer than a tunnel, and the waterline (the smallest depth under water) climbs toward the entrance; the entrance's top hexes go last. Hexes dug while it fills join the volume. It never drains (the river stays up).

**Under water.** An ant, the queen, a creature or a brood item on a flooded hex holds its breath `breathS` (6 s), then loses `drownFrac` (10 %) of its maximum health a second (creatures `creatureDrownFrac` 5 %) until it drowns (`HIT.DROWN`): 16 s from full health. Brood is dead after `breathS` + `broodS` (10 s). Out of the water breath comes back `breathBack` (2) times as fast. Ants swim at `swimMul` (0.45) of their speed (`movement.antSpeed`). A load other than brood is washed out of the jaws (food and leaves are lost, a corpse is let go, soil is mud); loose food on a flooded hex floats off (corpses stay). A full nest drowns everything left inside; the queen's death ends the colony by the usual rule — and then, as for any fallen colony, its ants outside die within `lostDeathTime` (30 s).

**Higher ground.** The colony's ants at home (the home column, not fighting) keep at their work until the water comes within `keepAbove` (2) hexes of them; then they drop what they are doing, climb toward the entrance along the exit field until they are `keepAbove` + 1 hexes above the water, and wait there (antennae up, grooming), climbing again as it rises (Lasius do not raft, so they end on the entrance ramp). Free workers fetch brood lying within `rescueAhead` (3) hexes above the water (not under it yet; one worker per item, within `rescueR` 90 mm) and set it down out of the water's way. Ants once driven up take no more nest jobs. A worker on a job gives it up when it is in the water or its job hex is about to go under. Visitors, raiders and the colony's own groups out at a marker keep their orders (they drown if they stay in the water). The info card says "Escaping the rising water".

**Tiles under water stop working.** No eggs are delivered to them and their larvae stop growing (they neither grow nor hatch); nothing is built, upgraded or taken apart there; stores, gardens and the queen's tiles hold nothing (`recomputeTileCaps` leaves them out, so the food above what the dry stores hold is lost — washed out and spoiled); pastures and warming tiles give nothing; no tile can be placed on a flooded hex ("This ground is under water"). No hex is dug from the water: a dig job needs a dry dug neighbour that is not about to flood, and none runs within `keepAbove` of the water. While the queen's hex is under water, or about to be, she lays no eggs and the failsafe nanitic does not come.

**All-out** (`forceAllOut` → `warAI.startAllOut`; e.g. a colony whose nest is about to flood). Every group but the queen's own (her chamber's workers stay with her as nurses: at most seven) goes to marker III on the target's queen — soldiers, majors and workers alike — and the marker gets "no gathering" (nothing is carried home from it: the workers fight). The defence marker, the forage marker and any help for an ally are lifted. Every think (`aiWar.every`, 4 s) `allOutTick` puts the marker back on her and sends every group but the queen's again (new hatchlings join): no defence of its own nest, no retreat (`retreatAt`, `maxRaid` do not apply), no gathering point, no help for allies, no forage (`forageTick` stands down). It ends only when her colony falls or she dies (then the groups come home as after any raid, `allOut` false); while the colony lives it never stops. It works for a colony without the AI too (`colonySystem` runs its war brain while `allOut`). A colony it is never called on plays exactly as before (`tests/nestFlood.ts`: a skirmish's state hash is the same with the flood system removed).

**Look** (`render/nest/nestWater.ts`, made by the nest view when the owner's nest first floods): murky, silty river water — the surface floods' absorbed-with-depth murk, browner, on a clear-coated surface with drifting ripples, a frothy rim at the waterline and faint glints — standing in the flooded hexes. Each hex's water rises from the floor to `depthOfWall` (0.6) of the wall height over `riseS` (2.5 s) after it goes under, so the surface climbs the wall slopes and the ants on the floor sink into the murk (never hidden: at most 84 % opaque). While the nest fills, a stream pours in over the top of the entrance ramp as a wide sheet down its spine, then runs down the tunnels (meandering a little, dark and glossy, froth threads moving down it) to every place the pool begins. One vertex per raster cell round the nest's open hexes, rewritten only while the levels move; the plane runs on under the walls so the walls cut the shore. The nest minimap tints the flooded hexes muddy blue. Dev: `?floodNest=<colony index>&floodAt=<s>[&floodFill=<s>]` (`GameSetup.devNestFlood`); `tests/browser/nest_flood.py` renders the before / during / late / after sheet (`docs/story/shots/nest_flood_*.jpg`).
### 3.12c A shared underground: set tunnel routes between nests (`sim/tunnels.ts`, `game/fog.ts`; claude/underground/01-spec-shared-underground-tunnels.md, user 2026-11-06; CHANGE_PLAN §27)

The game's own feature: in EotU every nest is sealed and an enemy gets in only by the surface entrance. Here every nest lies in one shared underground, and a colony may dig a **set tunnel route** from its own nest into a neighbour's — to invade, or (allies) to link nests. Surface-entrance invasions are unchanged.

**Layout.** Every colony nest grid is the 34 × 30 diggable interior as before, plus a ring of `TUNNELS.margin` (8) hexes of **rock** (`SOIL_ROCK`): nothing digs or breaks it, titans included (`isHexDiggable`, `carve`, `breakHex`), and it is the wall of every route. Caves keep their grids. Routes are generated once at match start from the anthills' positions (`generateRoutes`; a story level decides with `GameSetup.tunnels`: `'auto'`, `'none'` — the story default — or authored pairs): up to `allPairsMax` (4) colonies a route between every pair, more colonies each nest's `neighbours` (3) nearest, shortest first, dropping any whose surface line crosses an accepted route. A route is two **halves**, one in each nest's grid: from a **gate** on the interior's edge facing the other nest (brownish loosened soil, `SOIL_GATE`, drawn readable in the dark; at least `gateAway` 4 hexes from the entrance flower and `gateGap` 5 from other gates) outward through the margin to the grid's **rim**, where the halves meet (the route's halfway point). The centreline is a walk toward the rim in the neighbour's direction with a sine wobble of `wobble` (1) hex; the band is every margin hex within a step of it (three wide, no rock pockets), tagged `hexRoute` and made route soil (`SOIL_ROUTE`: diggable, drawn as rock until dug — the route is not visible beyond the gate). Each half's `steps` run from the gate (step 0, one hex) to the rim; `dir` is the rim's outward edge. `tools/tunnel-check.ts` validates every map, 2–10 colonies.

**Digging.** The Dig tool on a gate starts (or pauses) the route (`dig` on a gate maps to the `digRoute {route, on}` command, wire 26; route hexes cannot be designated one by one). A colony digs **one route at a time** (`Colony.routeDig`; marking another pauses the first, its dug hexes stay). `routeFrontier` gives the next hexes: first the way to its own gate if the nest's floor does not reach it (a passage planned by `planBreach`, dug from the floor outward — the AI's nests rarely reach the edge); then its own half step by step from the gate; once through to the rim, the partner's half from the rim inward — its rim step dug **from across the rim** (the digger stands in its own rim step, `crossSpot`), then it walks through and digs on; at the partner's gate, the **breach** into the partner's dug floor (`planBreach`, the shortest way through diggable interior). Hexes dug from either side count: a defender or an ally digging the same route from its own gate meets the attacker in the middle. Route hexes cost `hexWorkMul` (3) × the nest's points; a normal crew of six level-1 workers opens a route in about 4–6 min alone, 3–4 min when both sides dig (`tools/tunnel-dig-probe.ts`). Dig speed is data: `CasteDef.digRate` × `SpeciesDef.digRate` (all 1 now; digging specialists later). Jobs carry a space (`Ant.jobS`) for hexes past the rim; marker groups never take them.

**Opening, crossing, moving.** `tunnelTick` (once a second) opens a route for good when both halves are dug through (`tunnelOpen`), and tells a gate's owner when the gate joins its floor (`tunnelBreach`, `by` the colony that dug in). Units walk through, no teleport: `crossings` (every tick, before the ants move) carries a unit standing in a rim step past `crossFrac` (0.45 × R) toward the rim over to the mirrored place in the partner's rim step, heading inward, in the partner's space (the halves face each other, left ↔ right). An open route carries anyone, creatures included (a titan raid walks on through a linked nest); a closed one only the digger's own units once its side is through. `goToArea`, `goHome`, `goOut` and `hasRouteHome` take a usable route between two nests instead of climbing out (`walkRoute`: the space's `route:<id>` field to the rim step, then out over the rim); markers in the other nest send groups through. A dead colony's routes stay as they are (open ones usable by everyone). Tiles stay off route hexes unless the species has `satelliteNests` (`tileAllowedOnRoute`: the hook for multiple-queen species, nothing hard-codes "never"); the AI's chamber planner keeps off gates and route hexes.

**Warnings and fog.** When an enemy's frontier comes within `warnRange` (3) steps of a gate and the route is closed, the owner gets `tunnelWarn` once (toast "Something is digging toward your nest", click to look; tab alert; a red ! over the gate until the route opens) and `tunnelDig` every `warnEvery` (4) s (muffled bites and grains from behind the wall). Allies digging toward each other raise no alarm. Enemy diggers still **sealed** behind a route's soil (`sealedAt`: a closed route's steps beyond what the owner has dug from its gate; an open route's breach not yet joined) are not in the nest: no invasion alarm, no `intruders`, not a `threat`. The **fog** is client-side only (`game/fog.ts`; the sim knows everything and stays deterministic, AI colonies decide as before): per viewed space a level per hex — seen, remembered (dimmed, no units) or dark — and a sealed set (drawn as solid rock by the nest renderer, hiding whatever stands in it). A cave, an own or allied nest: all seen but the sealed hexes. An enemy nest a unit of the viewer's team entered by the surface (`Ant.ent ≥ 0`): all seen, as before. An enemy nest reached only by tunnel (`ent` −2): the dug hexes within `sight` (5) of the viewer's units — while the route is closed, only the route's own hexes; the rest remembered or dark until explored. **Hints**: while the viewer's diggers are within `hintRange` (3) steps of the far gate of a closed route, signs past their frontier in the far nest — a red ! on enemy ants within hintRange hexes of that gate, a food mark, a brood mark, a creature mark (`render/game/routeSigns.ts`, camera-facing sprites). The nest renderer carries the levels in the hex texture's flag bits 4–5, the minimap draws gates (brown, red when warned), open routes (a line to the rim) and the fog, and hides units out of sight.

**Tabs and camera.** A partner nest's tab opens while the viewer's team has units in it (its diggers past the rim count). Each nest view draws its half up to the rim; scrolling the nest camera against the rim inside an open (or, for the digger, passable) route's rim step cuts (fade) to the partner nest at its rim step and lights its tab (`GameSession.updateTunnelView`); following a unit through the tunnel follows as ever.

**AI** (`warAI.ts`, `TUNNELS.ai`). From `from[level]` seconds (Easy never, 900/600/420 s) with `chance[level]` at each war-brain decision, a colony with a raid target and a closed route to it starts digging it instead of marching (`startTunnel`): its fighters mass at its gate (ATTACK there) while the workers dig; when the route is usable the raid goes through (ATTACK on the target queen; the pathing takes the route). Defence: a warned closed gate is a `threat` at the gate (guards go there); from `meetFrom` (Hard) the colony digs the same route to meet the attackers (`meetDiggers`). Allies: an idle AI ally digs the route to its nearest ally from `allyLinkFrom` (300 s) (`linkAlly`); once linked, help walks straight through (`travelTime` prefers the tunnel, `steerHelp` skips the surface stage). `tools/tunnel-ai-probe.ts` plays it headless.

**Saves and net.** Save version 4: `upgradeWorldTunnels` (World constructor after `reindex`; again in `restoreWorld` once a binary snapshot's grids are attached; idempotent) embeds every margin-less colony grid in one with the margin (`NestGrid.embed`: every hex index and position in that space shifted by the margin — tiles, entrances, ants, brood, food, creatures, markers, intruders, the AI's chambers) and generates the routes afresh, all closed, with a load message. `NestGridSnap` / `serialize` carry `hexRoute` (optional: older snapshots have none). `BUILD_ID` `ud-mp-13` (the `digRoute` command, the margin, the routes; `ud-mp-12` went to the story merge). Fog never touches the sim. Tests: `tests/tunnels.ts` (in `npm test`); stills: `tests/browser/tunnels.py` → `docs/underground/tunnels/`.

### 3.13 Battle arena (`sim/arena.ts`, `sim/arenaState.ts`, `ui/arenaPanel.ts`; 2026-10-25)
The user asked for an arena "like the EotU battle arena" for 2, 3 or 4 teams, also to make the creature-climbing mechanic easier to test.

**Research (Empires of the Undergrowth's arcade Battle Arena; no text or assets copied).** Its arena is a spectator sandbox: you click a creature's icon to drop units onto one of **two sides** (left/right, switched with buttons), up to 50 per click; some creatures and titans can be set to higher levels; units can attack on their own (they cross the map toward the other side and fight what they meet) or wait for orders; only mobile, aggressive creatures are offered; stats are the story-mode stats. Sources: the official wiki's Arcade Mode page (wiki.hoodedhorse.com/Empires_of_the_Undergrowth/Arcade_Mode) and the developer's demo news post. Our version keeps the idea (pick, drop, watch) and goes further where the user asked: up to four teams, creatures fighting creatures, and tools for watching climbs.

**Design.**
- **Teams are colonies.** One colony per team (all `lasius`, AI off, no starting ants); each has a nest because the engine needs one, placed out at the map's edge and never used. Ants belong to their team's colony; creatures carry it as their `faction`. Team colours: Red, Blue, Green, Gold (render only, `TEAM_COLORS`).
- **No economy:** `mode.arena` turns off eggs, nanitics, jobs, colony loss, lost-route deaths and food respawn; the map has no food, aphids, plants, puddles or caves. Corpses sink as usual; creature carcasses go after `ARENA.carcassSec`.
- **Spawning** (command `arenaSpawn`): any caste of any species except queens, kings and nanitics, and any creature but the immobile antlion; 1/5/10/25/50 at a time, level I–III (tile-level health and damage; for creatures `data.power`), in a sunflower spiral round the team's corner (two face each other, three in a triangle, four in the corners) or round a clicked point (Place tool). At most `ARENA.maxUnits` (700) at once.
- **Stances** (command `arenaStance`): **Charge** — the team's marker I goes to the enemy unit nearest the team's centre every second (`arenaSystem`), so its ants walk there and fight what comes in range; its creatures go for the nearest enemy. **Hold** — the marker stays at the corner; creatures keep to their own post (`holdLeash`). **Passive** — nobody walks or attacks (a dummy: a passive stag beetle is the easy climbing test).
- **Fights:** arena ants only fight (no foraging or going home). Team creatures fight other teams' creatures with a generic melee (walk up, face, bite on their own interval, venom, level) and leave ants to their own programs; creature programs skip their own team's ants; ants skip their own team's creatures (targeting, nasute glue, acid splash). Arena creatures never flee. Wild creatures (none spawn here) would be everyone's enemy.
- **The round:** a fight starts once two teams have units; the last team standing wins (a message and the scoreboard banner); Clear all (command `arenaClear −1`) starts a new round; Clear team removes one team's units.
- **UI:** the single-player menu's Battle Arena tab (2/3/4 teams, the floor: formicarium by default) and `?play=1&mode=arena&teams=N`; the arena panel (team picker with live counts, stance, roster by species or creatures, count, level, Place, Clear, pause and speeds ¼×–4×, climb rails and hitbox views); a scoreboard (units, health bar, losses, round time, winner); the team on the info card; a ring in the team colour under every unit (`render/game/teamRings.ts`). The colony panels, markers, minimaps and stores are hidden.
- **Determinism and multiplayer:** every action is a command with a wire format, so replays and snapshots carry the arena; the lobby does not offer it yet (single-player only).
- Numbers: `ARENA` in `sim/balance.ts`. Tests: `tests/arena.ts`.

### 3.14 Surface maps: survey for the new maps (2026-10-26, before any change)
The brief (`docs/maps/brief.md`) replaces the four procedural surface styles (meadow, forest, sandy, riverbank; the formicarium stays for the arena) with five authored maps of 1,400–1,800 mm, a surface hex grid, authored water with flat crossings, floods and solid walls. What the code does today, and what each system needs:

| System | Where | Sim / render | Today | At 1,400–1,800 mm with authored water and walls |
|---|---|---|---|---|
| Terrain recipe | `world/terrain.ts` `TerrainParams` :50, `generate` :106; `SimState.terrain` | sim (deterministic) | Rebuilt from `{seed, style, width, depth, sculpt[], water[], floodLevel}` on load, snapshot and worker start (`world.ts:61`); never serialized | Add a map id to the params; build heights and the hex layout from the map file + seed |
| Heightfield arrays | `terrain.ts` `res = 2` :71 | sim | heights, overlay, water (f32), blocked, cover (u8), coverW ×4 | ~1.85 MB at 640 mm → 14.6 MB at 1,800 mm; consider `res = 4` for the big maps |
| Walkability | `passable` :454 = `!isBlocked && !isWater`; `World.walkable` (`world.ts:352`) adds `inBounds(2)` | sim | Nearest 2 mm sample; **slope and walk height are ignored by movement** | Add hex-layout walls and walkways into `passable` (a walkway overrides water) |
| Props | `placeProps` :175, `rebuildOverlay` :242; `render/props.ts` | sim placement, render meshes | Logs, rocks, twigs, leaves only raise the visual walk height (logs 56–80 mm); only mushroom stems block | Remove climbable props; walls become authored, blocking footprints; small decoration render-only |
| Water | `addPuddle` :344, `rebuildWater` :307; `render/water.ts` | sim + render | 2 random puddles before nests, no exclusion (`mapGen.ts:111`); the riverbank "river" is a dry dip at the centre; `setFloodLevel`/`addWater` never called; water mesh 4 mm grid, rebuilt whole on any change; version key collides at 1,000 | Authored bodies from the map; floods as deterministic state; water mesh by chunk |
| Colony placement | `mapGen.ts` `colonySpots` :266 | sim | Corners at 18 % (≤ 4) or a ring (5+); 30 random ±20 mm nudges test only the centre point and a wet point is accepted anyway | Replace with the map's 10 sites and its 2/3/4/10 site sets via `ColonySpec.at` |
| Entrances | `colony.ts` `nestToSurface` :63 | sim | Hole = nest centre + offset × 0.6, clamped to the map, **no passability check** (40–90 mm from the centre; can be in water) | Entrances from the site definition (1–3 hexes), validated |
| Caves, food, aphids, plants | `mapGen.ts` :129–211, `respawnSystem` :350; `dryPoint` :239 | sim | Random tries; `dryPoint` falls back to the unchecked centre | Zones from the map; respawn inside zones |
| Creatures | `creatureAI.ts` `ecologySystem` :1309, `wildSpot` :1333 | sim | 30 random passable tries, 110 mm from entrances | Spawn and lair zones from the map |
| Flow fields | `flow.ts` `SurfaceFlow` :412 | sim | 8 mm cells, one passable sample per cell, 8-connected with no corner-cut check, no eviction; fields seeded even in water | Walls and walkways at least 2 cells wide on the hex grid; corner-cut check; evict fields; ~51 k cells and ~204 KB per field at 1,800 mm; floods re-run every field |
| Markers | `markers.ts` `placeMarker` :51 (player and AI) | sim | Snaps to an entrance within 12 mm; otherwise any in-bounds point | Snap a wet point to the nearest shore hex here (fixed ring scan, no rng) |
| Hex grid | `world/nestGrid.ts` | sim | Flat-top, odd-q offset (odd columns down), q = r·cols + c, R circumradius, H = √3R, C = 1.5R, neighbours NE, SE, S, SW, NW, N; geometry lives in the nest class with its soil raster | Extract a shared `HexLayout` (index, centre, `hexAt`, neighbours, distance) and add ring/line helpers; GLSL copy in `render/nest/nestTerrain.ts:448` for the overlay |
| Pheromones | `pheromones.ts` (4 mm) | sim | One trail field per colony, saved in snapshots | ~0.8 MB per array at 1,800 mm; 10 colonies ≈ 9 MB per snapshot before gzip (saves, resync, worker start) |
| Missions | `missions.ts` (`style: 'meadow' \| 'forest'` :60) | sim | Spawns placed relative to the player's entrance (`spotFrom` :106); sized 640 by `main.ts` | Point at map ids and sites; text mentions the meadow and the old oak |
| Menus and launch | `ui/menu.ts` :27–175, `main.ts` `launch` :83 (size 640/800/980 :117), `?style=` :224 | UI | Style chips; up to 6 AI (`MAX_AI`) → 7 colonies | Map cards; `MAX_AI = 9`; `?map=` |
| Lobby | `net/messages.ts` `LobbySettings` :34, `net/match.ts` `matchSetup` :18, `net/lobby.ts` | net | Shares a whole `GameSetup` at start; 4 slots, 4 colours | Map id + seed + site set; AI fills up to 10 |
| Area tabs | `areas.ts` `MAX_AREAS = 8` :23, `areaTabs.ts:25` | UI | 8 tabs, 8 colours | 10 nests + caves need more tabs or grouping |
| Minimap | `ui/minimaps.ts` `bakeSurface` :251 | UI | Baked once from cover, relief and `!passable` (all drawn as water); never re-baked | Draw water, walls, sites and flood warnings; re-bake on water changes |
| Saves and replays | `snapshot.ts`, `saves.ts` (no map field in `SaveHeader`), `replay.ts` (full `GameSetup`) | game | Terrain rebuilt from params; replays rebuild with `createWorld(setup)` | Map id in params and save header; old saves keep the procedural styles |
| Terrain mesh, grass, look | `render/terrainMesh.ts`, `grass.ts`, `environment.ts`, `view.ts` | render | One mesh (373 k vertices at 1,800 mm), rebuilt whole; one grass InstancedMesh, never culled; one sky and fog for every style; fog ≈ 73 % at full zoom-out on 1,800 mm; shadows clamped to ±600 mm | Chunk and cull; per-map lighting, fog and weather presets |
| Audio | `audio/ambience.ts` :57–95, `gameAudio.ts` :349 | render | Beds and one-shots per style | Map → biome mapping |

Style switches to replace (`MapStyle`, `terrain.ts:5`): `terrain.ts` (relief, cover, props), `mapGen.ts:111`, `missions.ts`, `terrainMesh.ts:150/169`, `grass.ts:63/76`, `ambience.ts`, `gameAudio.ts`, `menu.ts`, `multiplayer.ts`, `net/match.ts`, `net/messages.ts`, `main.ts`, and dev scenes. **Tests and tools** build about 60 worlds with `style: 'meadow'` at 400–900 mm (and the formicarium for the arena); browser scripts rely on the default meadow layout for camera spots. The procedural styles stay available for them (and for old saves), so the authored maps are an addition to the terrain code, not a rewrite of it.

### 3.13 The trees: a canopy layer over the ground (`sim/trees.ts`; claude/trees/01-spec-trees-layer.md, user 2026-11-07; CHANGE_PLAN §33)

**One canopy map per match**, the space `TREES` (63): a `NestGrid` hex map (hex radius `TREES.hexR` 10 mm) in the ground's mm frame — a point in the trees is over the same point on the ground — all rock (nothing digs it) except the hexes of branches, twigs and leaves, which are dug "air": walkable. So every system the grid gives the nests works on it unchanged: `walkable`, the flow fields, separation, the per-space ant hash, markers, combat slots and anchoring, saves (`s.nests[63]`). `TreesDef` (`s.trees`) keeps what the grid cannot: the trunks, the sites, a per-hex kind (sky / wood / leaf / trunk top / flower) and the crown components. It is built only when the match has a colony whose species has `habitat: 'trees'` (none yet) or a `treeSite`, `GameSetup.trees` (sandbox "Trees on" = `sandboxSet trees`, dev `?trees=1`); otherwise nothing of it exists.

- **Trees** come from `MapDef.trees` (trunk, radius, crown style, reach, seed; the five maps have 3–4 each, the formicarium and the arena none) or, on a procedural map, from the seed (`TREES.procTrees`). **Every tree is joined to the others** (user 2026-11-07): a spanning tree over the trunks, each link a wobbling bough from crown to crown on tier 0 (`linkPieces`), so the canopy is one walkable network; crowns are still tracked as components (`comps`, `TrunkDef.comp`) and an ant whose goal lies in another crown goes down and up the right trunk.
- **Tiers (trees v2, claude/trees/02-spec-trees-look-and-tiers.md, CHANGE_PLAN §trees-2026-11-21).** A crown is grown as a skeleton of round wood (`sim/treeCrowns.ts crownSkeleton`, per style in `TREES.crowns`): the trunk rising to a crotch on the trunk top's tier (`floor(tiers / 2)`); limbs leaving it round the compass — rising ones (short) to the tier above, level ones, spreading ones (long) dropping a tier per slope toward the outside — so the high tier lies toward the middle and the low ones round it, as real crowns do; branches (the limb's tier, or a tier lower outward) and twigs ending in big walkable leaves (oak, beech, the rainforest's). Each limb, branch and twig has its own thickness (`TREES.limbVary`, `branchShare`, `twigVary`: some thicker, some thinner; user 2026-11-24 "preferably thicker" — limbs about a quarter thicker than at first), so walkways differ in width. The boughs between crowns (`linkPieces`) meet a crown on tier 0 or 1 (sloping down from tier 1 at `TREES.slope`) at a tip or any reached node of its wood there, along the spanning tree of the trunks where a clear bough exists, else the nearest pair with one. Trunks are thicker than the maps' radii (`TREES.trunkThick`, at most `trunkThickMax` more; user 2026-11-27), on the ground and in the crowns (`trunkR`). In the render the trunk swells into the crotch — a bulb widening from below the limbs' undersides, its top the walked dome, lobed out under each limb so its surface runs into the limb's underside (`woodMesh.ts crotchShape`, `crotchLobes`) — and each limb leaves it with a collar, so trunk and limbs read as one piece of wood. 2–4 tiers `TREES.tierStep` (40 mm) apart; **sloping branches are the ramps** — straight runs no steeper than `TREES.slope` (≤ the ground ramps' `LAYERS.rampMaxSlope`), walked at `LAYERS.upSpeed` uphill. The floor is painted per fine cell (`paintCanopy`): within a piece's walkable band (`walkShare` × its radius either side of its axis) at its top's height, the highest piece winning where they overlap; then **every drop blocks like a ground cliff** — a floor cell with one within two cells higher by more than `stepMax` mm a cell turns to rock (a lower branch stops short under a higher one; its 3D wood still passes beneath) — and floor no trunk top reaches is pruned. The heights per cell (`World.treesData`, derived by every copy from the definitions, never saved) give the slopes' speed, the reach (a foe more than `TREES.reachZ` above or below is out of reach — ants and creatures alike) and the fall's height. A hex counts as dug (markers, sites, food, the trunk top's entrance) when its centre cell is floor; walking and the flow fields are per cell, as in a nest.
- **The leader (rounds 4–5, user 2026-12-20/21: "make the stump continue to go up … the trunk should keep rising and look thick like normal trees do … dont make it affect visual gameplay").** The trunk rises on past its crotch, thick (`CrownSkel.leadR`, `TREES.leaderShare`), to the crown's top tier (`leadZ`), and there divides into two or three near-equal stems (decurrent crowns; da Vinci's rule) with leafy side branches that rise on and **fade out** above the highest walking level (`render/trees/leader.ts`); never walked. The crotch is a flat **ring** round it (`holeR`–`topR`, at least `TREES.ringMin` wide): no floor inside the leader, each climb comes out on the ring on its own side (`trees.ts crotchHex`), the drops' cut and the reach flood from the ring. Drawn: the dome as a ring, a cove up into the column, the column carried on as its first stem from one profile; it also fades softly where it stands in front of the camera's target, near the camera and high in the view (`woodMesh.ts LEADER_FADE_GLSL`: blended wood, leaves that shrink away and keep off the walkways).
- **Climbing.** The trunks block the ground (`Terrain.setTrunks`); each has `TREES.climbPoints` climb points at its foot on open ground on the surface fields' lattice — they are the space's **entrances** (`Entrance.q` = the trunk-top hex), so `goToArea(TREES, …, goal)`, `goOut`, `enterArea`, `tryExit` and the entrance credit (`TREES.climbPerS`) do the walking in, out and queuing; `goToArea` takes the climb points of the crown over the goal. A climb takes `TREES.climbSec` × its height — the canopy's and on up to the crotch's tier (`climbHeight`, `TrunkDef.z`): `Ant.trunkT` holds the ant on the bark (no brain, no moving, `trunkHold`), `trunkUp` which way, `trunkX/Y` the climb point; the render draws it **walking the bark** (`game/trunkMount.ts`, through the ant renderer's mount hook): feet on the trunk's surface at the climbed height, body parallel to the trunk — up head first, down head first — legs cycling at the climb's speed; in the ground view it tips up from the ground at its climb point, in the trees view it walks up the drawn trunk from the haze below and over the crotch's rim.
- **Falling.** Only a fling: `flingAnt` in the trees moves the ant to the surface at once with `fz += height` + the floor's height where it stood (seen dropping from the canopy in the ground view), `fell` set; it lands dazed `TREES.fallDaze` s and takes `TREES.fallDamage`. The grid's rock keeps ants on the branches.
- **Markers** in the trees snap to the nearest branch (`nearestBranch`); a marker dropped on a climb point goes up to the trunk top (`entranceAt`); the marker brain goes down when its marker is in another crown.
- **Content.** `TREES.food` insects and berries on the branches, berries on the flower hexes; sites: `sitesMin`–`sitesMax` per map, the three kinds in turn, spread over the trees (`TreeSiteDef`, `nest` the colony on it).
- **Tree nests (framework).** `ColonySpec.treeSite` puts a colony's nest on a site: its holes move to the site's branch (`Entrance.space = TREES`, `Colony.treeSite`); `goHome`/`goToArea`/`exitAreaTo` read `holeSpace(e)`, walking up a trunk first and along the branches to the hole. The nest grid stays a normal nest with its tab. `?trees=1` adds the placeholder "Canopy test colony (dev placeholder)" (plain Lasius) this way; never in normal games.
- **Render** (`render/trees/`, `render/view.ts addTrees/riseTo`, `game/session.ts addTreesView/toggleTrees`): the trees are a `NestStage` shown through the nest machinery (`viewedArea = TREES`, `view.inTrees`), drawn by the same `NestView` as a nest (`CanopyTerrain` implements `AreaTerrain`: its `floorAt` is the simulation's floor, rounded at the walkable band's edge by the same curve as the drawn wood's top, lowered on a big leaf by its bend), so ants, food, creatures, markers, fights and bars come for free. Trees v2: the skeleton drawn as **round 3D wood** (`woodMesh.ts`: tubes tapering, meandering, swollen where they fork, their top a superellipse that keeps the walked band within a millimetre of flat; the trunk rising from the ground far below to its crotch; chunks of two LODs, culled), each species' **bark** baked once on the GPU (`barkBake.ts`: oak's fissured ridges, beech's smooth grey with lenticels and twig scars, willow's interlacing furrows, the rainforest's pale flaking bark, acacia's dark fissure network) with moss, lichen, knots, bore holes and worn trails in the shader; **leaves** (`foliage.ts`): each species' baked blades (shape, veins, waxy top, paler underside, light through them from behind, holes, browned edges) in clusters on render-only fine twigs — kept off the floor seen from above — oak tufts, beech sprays, willow's hanging strands, rainforest rosettes, acacia fronds with paired thorns, lianas on the rainforest trees; the big walkable leaves bend under the units on them (`CanopyTerrain.frame`). Light: the trees' sun with alpha-tested leaf shadows (dappled), greener under the leaves (a cover map), a haze deepening below the tier in view. Cost (`docs/performance.md` "Trees v2"): the wood and the small leaves cast through coarse twins drawn into the shadow maps only (`render/shadowOnly.ts`), the wood ringed only at its nodes and flares, the leaves drawn after a depth pre-pass (only each pixel's front blade shaded on a GPU) and trimmed to each species' outline; the ground far below as the darkened backdrop (`refreshBackdrop`, every 30 s). Camera: the ground's tilted RTS rig, its target on the floor, zoom 24–760 mm. Trunks on the ground: `trunkGeometry` as tall as the climb; climb points: pale rings; sites: faint rings at the floor's height. A dev lab: `?scene=treelab&mode=bark|leaves|crown&species=…`.
- **UI.** The "TREES" bar (`ui/minimaps.ts`, `.mm-trees`): tall and narrow, right of the ground map, only with the layer on; click = `session.toggleTrees()` → `view.riseTo` (the leaving camera pulls in, a quick fade, the arriving one starts closer over the same spot and pulls back); in the trees the bar reads GROUND and the ground map draws the canopy (branches and leaves, units, sites, markers, the view frame). The sandbox's "Trees on" builds the layer at runtime (the replica builds the same grid, `attachTreesGrid`). Tree nests appear as area tabs like any nest.
- **Saves** version 6 (trees v2; version 5 saves with the layer rebuild their canopy, `upgradeWorldTrees`, moving what stood off the new floor onto a branch); older saves load without the layer. Net `ud-mp-17`. **Lairs:** gone from skirmish, sandbox and LAN setups and the five maps' zones (user, §7); wild creatures with no creature zones arrive from the map's edges; story levels keep theirs.
- Not built (by the spec): flight; creatures following prey up a trunk beyond those spawned or placed in the trees; the tree nest interiors' own looks.

## 4. Rendering

* Two scenes, both seen from above with the same top-down camera rig: **surface**
  (sun, hemisphere light, fog, dappled canopy light, grass, litter props) and
  **nest** (a warm-white low-angle key light, 0xffdcb4 — orange until the 2026-11-02
  realism pass —, pooled light over dug floor, deep shadow in undug soil). Each has its own colour grade. The transition is a
  camera dive into the entrance hole and down the ramp.
* **Nest terrain** (`render/nest/`): a chunked heightfield built from a signed
  distance field of the dug raster (blurred for organic contours): undug soil is
  a raised, dark, crumbly plateau; tunnel walls slope and round down to a
  sunken packed-earth floor. Since the realism pass (2026-11-02,
  `docs/realism/underground.md`) the soil is drawn at the ants' scale: sand grains
  (0.2–0.5 mm; quartz, feldspar, dark and iron-stained grains) in a neutral brown
  silt-clay matrix, ~1 mm crumbs softened where ants walk, the diggers' pellets and soil
  crumbs and stones with contact shadows along the wall feet, damp darker patches; walls
  are crumbly compacted soil with mandible scrapes and the odd root. Baked cavity occlusion + SSAO darken wall feet; a blurred
  "openness" light map makes warm light pool in open areas and fall off down
  tunnels. Dust motes drift in the air.
  - **Buried stones** (undiggable hexes; user note 2026-10-25: hard to tell from
    diggable soil) are pale, cool-grey rock slabs cracked into plates, with a
    light rim and a dark seam where they meet the soil, colour-balanced against
    the warm key light so they read as neutral grey, and kept at least 62 % lit
    in the dark far from the dug area, where diggable soil fades to near black.
* **Tile floors**: drawn in the floor shader from a per-hex data texture (type,
  caste colour, level, group outline colour). Since the realism pass they are the soil
  first: queen = the floor plastered with smoothed pale silt (grains showing; was a
  silk mat); brood = the soil stained with the caste's own colour and pressed with its own texture (see
  **Caste looks** in §6);
  food storage = the floor stained olive, honeydew beads; fungus garden = spongy white
  comb; the stored food and the brood lie on them (`tileDecor`). Group outlines are drawn on hex edges bordering
  another group, coloured by the assigned marker. Placement ghost hex, grid
  overlay and active-tile particles (spores over fungus, shimmer over brood).
* Post-processing (quality dependent): GTAO ambient occlusion, gentle bloom,
  tilt-shift depth-of-field, color grading + vignette, FXAA.
* **Ants**: one merged geometry per species × caste × LOD, every vertex tagged
  with its body part and joint chain. A vertex shader animates legs (tripod
  gait, phase advanced by distance travelled ÷ stride length so feet never
  slide), antennae, mandibles, head yaw, gaster raise/curl, and special poses
  (grooming, trophallaxis, death curl, stinging, acid spray, carrying).
  Per-instance attributes carry the animation state; one draw call per
  species/caste/LOD. Far LOD uses top-down impostor quads rendered from the
  real model at load time.
* **Creatures**: articulated rigs (Object3D hierarchies) built from anatomical
  part builders, with leg IK and foot planting driven by gait controllers
  (spider tetrapod, insect tripod, centipede metachronal wave, isopod waves,
  caterpillar peristalsis, larva crawl).
  - **Chain bodies** (caterpillar, centipedes; `render/creatures/chainTrail.ts`):
    the segments lie along a follow-the-leader chain behind the head: each joint
    is pulled to exactly one step behind the one before it, its bend limited
    (0.3 rad a joint) starting from the head's own heading, and the chain relaxes
    back toward straight (4/s). It used to be a trail of past head positions with
    headings from the two nearest points, so turning on the spot, a shove or a
    reverse pointed the head sideways or backwards (the user's "dislocated
    neck") and could fold the body onto itself. `tools/chain-check.ts` (real
    fights): neck worst 133–178° and folds of 180° before, 34° and none after;
    the drawn body's middle now sits 0–5 % of its length from its hitbox centre
    (31–45 % before).
* **Markers** are drawn in 3D in both scenes: a tall Roman numeral above a
  downward arrow with a soft coloured glow, gently giving off coloured smoke
  (the pheromone); a label beneath shows the live count of assigned ants. No
  ground circle.
* Effects: GPU-friendly pooled particles (dust, falling soil, acid spray,
  venom drips, hemolymph splats), spoil heap meshes, pheromone overlay texture,
  camera shake.

## 5. UI, audio, saving

Original art throughout (self-drawn SVG icons, dark translucent panels, thin
bronze/gold borders, small-caps serif headers). Layout follows the reference:

* **Top bar**
  - **Top-left:** a large **Missions** button (objectives and briefing). Below it, a row of small toggles: food overlay, pheromone-trail overlay, creature info, grid, **tile info overlay** (levels, upgrade points, incubation), and help "?".
  - **Top-right:** readouts for **food current/max**, **workers active/max** and **soldiers active/max**, then **Menu**.
  - Below the top bar sit a status line ("The colony is starving…") and toasts.
  - There is no upgrade tree or progression currency (removed at the user's request, 2026-10-24).
* **Underground-area tabs** (a row of numbered tabs along the top of the bottom-left minimaps; user note 2026-10-24: no 3D preview)
  - One numbered tab per area in the level (up to 6), each in its area's colour with a kind icon (home hex, enemy mandibles, allied hexes, cave arch); tab 1 is home.
  - Clicking a tab (or F1–F6) shows that area in the main view; from the surface the camera dives in through the area's entrance, between areas it is a quick fade cut, and the camera returns to where it was in that area.
  - **Access rule:** a tab is clickable only while your ants (or allies) are in that area. Otherwise it is greyed, with the tooltip "No ants in this area". Home is always available, and a sandbox setting reveals every area. When your last ant leaves the area you are watching, the view returns home.
  - Tabs **pulse** when they become available and show **alert badges** for attacks or a hurt queen, even while you view another map.
* **Minimaps** (bottom-left): the selected underground area and the surface, side by side.
  - Click either to move the camera there, switching maps if needed. The current view is drawn as a frame.
  - Icons:
    - an entrance arrow (in a nest, on its flower);
    - on the surface, a queen crown at each anthill's centre with a dot on each of its three holes, coloured by area (caves: an arrow);
    - dots for food, enemies, your ants and markers.
* **Marker panel** (bottom-centre): six columns, home (hex icon) and markers I–V (numeral headers in marker colours).
  - Each column shows current/max ants and a list of **control-group cards**: caste icon, living/max (e.g. "19/19"), role badge and tile-level pips.
  - Cards are **dragged** between columns: a drag ghost appears, valid drop columns highlight, and the card animates into place. The group's ants respond at once.
  - Click a header to select that marker for placement (in the nest, on the surface, or on an entrance); double-click to jump the camera to it.
  - A collapse arrow hides the panel, and a cancel button clears the selected marker.
  - Under each column's count, three order toggles (no attacking, no gathering, no climbing; 3.9), Home's for the nest-job groups.
  - Right-hand buttons: recall all, aggression toggle, species ability.
* **Build panel** (bottom-right) has two tabs:
  - **Tiles** (hammer): Dig, one brood tile per caste, food storage, **highway**, species tiles, then the **Upgrade** and **Delete** tools. Tooltips give the build cost, hatch cost, capacity per level and grow time.
  - **Castes** (ant): stats and real facts.
  - Action buttons: food view (rings the food *your* colony can gather; on the minimaps food you can't gather is a dim grey dot: user note 2026-10-25), game speed.
  - A placed tile appears as a ghost until a worker builds it. Upgrade and Delete are tools you click tiles with.
* **Other UI**
  - **Info card** on click: common and scientific name, caste, level pip, hp, task and a real fact. Tooltips on every button and card.
  - Main/pause menus; settings for quality, UI scale, volume, key bindings, edge scrolling and the sandbox "reveal areas" option. (The observe camera — following one ant close up from its card or with O — was removed at the user's request, 2026-11-21: not needed.)
  - The **queen-danger vignette** flashes the screen edges red while she is below 25%.
  - The layout scales with a UI-scale setting and the viewport size.
* **Camera** (all maps)
  - **Pan:** WASD / arrow keys, **edge scrolling**, middle drag (left drag on empty ground too). A drag moves the view so the ground under the pointer stays under it (the step per pixel comes from the camera distance, field of view and window height), on any screen size.
  - **Zoom:** wheel with fast smoothing, clamped per map so the view never passes the edge. It tilts lower up close.
  - **Rotate:** right drag or Q/E, freely and damped. **C** resets the camera.
  - Bounds keep the view on the map.
  - **Space** jumps to the selected marker, switching maps if it is in another area.
  - **Photo mode (F9)** pauses and hides the UI; **Shift+F9** frees the camera to fly (WASD, mouse look, Q/E down/up).
* **Hotkeys**

  | Key | Action |
  |---|---|
  | 1–5 | Select marker I–V to place |
  | Tab | Surface ⇄ last area |
  | F1–F6 | Areas 1–6 |
  | N | Next available area |
  | Space | Jump to the selected marker |
  | P | Pause |
  | − / = | Speed |
  | T | Trail overlay |
  | G | Dig tool |
  | U / Delete | Upgrade / Delete tools |
  | R | Recall |
  | O | Follow ant |
  | C | Reset camera |
  | F9 | Photo mode |
  | Esc | Cancel / menu |
* **Audio** (revised by the user's audio brief, 2026-10-24; details in `docs/audio/README.md`).
  - Nature first, heard as if by a tiny microphone among the ants; nothing electronic in the game world.
  - Every effect is a file made for this game (audio v3, `claude/audio/03-spec-sfx-rework-insect.md`): each of the sounds in `src/audio/catalog.ts` (all but the music and the narration cue) has 3–6 takes rendered offline by `tools/audio/sfx` from the physics of the real sound (chitin clicks and fractures, stridulation tooth trains, friction, tiny bubbles; research in `docs/audio/sound-research.md`), packed one file per sound (Ogg + AAC). A recording in `audio-src/recordings` replaces a sound's takes. After the user's review (2026-11-07) the game has 93 sounds: ants and termites die silently, carrying, food cutting, laying, drips and soil grains are silent, bites are deep with no ringing, fights are squeals and zipper-like click trains, and creatures die with a sound of their family (`cr.death_spider`, `_beetle`, `_centipede`, `_mantis`, `_soft`). The stag beetle flares its wing cases (the elytra split and lift, the hind wings buzz) when it rears or displays, with `cr.beetle_elytra`.
  - Mixer:
    - six buses (ambience, creatures, combat, interface, music, narration) plus master, each with a slider;
    - voice budgets by loudness (8 work, 16 combat, 10 creature voices), with the overflow going into the battle bed and grapplers into the scuffle bed;
    - ducking for alerts, boss phases and narration;
    - underground and night filters;
    - only the space on screen is heard; important events elsewhere arrive muffled.
  - Ambience by biome, time of day, zoom and (future) weather.
  - Ants and termites make no walking sounds and termites no idle sounds (their drum is an alarm). Ants: digging, carrying (on pick-up, set-down and now and then while carrying), stridulation, insect-like combat sized by caste (double clicks, crushing bites, scissor rasps, the held ant's squeak, stings, acid), brood and the queen; sim-event sounds wait for the frame that shows the hit, so they land on the strike frame. Over a crowd close up, the leaf-litter and soil layer of the ambience rises a little.
  - Creatures and bosses by gait and size: bosses are scaled-up real sounds, never roars.
  - Natural interface cues: marker chirps at five pitches, earthy tool taps.
  - Acoustic adaptive music: stems, or the procedural score.
* **Save/load** (Phase 14). A save is the canonical snapshot plus a small header, gzipped, kept in IndexedDB in three slots, a quick save (F7/F8) and an autosave every 5 minutes of game time. Saves can be downloaded and opened as `.udsave` files. The title screen has Continue and Load. A loaded game runs on exactly as the saved one; its replay starts from the snapshot. Settings (quality, interface size, edge scrolling, seven volumes, key bindings) and the profile (mission medals) are kept in localStorage.

### Phones and tablets (`core/device.ts`, `core/input.ts`, `ui/gameUI.ts`; user request 2026-10-25)
* **Detection:** a coarse primary pointer, or an iPad reporting itself as a Mac with touch points; `?touch=1` / `?touch=0` force it. Touch mode changes only input and layout — the simulation is the same, so phones play multiplayer with desktops.
* **Gestures** on the game view (pointer events, one map of touches): one finger drags the ground (with Dig and the build tools it paints, starting after 110 ms so a second finger can still make it a camera gesture), a tap is a click, a long press (0.52 s) a right-click; two fingers pan with their midpoint, pinch to zoom (the wheel's units) and twist to rotate, the ground following the fingers; three fingers dragged up or down tilt. Hover (tile ghost, placement hints) follows the finger. Tooltips show on a long press over a button, and that press does not count as a tap.
* **Compact layout** when the full layout's scale would leave buttons under 0.7 (phones in landscape, tablets in portrait): laid out for about 1060 × 540; the top toggles join the Missions button in one row with bigger buttons; the area tabs sit under the top bar with a map button that shows the two maps; the marker panel sits bottom-left, narrower, folded to its markers (the arrow unfolds the cards); the build panel is a drawer behind **Build** beside the food view and speed buttons. An iPad in landscape keeps the full layout (scale 0.74), with its small touch controls (top toggles, area tabs, the marker panel's square buttons) raised to 35 units (26 px). Every control is at least 24 px on the smallest screen tested (iPhone SE in landscape, scale 0.629): finger-sized controls are 40 units. A marker column is too narrow for its three order switches at that size (on every touch layout), so each column shows one **Orders** button with the three orders as small icons (struck in red when on); it opens the switches at full size over the cards, and a press anywhere else closes them.
* **No Esc or right-click:** a ✕ button at the top centre cancels the tool or stops following an ant. Hint text says "tap".
* **The page:** no pinch or double-tap zoom, no rubber-band scrolling, no long-press callouts; the interface keeps clear of the notch and home bar (safe areas); a phone in portrait shows "Turn your phone sideways to play". Sound unlocks on the first tap (pointerup / touchend: iOS does not count a pointerdown) and resumes after calls. Auto graphics quality starts at Medium on touch devices and never climbs above it on its own.
* **Tested** in Chromium's iPhone and iPad emulation (`tests/browser/mobile.py`); not on physical devices.

## 6. Modes (revised with the user, Phase 5)

The glass-formicarium lab campaign was **cut** at the user's request (formicarium remains a map style
for sandbox and skirmish). Final mode set:

* **Outdoor missions** — 2 documentary missions with narrator captions sharing real facts; each ends in a
  boss fight (real species at dramatic scale).
* **Skirmish** — player vs 1–3 AI colonies on a generated map; win by killing all rival queens.
* **Sandbox** — god-mode spawning (including all bosses), terrain sculpting, water, sliders, toggles,
  save/load setups.
* **Custom colony: *Formica plagiaria*** ("Mimic ant", fictional; Latin *plagiarius* = kidnapper,
  copier). Its own queen and workers are always present; the player picks **any number** of castes from
  every other species (all unlocked from the start). Each borrowed caste hatches looking and behaving like
  its source species and is raised on its own brood tile type. In-world this is real biology: slave-making
  *Formica* (e.g. *F. sanguinea*) raid other nests for brood and raise it as their workforce (dulosis).
  The custom colony is selectable in skirmish, sandbox and the outdoor missions.

There is no persistent upgrade tree or progression currency (cut at the user's request on 2026-10-24).
Every caste and species is available from the start; within a game, tiles can be upgraded with food.

**As built (Phase 13, first pass).** Single-player opens on three tabs:
- **Missions** (`sim/missions.ts`). A mission is a list of stages, each with goals, timed narrator captions and spawns. It runs as a simulation system (once a second), so it is deterministic and replays include it; its state is `w.s.mode.mission`, which the Missions panel and the goal list under the top-left buttons read. Mission bosses come at half their sandbox health and head for your entrance. Lose with the queen.
  - *A Meadow Kingdom* (meadow, written for black garden ants): raise 15 ants → gather 250 food and build 2 stores → kill a wolf spider → muster 50 ants and 8 fighters → finale, a stag beetle.
  - *The Forest Floor* (forest, written for red wood ants, with a rival black garden ant colony): 25 ants and 5 fighters → 2 thatch stores and 40 ants → destroy the rival colony → recover to 45 ants → finale, a wolf spider mother carrying her young.
  - Any species can play either; goals that need a fighting caste only appear when the colony has one.
- **Skirmish.** 1–6 AI colonies in teams. Victory when every rival queen has fallen; defeat with your queen. The end screen lists every colony's record.
- **Sandbox.** The same setup with no AI by default, and a Sandbox panel: place any creature or boss where you click, fill the stores, infinite food, wild creatures on or off. These are commands (`sandboxSpawn`, `sandboxFood`, `sandboxSet`) refused outside sandbox games.
- Narrator captions show above the marker panel, long enough to read.

**Single-player and multiplayer (user note, 2026-10-24).** The title screen has
both modes.
- **Single-player** holds the missions, skirmish and sandbox, with pause and speed controls.
- **Multiplayer** is 2–4 players plus AI colonies on one generated map, through a lobby and invite links; last queen standing wins.
- A multiplayer match runs at 1× and **cannot be paused** (user note).

**Story mode (2026-11-02; `docs/story/DESIGN-STORY.md`).** The **Story** tab (and the title screen's Story card) opens
the island map of *The Termants* campaign: chapter 1 is four levels for the Termants on their own layered
maps (*The Garden Below* against black garden ants, *The Long Nights* — survive three nights of the island's night
hunters and a red-knee tarantula that digs into the nest —, *Fire on the Banks* against tropical fire ants, and the boss
*The Spider Mother*, a wolf spider titan in three phases whose win gives the trait Spiderling Venom). A story level is a
data file (`src/story/levels/`) played by the mission runner above (`missionDef(id)` resolves missions and levels; the
Missions menu still lists only the two missions). It adds data-driven objectives, captions and actions on times and
flags, a director that makes the level's creatures and enemy ants act out scenes (`sim/story/director.ts`, cues such as
walk, hold, patrol, guard, leave, charge, rest, a loop, digInto, release), letterboxed camera shots, difficulty (`STORY`
in balance.ts), a level's own day and night (`sim/story/dayNight.ts`: the light `w.s.night`, moonlight and wolf spiders'
eyeshine on the client, dusk/night/dawn flags, a clock on the goals panel), wild-creature lairs as underground areas,
three medals per level and a campaign save (castes kept, slots, traits, journal; progress by level id) that never
touches skirmish or multiplayer. **Traits** (`STORY.traits`, `sim/story/traits.ts`) are story-only colony bonuses from
bosses, carried on the player's colony (`Colony.traits`) into every story level.

**Layered ground (2026-11-02; `world/layers.ts`, claude/maps/05-spec).** A map may raise terraces and sink hollows one
`LAYERS.step` (34 mm) per level; their banks are cliffs that block like walls, and ramps are the only way between levels
(≤ 25°, ≥ 40 mm wide, checked by the validator with layer reachability, dry and flooded). The two story maps use it; the
five skirmish maps are unchanged so far (their rework is the layered-maps spec's own job).
Finding the way (user 2026-11-02 12:08): flow fields already route over the ramps; anything that steers straight —
a chase (`steerTo`, `steerAvoid`), the last stretch to a point or home, a creature's `walkTo` — goes round by the ramps
when the straight line crosses a cliff (`Terrain.crossesCliff`), down a shared surface field to the target's
`LAYERS.routeCell` (24 mm) cell. An ant inside its marker's circle but over a bank from it walks round to it; a foe over
a bank scores `LAYERS.crossBankScore` (9×) farther in target choice. Flat maps are untouched (`crossesCliff` is false).
`tools/slope-probe.ts` measures it on testTerrace.

### Caste/tile model
Every caste is a `CasteDef`: stats, morph, abilities and a **tier** (worker / soldier / heavy). Costs are **per caste** in `BALANCE.castes` (user note 2026-10-24): every worker caste costs 10 to build, and hatch cost and grow time scale with strength (castes not listed fall back to their tier).

**Castes (user notes 2026-10-24).**
| Species | Castes (build / hatch) |
|---|---|
| Black garden ant | worker 10/2, soldier 20/4 (a bigger worker, broader head) |
| Red wood ant | worker 10/3 (a short acid spray as it closes in, then bites), soldier 30/6 (tank: high HP and armour, enemies prefer to attack it), mortar 30/6 (lobs acid 56 mm; splash at level 3), rapid sprayer 30/6 (quick jets at 32 mm; slows at level 3). Both shooters in one colony, unlike EotU's either/or. Shooters hold their range and back off while reloading. |
| Tropical fire ant (*S. geminata*) | worker 10/1.5, soldier 20/3.5 (the worker model scaled to 4 mm), major 60/10 (huge square head, seed-milling jaws) |
| Leafcutter | minim 10/1 (2 mm), media 10/2.5 (8 mm, the middle of the range; user note), soldier 24/5 (10.5 mm: a scaled-up minim with a bigger head, redder), major 70/10 (14 mm) |
| Army ant | worker 10/2, porter 16/3, media 28/5, soldier (the major) 90/12 (package `claude/army-ants/`, 2026-10-25) |
Equal-food battles (`tools/equal.ts`, `tools/battle.ts`) were used to tune these: soldiers beat their own species' workers for the same food, majors beat soldiers, and the wood ants' tanks + shooters beat most equal-food armies while shooters alone lose to swarms.

Every caste a colony can raise has its own **brood tile type**, and a colony's build panel lists exactly those tiles. Each species also has a **nanitic** caste (a small first-brood worker) raised only on queen tiles. The Mimic Ant colony gets a brood tile type for each borrowed caste. Caste mix is decided by which brood tiles the player places; there is no ratio slider.

**Caste looks** (user note 2026-11-02: "make every unit tile (both ants and termites and future ones) have different
colors and textures so they can be identifiable and different (also their UI color and look for pheromone markers and
building so they can be distinct from each other)"; then 11:04 "make the textures look more natural realistic and
insect like, they can use different colors just use more cleaner ones"; then 12:04 "change their colors to be more
earth tone? like around grey, black, brown, sandy, grass green, dead grass, sky blue, and all of the above (earth tone
red and purple and orange is fine too)"). Each caste's brood tile has an earth-tone colour from a palette of twelve
(black, grey, slate, brown, sand, dead grass, grass, moss, sky, earth red, burnt orange, heather purple; every pair at
least ΔE 24 apart, muted: mean Lab chroma 31) and one of ten natural, insect-made textures worked into it: brood
pockets, cuticle striations, packed soil pellets, wrinkled (rugose) ridges, overlapping (imbricate) scales, silk
fibres, wax comb, a wing-vein network, layered termite carton, rows of cocoons. They are drawn as relief (ridges catch
the light, hollows shade, the raised parts have a waxy sheen; silk the most), with only a trace of the soil's grain
under the colour. The castes of one species never share a colour or a texture, and no two castes
anywhere share both, so a Mimic Ant or Termant nest full of stolen castes still tells them apart. The table is
`render/casteLook.ts`; a caste with no entry (a new species or caste) gets the first free pair from a spot set by its
name, unlike its own species in colour and texture. Nanitics look like their species' worker; queens and kings have no
brood tiles. The same look is used everywhere the caste appears: the tile (floor shader `castePat`, the texture number
in the tint texture's alpha), the build panel's tile buttons, Castes tab and Genome rows (a small hex of the tile with
a dark ant on top — a pale one on the darkest tiles — drawn by the same texture code), the marker panel's group cards (the same badge, and a top edge in the
caste colour), the nest minimap and the top bar's worker and soldier figures (in the caste colour, dark colours lifted). `tests/casteLooks.ts` checks it; renders in
`docs/realism/caste-tiles/`.

## 7. Performance plan

Measured numbers and history are in docs/performance.md.

- **Simulation in a Web Worker.** Rendering never waits for a tick. Each tick the worker sends a frame:
  - entity lists as structure-of-arrays columns (`sim/columns.ts`), transferred zero-copy, or written into shared ring buffers when the page is cross-origin isolated;
  - colonies, caves, aphids and plants as deltas: only the fields whose fingerprint changed since the last frame (`worker/slowDelta.ts`), merged over the replica's copy;
  - nest grids only when they changed.
- **Simulation hot paths.**
  - Flow fields are shared per destination and extended incrementally (§3.4).
  - The flow heap and the target scans allocate nothing.
  - The spatial hash tags each entry with its team, so a target scan skips friends cheaply.
  - Trail evaporation is spread over four ticks.
  - Result: 4 × 400 ants with 100 creatures across 6 maps tick in about 5 ms (target 15 ms).
- **Rendering.**
  - GPU-animated instancing, so draw calls do not grow with ant count.
  - LOD and impostors, with per-instance frustum culling.
  - An ant's change of LOD cross-fades over 0.25 s (both models drawn, each in the other's dithered pixels) with a 6 % hysteresis; camera cuts snap.
  - Empty instanced meshes are hidden (three would still bind their programs); instance uploads cover only the used range.
  - Graphics presets (low / medium / high) toggle shadows, post effects, grass density and LOD distances. **Auto** quality first lowers the render resolution in 10 % steps to its floor (75 %, a light sharpen keeps edges) after 1.5 s of slow frames, then steps the preset down after 3 s; fast again, resolution comes back first (6 s), then the preset (12 s). Slow and fast are judged against the frame cap when one is set. On phones and tablets an estimated GPU memory over 600 MB also steps the preset down.
  - Frame cap: match the screen, 60 or 30 (phones and tablets default to 60).
- **Switching between spaces** (performance pass, CHANGE_PLAN §25). Loading pre-warms every space: each model built once and shared by all renderers, each scene compiled and drawn once offscreen with shadows. New models met mid-match are warmed in the background (under 4 ms a frame); areas not on screen are kept current every sixth frame while the frame has room; nothing is drawn while the dive's fade is fully opaque.
- **Feel** (performance v2, CHANGE_PLAN §29).
  - *Smooth motion (worker mode):* a playout clock on the loop's own pace, a little behind it (the 98th percentile of how far the loop got past the newest tick before the next arrived); each frame with ticks re-anchors every unit's previous position to where it is drawn (`game/playout.ts`), so nothing jumps or freezes as frames land, however many ticks they hold; late frames run on up to half a tick, easing off.
  - *Instant feedback:* an order's ants turn toward it on the frame it is given (render-only intent poses, `game/intents.ts`); a refused hex order's ghost unwinds; markers, ghost hexes, the ack click and the camera were already same-frame.
  - *Command delay:* single-player the next tick; multiplayer `ceil((path + min(50, path/4 + 25 ms)) / 50 ms)`, at least one tick (a LAN plays at one).
  - *Math on the client:* ants well out of view get no view and no animation, and catch up in one step when they come back (`render/viewCull.ts`); seeds hashed from ids instead of `Math.random`; combat particles written once and played in the vertex shader in closed form from t − t0.
  - *Messages:* delta entity columns (unchanged columns left out) read by a loop generated for the schema.
- **Big colonies** (performance v3, CHANGE_PLAN §32).
  - *One shape for every ant:* every field declared in one class (`sim/factory.ts AntRecord`, made by `antShape`; saves normalised on load — an object literal of 128 fields or more would keep them all outside the object); fields are cleared with `= undefined`, never deleted — a `delete` or a field first set somewhere else gives ants different hidden classes and makes every loop over them slow (`tests/performance.ts` checks the shape covers the interface).
  - *Separation* walks the packed spatial hash itself, with exact early outs, on typed arrays filled before the pair loop; creature spacing computes per-creature values once a pass.
  - *Worker frames:* a column writer generated per schema (named loads), as the reader is.
  - *Static scenery in culled chunks:* the terrain, the grass, the map-wide pebble sets and merged decor are split into 5 × 5 chunks of the map with their own bounding spheres (`render/chunks.ts`); the transparent water draws, per camera, the contiguous rows it can see. New map-wide meshes should be built the same way.
  - *Spikes (performance v4, CHANGE_PLAN §34):* nest flow fields build on a bucket queue (the heap's distances bit for bit) and the cache keeps every field used on the tick; an anthill rebuilt in play is built a few milliseconds a frame and swapped in whole, its programs compiled ahead; flood steps rebuild only what depends on the water (the water mesh, the ground's wet band and gravel; shape masks kept), the ground and the water on separate frames.
  - *Draw only what's on screen (v4, user 2026-11-08):* a plane not shown does no render work — no nest mesh, tile, effect upload, anthill or minimap work; the area a dive or a cut leads into is brought up to date while the fade hides the frame (`view.swapReady` holds the swap until it has caught up); the trees' backdrop only in the trees view (a quadrant a frame, every 30 s); minimaps 4× a second when on screen. The simulation still runs everything (results never change). The stepped screenshot harness (`?shot=1`) does the spread-out work at once (`session.setStepped`).
  - *Performance v5 (CHANGE_PLAN §35, user 2026-11-09):* textures that change while playing are rings of three over one data array, uploaded before the frame's first render pass (on Apple's Metal, through ANGLE, a texture written while the GPU reads it waits for the GPU or ends the render pass — `render/dynamicTextures.ts`); a nest's fixed key light casts only from the chunks that can shadow the screen (`view.shadowCasterBox`, exact); the shown nest's chunks 5 ms a frame; one shadow map and one environment map for every underground area; the pre-warm sets a target like the scene's (HDR, four samples) before compiling, so it compiles and draws exactly the variants play draws, and draws every post pass; on a Retina screen at High the effects run at 1.5 device pixels a screen pixel and the last pass upscales them (Catmull-Rom, each result kept within its 2 × 2 nearest texels' range so bright HDR pixels do not ring) — the user's decision, Graphics → Sharpness → "Full sharpness" keeps 2× — with the ants' detail still picked by the canvas's pixels; hit-stops cannot add up. The benchmark measures the GPU pass by pass (a read-back wait between passes — `gl.finish()` only flushes in Chromium; `dev/gpuBreakdown.ts gpuSync`), the display's rate (Low Power Mode), the UI's pieces, the longest frames, the loading's split, and switching's last round draw by draw.
  - *Lag on actions (CHANGE_PLAN §37, user 2026-11-21/23):* the nest's signed distance and light map are made from the soil alone, so they (and the minimap's nest picture) are remade only when the soil's bytes change (`render/nest/soilRev.ts` — the grid's `version` moves on every dig order and dig progress); while play goes on they are made in a worker (`worker/nestMapsWorker.ts`) by the same functions the page runs for a full rebuild (`render/nest/nestMaps.ts`), the page applying the answer and rebuilding chunks in its slices; a stepped clock, a forced rebuild and the tests make them on the page. The minimap paints only the changed cells' pixels and keeps each area's picture. The trees' backdrop is drawn whole every 30 s (not a quadrant a frame: the instanced models were drawn in every quadrant), and a climb into the trees reuses one younger than 30 s.
  - *Performance v6 (CHANGE_PLAN §38, user 2026-11-24): nothing happens for the first time in play.* The pre-warm builds every model that can come into play (the arena's whole roster; a story level's arrivals and visiting parties), the glue and acid effects when they can appear, the music stingers and the narrator's cue; the warm-up draws a twin of every shadow caster with its own depth material (kept, one set per scene), so every shadow program is built whatever order three's shared depth material would meet the casters in; effects' materials that come and go (boss wind-ups) share kept materials so their programs live for the game; one detail-bake material serves every species. Grown instance buffers keep the frame's instances. Every non-streamed sound is decoded in the background after the first click. In play the lag recorder keeps every frame over 100 ms with what was in it (Menu → Graphics → Copy lag report, or beside F3); `tests/browser/hitch_hunter.py` fails a mode on any shader link, big upload or main-thread frame over 50 ms in play.
  - *Performance v7 (CHANGE_PLAN §39, user 2026-11-25/27): measured on the player's device.* The Lag Hunt (`dev/lagHunt.ts`; Menu → Graphics → Run Lag Hunt, `?lagHunt=1`) plays six scenes by itself — the arena with Saiy-Ants and every roster species, a match as the Saiy-Ants, the trees, a story night, the big fight — recording every frame with its scripted step, its causes and the simulation's tick and keeping-up, and reports a summary and details to copy or download. The simulation never runs ahead of the picture: one tick at a time as real time passes, drawn a little behind the newest tick (`game/playout.ts`); only the worker's loading warm-up runs on a throw-away copy.
  - *Performance v8 (CHANGE_PLAN §perf-2026-12-18, user 2026-12-18): looks as good, runs much better.* The pixel-identical rule gave way to before/after pictures, a blind review, a measured gain and the user's rating per change; every change has its own switch (`render/gfx.ts V8`, `?v8=0`, `?v8off=…`), which the benchmark's effect step and the Lag Hunt undo one at a time on the device. Batch 1: the Saiy-Ants' middle-distance model without the locks' strands; depth of field gathered at half resolution where the blur is wide (the fade into focus at full resolution); ambient occlusion with 8 samples and its linear depth beside it for the blur; the Retina upscale with five Catmull-Rom taps; the ground not sampling a layer that cannot reach the blend band (exact); a close-detail budget for crowds (about 60 close models per area, the threshold rising in a crowd; Retina picks detail by the pixels drawn). Presets Ultra (High at full cost: `gfxNow.full` turns the lighter effects off) and Battery saver (30 fps, Auto at Medium or lower); Auto judges a display held to 30 Hz against 30.
  - *A device's worker never far behind* (single-player and replays): at most about 100 ms of its ticks queued (`game/simHost.ts` `WORKER_LAG_MS`): smaller single-player batches when ticks are slow; a replay waits for it. Pacing only, the same ticks. Multiplayer does not wait (that would slow every player to the slowest device; docs/performance.md).
  - *Same results, proven:* `tools/perf/same.sh` compares canonical state hashes of the stress scenes against main; time with bundles (`tools/perf/bundle.sh`), not vite-node.
- **Tools.** The F3 overlay is a profiler (`core/profiler.ts`): frame and main-thread times by part, GPU time where measurable, GL work (shader links, texture and buffer uploads) counted by wrapping the context, an estimate of live GPU memory, and the hitch log (frames over 33 ms and their causes). `?bench=1` (Menu → Graphics) runs eight fixed scenes and reports; the first measures feel (input → feedback, input → acting, command latency, frame pacing — `core/feel.ts`, also on F3), the second what each effect costs on the GPU (one turned off at a time). The golden set (`tests/browser/golden.py`, `tools/golden-compare.py`) checks that an optimization changes no pixels. `?stress=1` runs the stress scenario in the browser, and `npm run stress` runs it headless.

## 8. Determinism and multiplayer

The full design is in docs/multiplayer.md. In short:
- **Deterministic simulation.**
  - One seeded RNG (mulberry32), with its state in the snapshot.
  - Basic IEEE operations only, plus `sim/dmath.ts` for sin, cos, atan2, exp and pow.
  - Ordered iteration, and no hidden state outside `SimState`.
  - A canonical binary snapshot (`sim/snapshot.ts`) with an FNV-1a 64 hash.
- **Commands** (`sim/commands.ts`) are the only way anything outside the simulation changes it.
  - 16 types, a few bytes each, validated when applied at the tick boundary in (player, seq) order.
  - Single-player applies them at once; replays apply the same log.
- **Lockstep** (`net/lockstep.ts`, `net/netGame.ts`).
  - Every player sends one packet per tick, for the tick `delay` ahead; the delay adapts from 2 to 8 ticks.
  - The host relays packets (star topology) and compares hashes every 100 ticks; a mismatch stops the match with a report.
  - A silent player is waited for, then dropped to the AI after 30 s. They can rejoin with a snapshot and the packets since.
  - Transports: in-memory for tests, BroadcastChannel for local tabs, PeerJS/WebRTC for the internet, hand-set WebRTC with connection codes for the LAN, plus a network simulator.
- **Determinism test.** The same seed and commands run twice and once from a mid-game snapshot must give identical hashes for 20 minutes of game time. It also passes in the browser against Node.

### LAN play with connection codes (`net/lanCode.ts`, `net/lanTransport.ts`, `ui/lanCodes.ts`; user request 2026-10-26)
* **Survey of the network layer** (before the change): every transport implements `Transport` (`net/transport.ts`: id, hostId, isHost, peers, send, broadcast, onMessage / onPeerJoin / onPeerLeave / onError, close). `PeerTransport` (`net/peerTransport.ts`) registers the host as `ud-<room>` on the public PeerJS server and uses Google and Twilio STUN (TURN from `VITE_TURN_*`); `BroadcastChannelTransport` joins tabs of one browser; `LocalHub` and `NetSimTransport` serve tests and the network simulator. The lobby (`net/lobby.ts`, `ui/multiplayer.ts` `LobbyView`) seats a `join` message's sender; the match (`net/netGame.ts`) relays packets, compares hashes, drops a silent player to the AI after 30 s and re-admits a returning token with a snapshot and the packets since (`readmit` → `resync`). A dropped online client reloads and rejoins through the invite link.
* **The new transport** `ManualRtcTransport` implements the same interface, so the lobby, lockstep, hashes, rejoin and replays are unchanged. Plain `RTCPeerConnection` with `iceServers: []` (frozen `LAN_RTC_CONFIG`): no STUN, TURN or signalling server, only the devices' own addresses (mDNS `.local` names, or plain IPs). One pre-agreed reliable ordered data channel per joiner (`negotiated`, id 0); messages framed in 16 KiB pieces and sent as the buffer drains (a rejoin snapshot is megabytes). Non-trickle ICE: gathering is awaited (3 s at most) and the whole description goes in one code.
* **Codes** `UD1H-…` (host) and `UD1R-…` (reply): a mode byte, a 32-bit session id tying a reply to its host code, the slot, the time made, the body and a CRC-16 over the kind and payload, in URL-safe base64. The body is the compact form (ICE ufrag and pwd, DTLS fingerprint bytes and role, mid, SCTP port and maximum message size, and each UDP host candidate as 4 / 16 raw bytes or a 16-byte mDNS UUID), rebuilt into a minimal SDP on the other side: 128 characters with IPv4 candidates, about 170 with mDNS names (the brief asked for under 400). A description the compact form cannot hold travels stripped and deflated (`CompressionStream('deflate-raw')`; three.js's bundled fflate inflates where the browser has no `DecompressionStream`), or plain. Everything decoded is size-limited and validated (lengths, characters, addresses, candidate count, inflated size) before WebRTC sees it.
* **Rules:** a code lasts 5 minutes and works once (the host keeps each pending offer per session; the joining tab remembers the sessions it answered); the joiner allows 2 minutes of clock difference. Wrong-kind codes say which code goes where. If the channel has not opened 15 s after the host enters the reply, the host sees the network advice (same Wi-Fi, guest networks and client isolation, VPNs, try a phone hotspot); the joiner sees it after 25 s of waiting.
* **Screens:** Multiplayer has three tabs, Online (invite link), LAN (connection codes) and Local tabs (testing). Host LAN game opens a lobby whose open slots have **Add player**: host code #N as a QR code (qrcode-generator, bundled), text with Copy, Show larger, a countdown, then a paste box with **Scan QR code** (the browser's `BarcodeDetector`, else bundled jsQR; the camera is asked for only on that tap). Join LAN game is three labelled steps with progress dots and Cancel on each. The rest of the lobby is the online one.
* **Dropped players:** the host's HUD has **Players** (and **Reconnect with a new code** on the "Waiting for…" banner); Reconnect makes a host code for that slot. A client that lost the host (without the host's goodbye) is offered **Rejoin with a new code**, which reloads into the rejoin screen; the tab keeps its token, so after the exchange the host's `readmit` sends the snapshot and the match catches up as online. A host that leaves sends goodbye: "The host ended the match".
* **No outside servers:** besides the empty ICE list, entering LAN mode installs a guard that logs any `RTCPeerConnection` made with ICE servers. Fonts from Google Fonts are cosmetic (system fonts if they fail). The page itself must be loaded first (from the artifact, or served from a local copy of `dist/`); after that LAN play needs no internet.
