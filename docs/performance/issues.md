# Performance issue list (performance v7, v8)

Every lag or freeze found, where it is, what it costs, how to reproduce it, and its status. Spec:
`claude/performance/07-spec-performance-v7-find-and-fix-everything.md` (CHANGE_PLAN §39). Measured on the build
machine (2 cores, SwiftShader: absolute frame times are slow, so causes and counters are what it reads) until the
user's Lag Hunt reports come in from the Mac and the iPhone/iPad.

Status: **open**, **fixed** (with the before/after), **watch** (measured, under budget here; the device reports decide),
**user** (only a change to the picture or the gameplay would fix it: waiting for the user's choice).

## Found before v7 (v1–v6, for the record)
| # | issue | where | cost | status |
|---|---|---|---|---|
| 1 | The arena's spawn built each new species' models in the frame its first ant was drawn | `game/session.ts spawnableMorphs` | 4.8 s here (4.1 s on the user's Mac) | fixed v6 (37 ms) |
| 2 | A shadow program linked in play (three's shared depth material, draw-order dependent) | `render/prewarm.ts shadowTwins` | 2.5–6.4 s here | fixed v6 |
| 3 | Boss wind-ups compiled their shaders at every wind-up (materials disposed, program released) | `render/game/combatFx.ts` | a compile a wind-up | fixed v6 |
| 4 | The Mac is GPU-bound at Retina: frames 40–180 ms with the main thread at 2–17 ms (bench 2026-11-09) | the whole picture | 20–25 FPS in normal play | user (v5: resolution and effects options shown) — re-measure with the Lag Hunt |

## v7
| # | issue | where | cost | how to reproduce | status |
|---|---|---|---|---|---|
| 5 | The simulation in the arena at its largest (300 a side) | `sim/guardLine.ts holdGuardLine`, `sim/antAI.ts`, `sim/markers.ts nearestWalkable` | tick mean 3–4.4 ms, worst 26 ms here at 600 units (Saiy-Ant soldiers v fire majors the heaviest: +40 % on fire v fire); ≤ 10 ms at 100 a side | `npx vite-node tools/perf/arenaStress.ts -- saiy 50,100,300` | watch (under the 50 ms a tick here; the Lag Hunt's "kept up" says on the devices) |
| 6 | **Saiy-Ants cost about 1.6× an ordinary ant to draw at middle distance** (the model drawn for an ant 9–70 px long — most ants in a match): their six hair locks are 1.9k of that model's 5.1k triangles (other species' whole models 3.2–3.7k), three strands a lock 1.1k of them, mostly thinner than a pixel there. Close up (+14 %) and far away (impostors) they cost as others do. The shadow pass likewise (+50 %). | `render/ants/saiyHair.ts` (`MID_STRANDS`), the middle-distance model | 60 ants at 120 mm, ant draws waited for: Saiy-Ant workers 1191 ms (20.2 ms an ant), fire majors (the same 6 mm) 744 ms (12.4), garden-ant soldiers 12.3, leafcutter mediae (8 mm) 14.2, Saiy-Ant soldiers (9 mm) 30.2; shadows 380 v 249 ms (build machine, SwiftShader) | `GPU=1 tests/browser/species_cost_probe.py` | user — the choice: the middle-distance model with 3 strands a lock (now), 1, or none (the locks kept): 44 Saiy-Ants at that distance drew in 1104 / 1005 / 886 ms (−9 % / −20 %), shadows 492 / 458 / 437 ms; the difference is hard to see at that size (`docs/performance/saiy-hair/`; `?saiyStrands=N`, `tests/browser/saiy_hair_compare.py`) |
| 7 | **A shader compiled when night fell** (a story night: the wolf spiders' eyeshine, made the first time it was dark) — found by the build machine's Lag Hunt ("new program: PointsMaterial" in the story scene) | `render/creatures/creatureRenderer.ts eyeshine` | a compile and a texture upload in play (9 s of main thread here) | `ONLY=story tests/browser/lag_hunt_run.py` | fixed (made in the pre-warm, hidden: `prepare()` → `makeGlints()`) |

## v8 (claude/performance/08-spec-performance-v8-optimize-graphics.md: the picture may change if it looks as good)
Issues 4 and 6 above were waiting for a change to the picture; v8's batch 1 takes them up, each change switchable
(`render/gfx.ts`) and waiting for the user's rating on the review page.

| # | issue | where | cost | how to reproduce | status |
|---|---|---|---|---|---|
| 6 | (above) the Saiy-Ants' middle-distance hair strands | `render/ants/saiyHair.ts` | 1.6× an ordinary ant | `?saiyStrands=N` | fixed v8 `saiyHair`: no strands there (locks kept): 5078 → 4088 triangles — **approved by the user** (8/10) |
| 4 | (above) the Mac GPU-bound at Retina | the post effects, the ground, the ants' models | 40–180 ms frames | `?bench=1` effect step | **v8 batch 1** (`dofHalf`, `aoLite`, `upscaleLite`, `groundSkip`, `crowdLod`): the arena's frame −12 % here, its post effects −19 %, the ground −8.5 %; the device's numbers from the bench ("v8 undone: …") and the Lag Hunt — **approved by the user** (8–10/10); the device's Lag Hunt still to come |
| 8 | **Auto stepped the picture all the way down on a screen held to 30 Hz** (Safari in Low Power Mode): it judged every frame against 60 frames a second, so every frame was "slow" | `game/autoQuality.ts update` | the lowest resolution and preset for nothing | a 30 Hz display with Auto | fixed v8 (a held display is judged as a 30 cap) |
| 9 | Depth of field at full resolution: 22 taps × (colour + depth) for every blurred pixel | `render/post.ts DOF_FRAG` | 8.6 ms on the Mac at 2× (bench 2026-11-09); 13 % of a frame at the Mac's size here | `tests/browser/v8_gain.py` | fixed v8 `dofHalf` — **approved** (10/10) |
| 10 | The arena drew 8 M triangles on the Mac: at Retina every ant on screen took the close model at the default zoom | `render/ants/antRenderer.ts` LOD | 8 FPS at 600 units | `DPR=2` arena | fixed v8 `crowdLod` — **approved** (8/10) |
| 11 | The ground sampled every one of its top three layers at every pixel, even a layer that cannot win it | `render/terrainMesh.ts groundShade` | up to 12 of 18 layer taps a pixel | — | fixed v8 `groundSkip` (exact: 0 pixels differ) |

| 12 | **A dig order or dig progress that came while the shown nest's chunks were still rebuilding (a batch open) was left undrawn until the next change** — the "dig orders and progress" test (flaky since v6, failing on `main` here every time) was a real miss, not timing | `render/nest/nestTerrain.ts update` | a dig marking late until something else changed | `npx vite-node tests/performance.ts` | fixed v8 (the textures follow the grid version: `mapsVersion`) |
