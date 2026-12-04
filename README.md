# leanto

A tactile popsicle-stick physics sandbox. Real stick dimensions, real gravity, on a
craft table — pick a stick, click it onto another at a real joint, cut sticks into
pieces, then let gravity test what you made. The soul is **imperfection**: every
stick is slightly different, every joint lands a hair off true, and physics decides
whether it stands.

> Working name. Ties to the de-risking test: *can you nudge three sticks into a
> lean-to and have it feel satisfying?*

## Run it

ES modules + WASM need to be served over HTTP (double-clicking `index.html` won't work).

```bash
cd ~/projects/leanto
python -m http.server 8123
# then open http://localhost:8123/
```

…or double-click **`serve.bat`** on Windows (starts the server and opens the browser).

## Controls

You start in **BUILD** mode (parts freeze where you place them). Build something,
then press **B** to drop into live physics (**RUN**) and watch it stand or fall.
The **?** button shows the same list, generated from `src/interaction.js`.

| Input | Action |
|---|---|
| **Tray: Stick / Half stick / Doll** (or **Space** / **Shift+Space** / **K**) | pick a part; its ghost follows the pointer. Pick it again, **Esc**, right-click or **✕ Cancel** to put it away |
| **Move near a dot** | the ghost clicks onto that attach node (a tick and a ring): **lap**, **butt** or **apex** joint, whichever fits best (blocked fits last, then a foot on the mat, then the ghost's Stand mode) |
| **Hold Alt** (desktop) | place freely: no clicking onto dots, so a stick can lie beside another |
| **R** (or **Q/E**, **Shift+scroll**, **⟳ Turn**, a two-finger twist) | turn 15° about the joint — or on the table, away from joints. Each joint type keeps its turn across dots and placements |
| **T** (desktop) | flip: the same joint pointing the other way (180°) |
| **V** / **Shift+V** / **Fit** | the other ways it fits at that node: its middle, end or quarter; lap or butt; the other face |
| **S** / **Stand** | away from joints: lying, standing (a broad face toward you), or leaning 30° |
| **Click** (desktop) · **lift your finger, then ✓ Place** (phone) · **Enter** | place it. Warm ghost = it fits; grey-red = something is in the way. The part stays armed for the next one: the slip stamps the joint as glued, and the next ghost appears when the pointer moves on (phone: at your next touch) |
| **Click / tap a placed part** | select it: **Move** (Enter; Shift or **Whole** carries its glued piece), **Turn** 15° (R), **Copy** (C), **Cut** (X), **Glue** (G; while a joint is glued the chip stays lit and reads **Unglue**, and a press unglues it), **Delete** |
| **Cut, then click along the stick** (phone: slide the mark, then **✂ Cut here**) | snip it in two; the guide snaps to ¼ ⅓ ½ ⅔ ¾ (a phone starts it at ½). Pieces get their own nodes |
| **Right-drag** · **Middle-drag or Shift+right-drag** · **Scroll** | orbit · pan · zoom toward the pointer. Left-drag on the table also orbits while nothing is armed |
| **Phone: one finger** | moves the ghost (it rides 64 px above your fingertip, on a thin tether), selects, or (on empty table, nothing armed) orbits. **Two fingers**: drag pans, pinch zooms, twist orbits (or turns the ghost); a parked ghost and its joint stay put |
| **1 – 4** / **View** · **F** | camera angles — ¾ · front · side · top · frame the build |
| **BUILD / RUN** or **B** | toggle **BUILD ⇄ RUN**; in RUN, grab anything and throw it (the doll can still be placed) |
| **Ctrl+Z / Ctrl+Y** · **[ / ]** · **arrows** | undo / redo (every placement is one step; a part you are placing stays armed) · step the selection · nudge it 5 mm (Shift: 1 mm) |
| **Delete** · **Backspace twice** · **M** | delete the selected part · sweep the table · mute |
| **Ctrl+S / Ctrl+O** · **P / Shift+P** | save / open the table as a file · photo mode / save a picture |

## Design decisions (2026-12-04: how you build)

- **Click-together joints, with the handmade kept.** Every part declares **attach
  nodes** in the part registry (`src/parts.js`): a stick has nodes on both broad faces
  at 0, ¼, ½, ¾ and 1 of its length (between the end-cap centres) and one on each end.
  Bring the ghost near a node and it clicks on as a **lap** (face on face; 90° by
  default), a **butt** (an end on a face, or a face on an end), or an **apex** (two ends
  at an angle; 60° by default, and the free foot settles onto the mat). Turning steps
  15°. After the snap every placed stick still gets about ±0.5° and ±0.3 mm of jitter
  and its own tint, so a build reads handmade, not extruded. This replaces the old
  "no snapping, ever" rule: Ben's verdict was that hand-aiming each stick in 3D was the
  fight, not the fun.
- **Joints are glue.** Placing at a node bonds the two parts there (and any other part
  it really touches at a node), so RUN tests every joint. Placement never moves another
  part, and each placement is one undo step.
- **A registry, not special cases.** The tray, the ghost, the nodes and the joint rules
  all come from `src/parts.js`; a wire, battery or LED is a new entry (and, if it needs
  one, a new joint rule), not new input code.
- **The camera never steals a builder gesture.** Right-drag orbits, middle or
  Shift+right-drag pans, the wheel zooms; on a phone one finger is the builder's and two
  fingers are the camera's. There are no 3D handles any more.
- **Phone first.** Lifting your finger parks the ghost; a big ✓ Place, Turn, Fit and
  Cancel sit beside it, so a placement is precise and never accidental. Targets are at
  least 44 px.
- **Gravity = the test, not the tool.** BUILD freezes placed parts (`Fixed` bodies) as
  your third hand; RUN flips them dynamic with gravity eased in over ~1 s. (Besiege /
  Poly Bridge pattern.) RUN releases keep your hand's momentum.
- **Ragdolls stay articulated.** The mannequin uses separate mass-bearing capsule and
  sphere bodies, ball-and-socket shoulders/hips/neck, limited elbow/knee hinges, CCD,
  friction, damping, and self-contact suppression only between adjacent linked parts.
- **Stack:** Three.js + Rapier (compat/WASM), zero build step.
- **Glue:** wet glue in BUILD is a fixed joint that preserves the pose; dry glue in RUN
  merges each glued assembly into one compound rigid body (this is what keeps welded
  structures from jittering apart).

## What this prototype is testing

Only one question: **is building with sticks in 3D, with a mouse or a finger, actually
fun, or a fight with the controls?** Everything else (pretty wood, sound, glue, infinite supply)
is downstream of that answer. If the lean-to is satisfying, the toy has legs.
