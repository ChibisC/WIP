# Leafcutter ant — *Atta cephalotes* (Myrmicinae, Attini)

## Castes (most polymorphic ants in the game)
- **Minim** 1.5–2.5 mm (head width ~0.8 mm): garden tending, brood care,
  hitchhike on leaf fragments.
- **Media/forager** 5–8 mm: cut and carry leaves.
- **Major/soldier** 12–16 mm: enormous head, defence of trails and nest.
- Queen ~20–22 mm with huge gaster and bulky mesosoma.

## Anatomy and proportions
- Media (L = 7 mm): head .30 L, broad and **heart-shaped** (two rounded
  posterior lobes with a median notch), small occipital spines; eyes small,
  set forward. Antennae **11 segments**, long scape reaching the occiput.
- Major (L = 14 mm): head .40 L and wider than long, with pronounced lobes;
  mandibles massive and sharp-edged (can slice skin), dark-tipped.
- Minim (L = 2 mm): head .26 L, rounded, proportionally large eyes.
- Mesosoma .30 L with **three pairs of spines**: long anterolateral pronotal
  spines, paired mesonotal spines, and propodeal spines; surface tuberculate.
- Waist: petiole + postpetiole (two nodes), .10 L.
- Gaster small, .26 L, roughened.
- Legs very long: hind leg ≈ 1.2 L.

## Colour and surface
- Rusty red-brown to orange-brown, matte and rough (tubercles, short hooked
  hairs). Majors of A. cephalotes have a glossier, sparsely hairy head.
  Mandible tips and spine tips darker.

## Behaviour
- **Leaf cutting**: anchors with the hind legs on the leaf edge and pivots,
  scissoring one mandible while vibrating (stridulating) to stiffen the leaf,
  producing a roughly **semicircular** cut sized to the worker.
- **Carrying**: fragment gripped in the mandibles and held **upright above
  the head**, often taller than the ant. Minims ride on fragments to fend off
  parasitic phorid flies.
- Long cleared trunk trails; colonies of millions.
- **Fungus garden**: leaves are cleaned, chewed to pulp and planted with the
  cultivar *Leucoagaricus gongylophorus*, forming a spongy greyish-white
  comb. The fungus (gongylidia swellings) feeds larvae and queen.
  → Species economy: leaves → fungus garden → food.
- Refuse is dumped in separate chambers tended by old workers.
- Defence: majors bite; the workers' sting is vestigial and never used in fights.

## Facts for info cards
- Leafcutters farmed fungus long before humans farmed anything — for about 50 million years.
- A mature Atta nest can contain millions of workers and extend several metres deep.
- Minims ride on leaves to guard carriers from phorid flies that lay eggs in ant heads.

## Realism pass — shapes as numbers (overnight 2026-10-31)
Fractions of the unit's body length L unless marked. Studied (never shipped): the user's 13 Atta photos (AntWeb
major full face; Alex Wild media cutting, major with minim, major full face; caste series; Naskrecki queen; field
shots), AntWiki, the Borgmeier (1959) key and Longino's Costa Rica key (A. cephalotes: red-orange, majors enormous
with a tuft of woolly red hair on each side of the frontal area; head width of soldiers 5.5–6.4 mm; queen head width
5.2 mm, her occipital corners without a tooth; a smooth, shining patch on the side of the mesosoma; the major's head
smooth and shining, without A. sexdens's hexagonal microsculpture).

