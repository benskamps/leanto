// parts.js — the PART REGISTRY and the JOINT RULES: everything the tray can put on
// the table, and every way two parts may click together.
//
// Input code (builder.js, main.js, workbench.js) never names a part or a joint. It
// asks the registry for a kind's label/icon, a fresh template (the exact piece the
// ghost previews and the placement spawns), the ghost geometry, the spawn call and
// the part's ATTACH NODES. A future wire, battery or LED slots in by adding one entry
// to PARTS (with its own nodes) and, if it needs a new kind of connection, one rule
// to JOINTS. Nothing else changes.
//
// ---------- attach nodes ----------
// A node is a point on a part where another part may attach, in the part's LOCAL
// frame: { kind, pos:[x,y,z], normal:[x,y,z] (outward, unit), up:[x,y,z] (unit,
// perpendicular to normal: the reference that gives a joint its orientation),
// fit (offered as the GHOST's own attach point, lower = tried first) }.
//
// A popsicle stick's local frame: x along its length, y through its thickness (the
// two broad faces are ±y), z across its width. Face nodes sit on the centre line of
// both broad faces at 0, ¼, ½, ¾ and 1 of the length measured between the two end-cap
// centres (5 mm in from each tip, so a joint at "the end" stays on the wood); each end
// cap carries one end node. Node order (the index the api and tests use):
//   0–4  top face (+y)    t = 0, ¼, ½, ¾, 1
//   5–9  bottom face (−y) t = 0, ¼, ½, ¾, 1
//   10   end cap at −x     11  end cap at +x
// Cut pieces are sticks too, so they get their own nodes from their own length.
//
// ---------- joint rules ----------
// A rule names which node kinds meet (target = a placed part's node, ghost = the
// armed part's node), how the pose is solved, the natural default angle and the
// step. `solve` is the name of a pose solver in builder.js:
//   'mate'  — the ghost node sits on the target node, normals opposed, and the ghost
//             turns about the target normal (LAP and BUTT)
//   'hinge' — two end nodes meet; the angle between the parts opens about a hinge
//             through the shared point (APEX)

import * as THREE from './vendor/three/three.module.min.js';

const lenJitter = () => 1 + (Math.random() - 0.5) * 0.07;     // ±3.5%, as the craft kit always had
export const STEP_DEG = 15;

export const NODE_FRACTIONS = [0, 0.25, 0.5, 0.75, 1];

// fit order for the ghost's own nodes: middle first, then the end, then the quarter.
// t = ¾ and 1 are the same fits turned 180°, and the top face is the bottom face
// flipped, so they are not offered twice.
const FACE_FIT = { 0.5: 0, 0: 1, 0.25: 2 };

function stickNodes(ctx, tpl){
  const { T, W } = ctx.STICK;
  const L = tpl.len, span = L - W;
  const nodes = [];
  for (const face of [1, -1]){
    for (const t of NODE_FRACTIONS){
      nodes.push({ kind:'face', t, face,
        pos:[-span/2 + t*span, face*T/2, 0], normal:[0, face, 0], up:[1, 0, 0],
        fit: face < 0 && t in FACE_FIT ? FACE_FIT[t] : null });
    }
  }
  nodes.push({ kind:'end', t:0, end:-1, pos:[-L/2, 0, 0], normal:[-1, 0, 0], up:[0, 1, 0], fit:0 });
  nodes.push({ kind:'end', t:1, end: 1, pos:[ L/2, 0, 0], normal:[ 1, 0, 0], up:[0, 1, 0], fit:null });
  return nodes;
}

export const JOINTS = [
  // a stick lies across another, face to face: rails, rungs, tabletop planks
  { type:'lap',  label:'Lap',  target:'face', ghost:'face', solve:'mate',  defaultDeg:90, prefer:6 },
  // an end meets a face at right angles: legs, posts, chair backs
  { type:'butt', label:'Butt', target:'face', ghost:'end',  solve:'mate',  defaultDeg:0,  prefer:4 },
  // a face sits on an end: a plank on a post, a tabletop on a leg
  { type:'butt', label:'Butt', target:'end',  ghost:'face', solve:'mate',  defaultDeg:0,  prefer:5 },
  // two ends meet at an angle: the lean-to ridge, an A-frame
  { type:'apex', label:'Apex', target:'end',  ghost:'end',  solve:'hinge', defaultDeg:60, prefer:6,
    minDeg:15, maxDeg:165 },
];

// ---------- parts ----------
// Entry shape:
//   kind      — stable id used by the tray, the api (pickPart) and the help panel
//   label     — tray text;  short — a phone's tray tab (defaults to label)
//   art       — the tray drawing: a symbol id in index.html's sprite;  icon — a glyph
//               the tray falls back to when there is no art;  key — desktop shortcut text
//   stick     — true when the part is a popsicle-stick piece (nodes, glue, cut, copy)
//   runOk     — may be placed in RUN (the doll may; sticks wait for BUILD)
//   poses     — free-placement poses away from any node (Stand cycles them)
//   nodes(ctx, tpl) -> local attach nodes (see above); [] = places freely only
//   template(ctx, from?) -> { len, ends, ... } rolled ONCE per ghost, so the piece you
//                           see is the piece you get (length jitter included)
//   halfExtents(ctx, tpl) -> [hx, hy, hz] of the part's box (fit + clearance tests)
//   ghostGeometry(ctx, tpl) -> THREE.BufferGeometry for the translucent preview
//   spawn(ctx, pose, tpl) -> the placed record; pose = { pos, quat } in world space
function stickPart(kind, label, short, art, icon, key, makeTemplate){
  return {
    kind, label, short, art, icon, key, stick: true, runOk: false,
    poses: ['lay', 'stand', 'lean'],
    nodes: stickNodes,
    template: makeTemplate,
    halfExtents: (ctx, tpl) => [tpl.len/2, ctx.STICK.T/2, ctx.STICK.W/2],
    ghostGeometry: (ctx, tpl) => ctx.stickGeometry(tpl.len, tpl.ends[0], tpl.ends[1]),
    spawn(ctx, pose, tpl){
      // a moved stick keeps its own tint; a new or copied one rolls a fresh handmade tint
      return ctx.spawnStick(pose.pos.x, pose.pos.y, pose.pos.z, 0,
        { len: tpl.len, ends: tpl.ends.slice(), quat: pose.quat,
          tint: tpl.tint ? new THREE.Color(tpl.tint) : undefined, rough: tpl.rough });
    },
  };
}

const copyOf = from => ({ len: from.len, ends: from.ends.slice() });

let dollGeo = null;
export const PARTS = [
  stickPart('stick', 'Stick', 'Stick', 'p-stick', '▬', 'Space', (ctx, from) => from ? copyOf(from)
    : { len: ctx.STICK.L * lenJitter(), ends: ['round', 'round'] }),
  stickPart('half', 'Half stick', 'Half', 'p-half', '▭', 'Shift+Space', (ctx, from) => from ? copyOf(from)
    : { len: ctx.STICK.L * lenJitter() / 2, ends: ['round', 'square'] }),
  {
    kind: 'doll', label: 'Doll', short: 'Doll', art: 'p-doll', icon: '♙', key: 'K', stick: false, runOk: true,
    poses: [],
    nodes: () => [],
    template: () => ({ len: 0.24, ends: null }),
    halfExtents: () => [0.03, 0.125, 0.03],
    ghostGeometry(){                     // a mannequin silhouette: body capsule + head
      if (!dollGeo){
        const body = new THREE.CapsuleGeometry(0.03, 0.15, 4, 10); body.translate(0, 0.105, 0);
        const head = new THREE.SphereGeometry(0.024, 12, 8); head.translate(0, 0.226, 0);
        dollGeo = mergeSimple([body, head]);
      }
      return dollGeo;
    },
    spawn(ctx, pose){ return ctx.spawnRagdoll(pose.pos.x, pose.pos.z); },
  },
];

export const partByKind = kind => PARTS.find(p => p.kind === kind) || null;
// the registry entry a placed record belongs to (sticks and cut pieces: 'stick')
export const partOfRec = rec => rec && rec.len && rec.ends && !rec.articulated ? partByKind('stick') : null;

// tiny merge for non-indexed + indexed primitives (avoids pulling BufferGeometryUtils)
function mergeSimple(geos){
  const pos = [], nor = [];
  for (const g0 of geos){
    const g = g0.index ? g0.toNonIndexed() : g0;
    pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return out;
}