| Unit | L | Head length / width (front view) | Head outline | Occipital spines | Eyes | Mesosoma spines (pro / meso / prop) | Gaster | Hind leg |
|---|---|---|---|---|---|---|---|---|
| Minim | 2 mm | .27 / .25 | rounded, a shallow notch | none | .16 of head length, relatively big | small tubercles .05 / .04 / .05 | .30, rounded | 1.05 |
| Media | 8 mm | .30 / .30 | heart: two rounded lobes, notch .18 | .06, pointing up and back (photos: prominent on medias) | .13 | .09 / .07 / .08, the pronotal and propodeal longest | .26 small, rounded | 1.2 (very long) |
| Soldier | 10.5 mm | .30 / .33 | heart, notch .12 | .045 | .12 | .07 / .05 / .06 | .25 | 1.1 |
| Major | 14 mm | .40 / .44 (6.2 mm: the key's 5.5–6.4) | huge heart, deep notch .30, two glossy lobes | .03, short and blunt | .08, set far forward | .07 / .06 / .06 | .22 | 1.0 |
| Queen | 21 mm | .20 / .25 (5.2 mm) | heart, no occipital tooth | none | .2, ocelli | low: .03 / 0 / .03, a huge rounded mesosoma with wing scars | .48, huge, rounded | .7 |

**Mandibles** (rebuilt 2026-10-31 from the reference photos, the user: "the attas mandibles dont look right";
`attaMandible` in `src/render/anatomy/mandibleSpecs.ts`): broad, flat triangular blades hanging down in front of the
face, not hooks. The external margin evenly convex from the hinge at the head's front corner to a long curved apical
tooth; the masticatory margin long and straight from the basal angle (u .24) to the apex, a saw of nearly even, sharp,
near-black teeth; the blade red-brown like the head, darkening to black along the toothed margin. Closed, the pair
meets below the clypeus in a V, the apical teeth crossing; open, two toothed blades. Larger castes: broader, thicker,
more steeply hanging blades. (User, later the same day: the minim's jaws look good — every caste now has its spacing:
8 teeth and the same small gap between the closed blades, so the saw shows, reach 1.12. The queen's were too long:
her own spec, more curved, so the blades are about 60 % of the media-shaped jaw on her broad head.)

| Unit | Teeth | Blade width at the basal angle (of the length) | Thickness at the hinge | Hang (hinge / middle / apex, rad, on top of the head's tilt) | Heading (hinge → apex) |
|---|---|---|---|---|---|
| Minim | 8 | .36 | .14 | −.15 / −.35 / −.65 | .22 → 1.22 |
| Media | 8 | .39 | .16 | −.25 / −.45 / −.80 | .20 → 1.25 |
| Soldier | 8 | .39 | .17 | −.30 / −.50 / −.85 | .42 → 1.42 (user: a little long — about 12 % shorter) |
| Major | 8 | .38 | .16 | −.30 / −.50 / −.82 | .42 → 1.37 |
| Queen | 8 | .38 | .17 | −.20 / −.40 / −.70 | .50 → 1.65 |

**Spines** (user, 2026-10-31: some were too long): about 40 % shorter than the geometry pass, as fractions of L —
pronotal / mesonotal / second mesonotal / propodeal, occipital: minim .035 / .028 / – / .035, .035; media .075 / .05 /
.025 / .06, .055 (the user: the media's head spines a little smaller); soldier .06 / .04 / .02 / .05, .045; major .055 / .04 / .018 / .045, .03 (the table above is the
overnight pass's first estimate). The head (occipital) spines are one cone each (user): broad where they grow out of
the lobe (base radius .34 of the length, sunk into the head) and tapering evenly to the point — not a rod with a cone.

**Minim skin** (user: fix it a little): recipe `ATTA_MINIM` — the media's tubercles, waves and pits had the same size in
mm on a body a quarter as long (bubble wrap on the 2 mm minim); the same sculpture at 0.45 the size, less mottled,
shallower (normal strength .45) with lighter cavities.

**Colour and surface** (photo samples, approximate sRGB): media and soldier rusty orange-brown (#8a4424–#9a5030),
matte and finely rough with tubercles and short hooked golden hairs; minim paler orange-tan (#b07040); major head
deep chestnut-red and glossy (#7a3018 → #5c2a16 at the front) with a woolly red hair tuft on each side of the frontal
area, mandibles near black at the teeth; queen dark chestnut (#5a2a16) with golden hairs and a satin gaster.

Where the photos disagree: some majors in the photos are A. sexdens/laevigata (dull, densely hairy heads); the model
follows A. cephalotes (shining head lobes, the hair only as the frontal tufts).

**Legs in the game** (user 2026-10-31: too long, the walk too wide; more compact, like EotU draws them): hind legs
minim .92, media 1.0, soldier .94, major .86, queen .64 of L (were 1.05 / 1.2 / 1.1 / 1.0 / .7), and the feet 20 % further
in under the body (`legs.splay` .8). Real medias' legs are longer; this is the game's look.

**Abilities** (DESIGN §3.11b): no sting; the major's automatic taunt (EotU).

**Bites only, no sting on the model** (user 2026-12-20: "leafcutter ants are still seen to have stingers in gameplay,
they should only have melee bite attacks and normal walking animations without stingers"): every caste's gaster ends
in a plain closed tip (`morphs.ts` `sting: false, pore: 0`: no sting piece, no formicine acidopore). Alarmed or
fighting, a leafcutter opens its jaws and raises its antennae but has no threat display: no alarm pose (it lifted the
body, waved a raised gaster and slid a sting out), the gaster level (`game/antViews.ts`). Attacks stay the bites of
`antMotion.ts attackPlan` (major: crush, clamp; Media: lunge, head swing; Worker and Minim: clamp, lunge).
