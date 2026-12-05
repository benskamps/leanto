// builder.js — click-together joints: the armed part's ghost, attach-node snapping,
// joint solving, clearance, placement, and the Cut guide.
//
// The ghost has NO physics body and never sets ctx.held, so frozen BUILD stays frozen
// while you aim. Parts and joint kinds come from the registry in parts.js; this file
// only knows the two pose solvers the rules name ('mate' and 'hinge') and the shared
// craft rules: joints are glue, placements are one undo step, and every placed piece
// gets a hair of handmade jitter after the snap.

import * as THREE from './vendor/three/three.module.min.js';
import { JOINTS, STEP_DEG, partByKind, partOfRec } from './parts.js';
import { softDot } from './charm.js';

const DEG = Math.PI / 180;
const CUT_FRACTIONS = [1/4, 1/3, 1/2, 2/3, 3/4];

export function createBuilder(ctx) {
  const { camera, scene, RAPIER } = ctx;
  const isTouch = () => ctx.interaction.state.device === 'touch';
  const snapPx = () => isTouch() ? 28 : 18;

  // ---------- small vector helpers ----------
  const V = (a) => new THREE.Vector3(a[0], a[1], a[2]);
  const _tmp = new THREE.Vector3(), _tmp2 = new THREE.Vector3();
  function projectPx(v, out){
    _tmp.copy(v).project(camera);
    if (_tmp.z > 1) return false;
    out.x = (_tmp.x * 0.5 + 0.5) * innerWidth;
    out.y = (-_tmp.y * 0.5 + 0.5) * innerHeight;
    return true;
  }
  const toCamera = (p) => _tmp2.copy(camera.position).sub(p).normalize();

  // ---------- nodes in the world ----------
  const localCache = new Map();               // 'stick:len' -> local nodes (cut pieces get their own)
  function localNodes(part, tpl){
    const key = `${part.kind}:${Math.round((tpl.len || 0) * 1e6)}`;
    let n = localCache.get(key);
    if (!n){
      n = part.nodes(ctx, tpl).map(d => ({ ...d, p: V(d.pos), n: V(d.normal), u: V(d.up) }));
      localCache.set(key, n);
      if (localCache.size > 400) localCache.delete(localCache.keys().next().value);
    }
    return n;
  }
  function worldNodes(rec){
    const part = partOfRec(rec);
    if (!part || rec.cured) return [];
    return localNodes(part, rec).map((d, index) => ({
      index, kind: d.kind, t: d.t, face: d.face, end: d.end,
      pos: d.p.clone().applyQuaternion(rec.currQuat).add(rec.currPos),
      normal: d.n.clone().applyQuaternion(rec.currQuat),
      up: d.u.clone().applyQuaternion(rec.currQuat),
    }));
  }

  // reduced motion: read at boot and on change, never per frame
  const rmq = matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = rmq.matches;
  if (rmq.addEventListener) rmq.addEventListener('change', e => { reduced = e.matches; ctx.reducedMotion = e.matches; });

  // ---------- ghost visuals ----------
  // warm translucent birch when it fits, red-grey when something is in the way. Each
  // ghost mesh carries two back-face shells: an amber rim, and a thin dark edge outside
  // it, so the ghost reads on the green mat, on walnut and on pale birch alike (normal
  // blending: an additive glow vanished on the light mat). A phone gets a denser body.
  const matOk = new THREE.MeshStandardMaterial({ color: 0xe8b870, emissive: 0x7a420f, roughness: .6,
    transparent: true, opacity: .72, depthWrite: false });
  const matBad = new THREE.MeshStandardMaterial({ color: 0xb9a2a0, emissive: 0x3a0d0d, roughness: .8,
    transparent: true, opacity: .5, depthWrite: false });
  const shellOk = new THREE.MeshBasicMaterial({ color: 0xffb347, side: THREE.BackSide,
    transparent: true, opacity: .62, depthWrite: false });
  const shellBad = new THREE.MeshBasicMaterial({ color: 0xb0574a, side: THREE.BackSide,
    transparent: true, opacity: .55, depthWrite: false });
  const edgeMat = new THREE.MeshBasicMaterial({ color: 0x2e1c0b, side: THREE.BackSide,
    transparent: true, opacity: .38, depthWrite: false });
  const MAX_SHELLS = 8;
  // stick shells thicken across the stick and barely along it (a uniform 6% would hide
  // inside a 2 mm stick); other parts grow evenly
  const RIM_STICK = [1.02, 1.9, 1.32], EDGE_STICK = [1.035, 2.6, 1.55];
  const ghostRoot = new THREE.Group(); ghostRoot.visible = false; scene.add(ghostRoot);
  const ghostMeshes = [];

  // the joint ring: a warm double ring (a dark under-stroke so it reads on pale birch)
  function ringTexture(){
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d');
    g.beginPath(); g.arc(48, 48, 36, 0, Math.PI * 2);
    g.lineWidth = 5; g.strokeStyle = 'rgba(58,36,14,.55)'; g.stroke();
    g.lineWidth = 2.6; g.strokeStyle = '#ffcf73'; g.stroke();
    g.beginPath(); g.arc(48, 48, 29, 0, Math.PI * 2);
    g.lineWidth = 3.5; g.strokeStyle = 'rgba(58,36,14,.4)'; g.stroke();
    g.lineWidth = 1.6; g.strokeStyle = '#ffcf73'; g.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  function echoTexture(){
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d');
    g.beginPath(); g.arc(48, 48, 36, 0, Math.PI * 2);
    g.lineWidth = 2; g.strokeStyle = '#ffcf73'; g.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  // the attach nodes: a 64x32 atlas drawn once. Left cell: a brass pin (face nodes).
  // Right cell: a cream eyelet with an ink ring (end nodes).
  function dotTexture(){
    const c = document.createElement('canvas'); c.width = 64; c.height = 32;
    const g = c.getContext('2d');
    // pin: a soft contact shadow (three low-alpha arcs, no canvas filter), the head, a rim, a glint
    for (const [r, a] of [[13, .10], [12, .12], [11, .14]]){
      g.beginPath(); g.arc(17, 17.5, r, 0, Math.PI * 2); g.fillStyle = `rgba(30,18,6,${a})`; g.fill();
    }
    const grad = g.createRadialGradient(12.5, 12.5, 0, 15.5, 15.5, 11.5);
    grad.addColorStop(0, '#fff0c2'); grad.addColorStop(.45, '#e8bd62'); grad.addColorStop(.8, '#b07e2f'); grad.addColorStop(1, '#6d4718');
    g.beginPath(); g.arc(15.5, 15.5, 11, 0, Math.PI * 2); g.fillStyle = grad; g.fill();
    g.lineWidth = 1; g.strokeStyle = '#5a3a12'; g.stroke();
    g.beginPath(); g.ellipse(12, 11.6, 3.8, 2.3, -0.6, 0, Math.PI * 2); g.fillStyle = 'rgba(255,250,230,.85)'; g.fill();
    // eyelet
    g.beginPath(); g.arc(48, 16, 11.5, 0, Math.PI * 2); g.lineWidth = 2; g.strokeStyle = '#382a1d'; g.stroke();
    g.beginPath(); g.arc(48, 16, 9, 0, Math.PI * 2); g.lineWidth = 3.2; g.strokeStyle = '#fbf3e2'; g.stroke();
    g.beginPath(); g.arc(48, 16, 7, 0, Math.PI * 2); g.lineWidth = 1.2; g.strokeStyle = 'rgba(56,42,29,.6)'; g.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;   // no mip bleed between the two cells
    return t;
  }
  const ring = new THREE.Sprite(new THREE.SpriteMaterial({ map: ringTexture(), transparent: true,
    depthTest: false, depthWrite: false, sizeAttenuation: false }));
  ring.renderOrder = 30; ring.visible = false; scene.add(ring);
  let ringPulse = 0;
  // two pooled echo rings ripple out when a joint catches or a part is placed
  const echoMap = echoTexture();
  const echoes = [0, 1].map(() => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: echoMap, transparent: true, opacity: 0,
      depthTest: false, depthWrite: false, sizeAttenuation: false }));
    sp.renderOrder = 30; sp.visible = false; scene.add(sp);
    return { sp, start: 0, live: false, base: 0 };
  });
  let echoNext = 0, echoOnCatch = false;
  function fireEcho(delayMs, point){
    if (reduced || !point) return;
    const e = echoes[echoNext]; echoNext = (echoNext + 1) % echoes.length;
    e.start = performance.now() + delayMs; e.live = true; e.sp.position.copy(point);
    e.base = pxScale(ringPx());
  }

  const MAX_DOTS = 96;
  const dotGeo = new THREE.BufferGeometry();
  dotGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MAX_DOTS * 3), 3));
  dotGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(MAX_DOTS * 3), 3));
  // per-node size (px, before the pixel ratio) and kind (0 = face pin, 1 = end eyelet)
  dotGeo.setAttribute('aSize', new THREE.Float32BufferAttribute(new Float32Array(MAX_DOTS).fill(10), 1));
  dotGeo.setAttribute('kind', new THREE.Float32BufferAttribute(new Float32Array(MAX_DOTS), 1));
  const dotMat = new THREE.PointsMaterial({ size: 1, sizeAttenuation: false,
    map: dotTexture(), vertexColors: true, transparent: true, depthTest: false, depthWrite: false, alphaTest: .2 });
  // the uniform `size` stays the pixel-ratio factor; each node multiplies in its own size,
  // and the fragment samples its half of the atlas. If the patch ever fails to compile,
  // three falls back to the uniform size and the whole (pin-and-eyelet) texture.
  dotMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('uniform float size;', 'uniform float size;\nattribute float aSize;\nattribute float kind;\nvarying float vKind;')
      .replace('gl_PointSize = size;', 'gl_PointSize = size * aSize;\n\tvKind = kind;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_particle_pars_fragment>', '#include <map_particle_pars_fragment>\nvarying float vKind;')
      .replace('#include <map_particle_fragment>', [
        '#ifdef USE_MAP',
        '\tvec2 atlasUv = vec2( vKind * 0.5 + gl_PointCoord.x * 0.5, 1.0 - gl_PointCoord.y );',
        '\tdiffuseColor *= texture2D( map, atlasUv );',
        '#endif',
      ].join('\n'));
  };
  const dots = new THREE.Points(dotGeo, dotMat);
  dots.renderOrder = 29; dots.frustumCulled = false; dots.visible = false; scene.add(dots);
  // while a joint is caught the other pins step back (dimmed) so the caught one is unmistakable
  const DOT_IDLE = new THREE.Color(0xffffff), DOT_HOT = new THREE.Color(0xffe0a0), DOT_CUT = new THREE.Color(0xf7d27a),
    DOT_DIM = new THREE.Color(0x9a948c);
  // the joint ring's sprite size: the drawn ring is 3/4 of it (about 24 px on a desktop)
  const ringPx = () => isTouch() ? 42 : 32;

  // ---------- joint-made feedback: a glue bead pops and a pinch of sawdust shakes off ----------
  function beadTexture(){
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(26, 24, 2, 32, 32, 26);
    grad.addColorStop(0, '#ffffff'); grad.addColorStop(.25, '#fbf0d2'); grad.addColorStop(.75, '#f7e2b0'); grad.addColorStop(1, '#c9a96a');
    g.beginPath(); g.arc(32, 32, 26, 0, Math.PI * 2); g.fillStyle = grad; g.fill();
    g.lineWidth = 2; g.strokeStyle = 'rgba(90,60,25,.55)'; g.stroke();
    g.beginPath(); g.ellipse(24, 22, 7, 4.5, -0.6, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,.9)'; g.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  // timed on the wall clock, not summed frame deltas, so a slow device still shows the bead
  // for its whole life (it may get few frames, but never zero); `probe` freezes the clock
  // at a set age for a deterministic look (api.fxProbe)
  const fx = { start: -1e9, life: .6, point: new THREE.Vector3(), dirs: [], wpp: 0, probe: null };
  fx.bead = new THREE.Sprite(new THREE.SpriteMaterial({ map: beadTexture(), transparent: true,
    depthTest: false, depthWrite: false, sizeAttenuation: false }));
  fx.bead.renderOrder = 31; fx.bead.visible = false; scene.add(fx.bead);
  const MOTES = 6;
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MOTES * 3), 3));
  fx.motes = new THREE.Points(moteGeo, new THREE.PointsMaterial({ color: 0xd9b679, size: 2.5, sizeAttenuation: false,
    map: softDot(), transparent: true, depthTest: false, depthWrite: false }));
  fx.motes.renderOrder = 31; fx.motes.frustumCulled = false; fx.motes.visible = false; scene.add(fx.motes);
  for (let i = 0; i < MOTES; i++) fx.dirs.push({ d: new THREE.Vector3(), dist: 0 });
  fx.play = (point, normal) => {
    fx.start = performance.now(); fx.life = reduced ? .4 : .6;
    fx.point.copy(point);
    fx.wpp = pxScale(1) * camera.position.distanceTo(point);        // world metres per screen px there
    const n = (normal && normal.lengthSq() > 1e-8 ? normal.clone() : new THREE.Vector3(0, 1, 0)).normalize();
    const a = Math.abs(n.y) < .9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = a.cross(n).normalize(), v = n.clone().cross(u);
    for (const m of fx.dirs){
      const th = Math.random() * Math.PI * 2;
      m.d.copy(u).multiplyScalar(Math.cos(th)).addScaledVector(v, Math.sin(th));
      m.dist = 8 + Math.random() * 20;
    }
    fx.bead.position.copy(point);
    fx.bead.visible = true; fx.motes.visible = !reduced;
  };
  // 0 -> 1.25 by 90 ms, settling to 1 by 180 ms (a spring), held to 360 ms, then fading out
  const beadScale = t => t < .09 ? 1.25 * (t / .09) : t < .18 ? 1.25 - .25 * ((t - .09) / .09) : 1;
  function fxFrame(){
    const t = fx.probe != null ? fx.probe / 1000 : (performance.now() - fx.start) / 1000;
    if (t < 0 || t >= fx.life){ fx.bead.visible = false; fx.motes.visible = false; return; }
    fx.bead.visible = true; fx.motes.visible = !reduced && t < .42;
    const px = pxScale(isTouch() ? 12 : 10);
    if (reduced){ fx.bead.scale.setScalar(px); fx.bead.material.opacity = 1; return; }
    fx.bead.scale.setScalar(px * beadScale(t));
    fx.bead.material.opacity = t < .36 ? 1 : Math.max(0, 1 - (t - .36) / .24);
    const k = 1 - Math.pow(1 - Math.min(1, t / .42), 3);          // ease-out
    const p = moteGeo.attributes.position;
    for (let i = 0; i < MOTES; i++){
      const m = fx.dirs[i];
      p.setXYZ(i, fx.point.x + m.d.x * m.dist * k * fx.wpp,
        fx.point.y + (m.d.y * m.dist + 4) * k * fx.wpp, fx.point.z + m.d.z * m.dist * k * fx.wpp);
    }
    p.needsUpdate = true;
    fx.motes.material.opacity = 1 - t / .42;
    fx.motes.material.size = 3.5 * renderer().getPixelRatio();
  }

  // ---------- a refused Place shakes the ghost: 3 px, two cycles, 180 ms ----------
  let shakeT = -1;
  const _right = new THREE.Vector3();

  // ---------- state ----------
  const g = {
    part: null, tpl: null,
    members: null,               // [{ tpl, relPos, relQuat }] — index 0 is the primary (identity)
    innerBonds: [],              // whole-piece move: [{ ai, bi, bead:[x,y,z] in primary frame }]
    move: null,                  // { snap } while carrying an existing part (Cancel restores it)
    reuse: false,                // Move: placing puts it down and disarms; tray/Copy keep it armed
    pose: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
    shown: { pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
    hasPose: false, valid: false, grounded: false,
    pointer: { x: 0, y: 0, has: false },
    dragging: false, parked: false,
    poseMode: 'lay', freeTurn: 0,
    turns: { lap: 0, butt: 0, apex: 0 },   // joint turn per joint type: kept across nodes and placements
    standYaw: 0,                 // radians: a fresh standing ghost shows a broad face to the camera
    noSnap: false,               // Alt held: place freely, no clicking onto nodes
    freeOnly: false,             // a phone's first parked ghost rests free until the next drag
    lastFree: null,              // { x, y, pos } the last free pose (a ray over the sky keeps it)
    snap: null,                  // { rec, index, cands, fitIndex, key, point, normal, cand }
    dirty: true,
    rest: null,                  // { x, y } just placed with the mouse: no ghost until it moves on
    lastEmit: '',
  };
  const REST_PX = 14;

  // ---------- pose solvers ----------
  const _mT = new THREE.Matrix4(), _mG = new THREE.Matrix4();
  const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();
  const _q = new THREE.Quaternion();
  // mate: the ghost node sits on the target node, normals opposed; `deg` turns the ghost
  // about the target normal, measured from the target node's up.
  function solveMate(tn, gn, deg){
    const n = tn.normal, u = _a.copy(tn.up).applyAxisAngle(n, deg * DEG);
    const t3 = _b.crossVectors(n, u);
    _mT.makeBasis(n, u, t3);
    const gx = _c.copy(gn.n).negate();
    const g3 = new THREE.Vector3().crossVectors(gx, gn.u);
    _mG.makeBasis(gx, gn.u, g3).transpose();
    const quat = new THREE.Quaternion().setFromRotationMatrix(_mT.multiply(_mG)).normalize();
    const pos = tn.pos.clone().sub(gn.p.clone().applyQuaternion(quat));
    return { pos, quat };
  }
  // hinge: two end nodes share a point; the ghost leaves it at `deg` from the target's
  // own direction, in the plane that carries its far end lowest (plane turns it about
  // the target's axis in 90° fits).
  function solveHinge(tn, gn, deg, plane){
    const a = tn.normal.clone().negate();                     // into the target, from the joint
    const w = new THREE.Vector3(0, -1, 0).addScaledVector(a, a.y);   // -Y without its a-component
    if (w.lengthSq() < 1e-6) w.set(1, 0, 0).addScaledVector(a, -a.x);
    w.normalize().applyAxisAngle(a, plane * 90 * DEG);
    const d = a.clone().multiplyScalar(Math.cos(deg * DEG)).addScaledVector(w, Math.sin(deg * DEG)).normalize();
    const k = new THREE.Vector3().crossVectors(a, w).normalize();
    const y = new THREE.Vector3().crossVectors(k, d);
    _mT.makeBasis(d, y, k);
    const gx = gn.n.clone().negate();                         // from the ghost's end node into the ghost
    const g3 = new THREE.Vector3().crossVectors(gx, gn.u);
    _mG.makeBasis(gx, gn.u, g3).transpose();
    const quat = new THREE.Quaternion().setFromRotationMatrix(_mT.multiply(_mG)).normalize();
    const pos = tn.pos.clone().sub(gn.p.clone().applyQuaternion(quat));
    return { pos, quat };
  }

  // ---------- clearance: shrunk boxes, so face-to-face contact is not a collision ----------
  const CLEAR = 0.00035;
  const shapeCache = new Map();
  function shrunkCuboid(he){
    const key = he.map(v => Math.round(v * 1e5)).join(':');
    let s = shapeCache.get(key);
    if (!s){ s = new RAPIER.Cuboid(...he.map(v => Math.max(0.0002, v - CLEAR))); shapeCache.set(key, s); }
    return s;
  }
  function memberHE(m){ return g.part.halfExtents(ctx, m.tpl); }
  const _mp = new THREE.Vector3(), _mq = new THREE.Quaternion();
  function eachMember(pose, fn){
    for (const m of g.members){
      _mp.copy(m.relPos).applyQuaternion(pose.quat).add(pose.pos);
      _mq.copy(pose.quat).multiply(m.relQuat);
      fn(m, _mp, _mq);
    }
  }
  function lowest(pose){
    let low = Infinity;
    eachMember(pose, (m, p, q) => {
      const he = memberHE(m);
      low = Math.min(low, p.y - ctx.supportExtent(q, he[0], he[1], he[2]));
    });
    return low;
  }
  // the mat is not an obstacle for a joint pose that only grazes it (a hanging leg that is
  // a hair too long, rounding): up to MAT_TOL into the mat still counts as resting on it
  const MAT_TOL = 0.0015;
  function isClear(pose, exclude){
    let hit = false;
    const skip = exclude && exclude.body ? exclude.body.handle : -1;
    const table = ctx.tableBody ? ctx.tableBody.handle : -2;
    if (lowest(pose) < -MAT_TOL) return false;
    const pred = (col) => { const p = col.parent(); return !(p && (p.handle === skip || p.handle === table)); };
    eachMember(pose, (m, p, q) => {
      if (hit) return;
      ctx.world.intersectionsWithShape({ x: p.x, y: p.y, z: p.z }, { x: q.x, y: q.y, z: q.z, w: q.w },
        shrunkCuboid(memberHE(m)), () => { hit = true; return false; },
        undefined, undefined, undefined, undefined, pred);
    });
    return !hit;
  }
  const isGrounded = (low) => low > -MAT_TOL && low < 0.0012;

  // ---------- candidates at a hovered spot ----------
  const turnOf = (c) => g.turns[c.rule.type] || 0;
  function candPose(c, steps = turnOf(c)){
    const rule = c.rule;
    if (rule.solve === 'hinge'){
      let deg = THREE.MathUtils.clamp(rule.defaultDeg + steps * STEP_DEG, rule.minDeg, rule.maxDeg);
      let pose = solveHinge(c.tn, c.gn, deg, c.plane);
      // feet find the floor: within a few degrees of the step, the free end settles onto
      // the mat instead of floating above it or digging in (lengths vary by hand)
      const f = (a) => lowest(solveHinge(c.tn, c.gn, a, c.plane)) - 0.0002;
      let lo = deg - 8, hi = deg + 8, flo = f(lo), fhi = f(hi);
      if (Math.abs(f(deg)) < 0.014 && flo * fhi <= 0){
        for (let i = 0; i < 26; i++){
          const mid = (lo + hi) / 2, fm = f(mid);
          if (fm * flo <= 0){ hi = mid; } else { lo = mid; flo = fm; }
        }
        deg = (lo + hi) / 2;
        pose = solveHinge(c.tn, c.gn, deg, c.plane);
      }
      pose.deg = deg;
      return pose;
    }
    const deg = rule.defaultDeg + steps * STEP_DEG;
    const pose = solveMate(c.tn, c.gn, deg);
    pose.deg = deg;
    return pose;
  }
  function buildCands(rec, index){
    const tnodes = worldNodes(rec);
    const hovered = tnodes[index];
    const spot = [hovered];
    if (hovered.kind === 'face'){                       // the same spot on the other broad face
      const twin = tnodes.find(n => n.kind === 'face' && n.t === hovered.t && n.face === -hovered.face);
      if (twin) spot.push(twin);
    }
    const gnodes = localNodes(g.part, g.members[0].tpl);
    const cands = [];
    for (const tn of spot){
      for (const rule of JOINTS){
        if (rule.target !== tn.kind) continue;
        for (const gn of gnodes){
          if (gn.kind !== rule.ghost || gn.fit == null) continue;
          const planes = rule.solve === 'hinge' ? [0, 1, -1] : [0];
          for (const plane of planes) cands.push({ rec, tn, gn, gi: gnodes.indexOf(gn), rule, plane });
        }
      }
    }
    // Fits are ranked at their natural angle. What counts, most first: it fits (blocked
    // fits sort last), its foot finds the mat, it matches the ghost's Stand mode (lying =
    // a level axis, standing = an upright one), it sits on the face you are pointing at
    // rather than its twin underneath, the joint's own preference, and it faces you.
    // An apex on an end that points straight up or down is a poor default: a plank on a
    // post wants a butt joint.
    const camDir = toCamera(hovered.pos).clone();
    const _ax = new THREE.Vector3();
    for (const c of cands){
      const pose = candPose(c, 0), low = lowest(pose);
      c.valid = isClear(pose, rec); c.grounded = isGrounded(low);
      const ay = Math.abs(_ax.set(1, 0, 0).applyQuaternion(pose.quat).y);
      const modeFit = g.poseMode === 'stand' ? (ay > 0.9 ? 12 : 0)
        : g.poseMode === 'lean' ? (ay > 0.3 && ay < 0.8 ? 8 : 0)
        : (ay < 0.2 ? 12 : 0);
      c.score = (c.valid ? 100 : 0) + (c.grounded ? 20 : 0) + (low > -MAT_TOL ? 5 : 0) + c.rule.prefer
        + modeFit
        + (c.tn === hovered ? 6 : 0)
        + (c.tn.normal.dot(camDir) > 0.05 ? 3 : 0)
        - (c.rule.solve === 'hinge' && Math.abs(c.tn.normal.y) > 0.9 ? 10 : 0)
        - c.gn.fit * 0.5 - Math.abs(c.plane) * 0.75;
    }
    cands.sort((a, b) => b.score - a.score);
    return cands;
  }

  // ---------- which node is the pointer on? ----------
  const _sp = { x: 0, y: 0 }, _sc = { x: 0, y: 0 };
  function sticksNear(px, py, slack){
    const out = [];
    for (const s of ctx.sticks){
      if (s.cured || !projectPx(s.currPos, _sc)) continue;
      _a.set(1, 0, 0).applyQuaternion(s.currQuat).multiplyScalar(s.len / 2).add(s.currPos);
      if (!projectPx(_a, _sp)) continue;
      const halfPx = Math.hypot(_sp.x - _sc.x, _sp.y - _sc.y);
      const d = Math.hypot(px - _sc.x, py - _sc.y);
      if (d < halfPx + slack) out.push({ rec: s, d: Math.max(0, d - halfPx) });
    }
    out.sort((a, b) => a.d - b.d);
    return out;
  }
  // The nearest dot wins. Where another stick's dots crowd in, the catch radius shrinks
  // to half the gap to that stick's nearest dot (never under 10 px), so a near miss over
  // a pile never grabs the neighbouring stick; a lone stick keeps the full 18 / 28 px.
  function nearestNode(px, py){
    const R = snapPx();
    const pts = [];
    for (const { rec } of sticksNear(px, py, R * 2 + 8)){
      for (const n of worldNodes(rec)){
        const s = { x: 0, y: 0 };
        if (!projectPx(n.pos, s)) continue;
        pts.push({ rec, n, x: s.x, y: s.y, d: Math.hypot(px - s.x, py - s.y) });
      }
    }
    let best = null;
    for (const p of pts){
      if (p.d > R) continue;
      let nn = Infinity;
      for (const o of pts){
        if (o.rec === p.rec) continue;
        const dd = Math.hypot(o.x - p.x, o.y - p.y);
        if (dd < nn) nn = dd;
      }
      if (p.d > Math.min(R, Math.max(10, nn * 0.5))) continue;
      // prefer the face toward you
      const facing = p.n.kind === 'face' ? p.n.normal.dot(toCamera(p.n.pos)) : 0;
      const score = p.d - facing * 2;
      if (!best || score < best.score) best = { rec: p.rec, index: p.n.index, node: p.n, d: p.d, score };
    }
    return best;
  }

  // ---------- free placement (away from any node) ----------
  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
  const _cands = [];
  function surfaceAt(px, py, out){
    ndc.set((px / innerWidth) * 2 - 1, -(py / innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    _cands.length = 0;
    for (const m of ctx.stickMeshes) _cands.push(m);
    for (const m of ctx.ragdollMeshes) _cands.push(m);
    _cands.push(ctx.tableMesh);
    const hits = raycaster.intersectObjects(_cands, false);
    if (hits.length){ out.copy(hits[0].point); return hits[0].object === ctx.tableMesh ? 'table' : 'part'; }
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    return raycaster.ray.intersectPlane(plane, out) ? 'table' : null;
  }
  const LEAN_DEG = 30;
  function freeQuat(out){
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.freeTurn * STEP_DEG * DEG);
    if (g.members.length > 1 || g.baseQuat){                // a carried piece keeps its own attitude
      return out.copy(yaw).multiply(g.baseQuat || _q.identity());
    }
    if (!g.part.stick || g.poseMode === 'lay') return out.copy(yaw);
    const tilt = g.poseMode === 'stand' ? 90 : 90 - LEAN_DEG;
    if (g.poseMode === 'stand' && g.standYaw)
      out.setFromAxisAngle(new THREE.Vector3(0, 1, 0), g.freeTurn * STEP_DEG * DEG + g.standYaw);
    else out.copy(yaw);
    return out.multiply(_q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), tilt * DEG));
  }
  const _free = new THREE.Vector3();
  function solveFree(px, py){
    const where = surfaceAt(px, py, _free);
    if (!where) return null;
    // just above the build the ray skims over it and lands far back on the table: a
    // small pointer move never makes the ghost leap across the table
    const lf = g.lastFree;
    if (lf && _free.distanceTo(lf.pos) > 0.08 && Math.hypot(px - lf.x, py - lf.y) < 40) _free.copy(lf.pos);
    else g.lastFree = { x: px, y: py, pos: _free.clone() };
    if (ctx.MAT){                             // free parts stay on (or just off) the cutting mat
      const M = ctx.MAT, m = 0.04;
      _free.x = THREE.MathUtils.clamp(_free.x, M.x0 - m, M.x1 + m);
      _free.z = THREE.MathUtils.clamp(_free.z, M.z0 - m, M.z1 + m);
    }
    const pos = _free.clone(), quat = freeQuat(new THREE.Quaternion());
    if (!g.part.stick){ pos.y = 0; return { pos, quat }; }   // the doll stands on the table
    if (where === 'table' && g.members.length === 1){         // the mat's 1 cm grid as a soft 5 mm grid
      for (const k of ['x', 'z']){
        const r = Math.round(pos[k] / 0.005) * 0.005;
        if (Math.abs(pos[k] - r) < 0.0015) pos[k] = r;
      }
    }
    pos.y = dropY(pos, quat);
    return { pos, quat };
  }
  function dropY(pos, quat){
    if (g.members.length === 1){
      const he = memberHE(g.members[0]);
      return ctx.solveDropY(pos.x, pos.z, quat, he[0], he[1], he[2], null);
    }
    const items = g.members.map(m => {
      const he = memberHE(m);
      return { rec: { halfExtents: new THREE.Vector3(he[0], he[1], he[2]), body: null, cuboid: null },
        relPos: m.relPos, relQuat: m.relQuat };
    });
    return ctx.solveGroupDropY(pos.x, pos.z, quat, items);
  }

  // ---------- the per-pointer solve ----------
  function solve(){
    g.dirty = false;
    if (!g.part || !g.pointer.has || g.rest){ g.hasPose = false; g.snap = null; return; }
    const { x, y } = g.pointer;
    const nodesOk = ctx.buildMode && g.part.stick && !g.noSnap && !g.freeOnly;
    const hit = nodesOk ? nearestNode(x, y) : null;
    if (hit){
      const key = `${hit.rec.id}:${hit.index}`;
      const sameSpot = g.snap && g.snap.key === key && g.snap.rec === hit.rec;
      if (!sameSpot){
        const cands = buildCands(hit.rec, hit.index);
        if (cands.length){
          g.snap = { rec: hit.rec, index: hit.index, key, cands, fitIndex: 0 };
          ringPulse = reduced ? 0 : 1; echoOnCatch = true;
          if (ctx.tick) ctx.tick();
        } else g.snap = null;
      }
      if (g.snap){
        const c = g.snap.cands[g.snap.fitIndex % g.snap.cands.length];
        const pose = candPose(c);
        g.snap.cand = c; g.snap.point = c.tn.pos.clone(); g.snap.normal = c.tn.normal.clone();
        g.snap.deg = pose.deg;
        g.pose.pos.copy(pose.pos); g.pose.quat.copy(pose.quat);
        g.valid = isClear(g.pose, c.rec);
        g.grounded = isGrounded(lowest(g.pose));
        g.hasPose = true;
        return;
      }
    }
    g.snap = null;
    const free = solveFree(x, y);
    if (!free){ g.hasPose = false; return; }
    g.pose.pos.copy(free.pos); g.pose.quat.copy(free.quat);
    g.valid = !g.part.stick || isClear(g.pose, null);
    g.grounded = true;
    g.hasPose = true;
  }

  // ---------- arming ----------
  function setMembers(tpl, members){
    g.members = members || [{ tpl, relPos: new THREE.Vector3(), relQuat: new THREE.Quaternion() }];
    for (const m of ghostMeshes) m.visible = false;
    g.members.forEach((m, i) => {
      let mesh = ghostMeshes[i];
      if (!mesh){
        mesh = new THREE.Mesh(undefined, matOk); mesh.renderOrder = 3; ghostRoot.add(mesh); ghostMeshes[i] = mesh;
        if (i < MAX_SHELLS){
          const shell = new THREE.Mesh(undefined, shellOk); shell.renderOrder = 2; mesh.add(shell); mesh.userData.shell = shell;
          const edge = new THREE.Mesh(undefined, edgeMat); edge.renderOrder = 1; mesh.add(edge); mesh.userData.edge = edge;
        }
      }
      mesh.geometry = g.part.ghostGeometry(ctx, m.tpl);
      const shell = mesh.userData.shell, edge = mesh.userData.edge;
      if (shell){
        shell.geometry = mesh.geometry; edge.geometry = mesh.geometry;
        if (g.part.stick){ shell.scale.set(...RIM_STICK); edge.scale.set(...EDGE_STICK); }
        else { shell.scale.setScalar(1.07); edge.scale.setScalar(1.12); }
      }
      mesh.position.copy(m.relPos); mesh.quaternion.copy(m.relQuat);
      mesh.visible = true;
    });
  }
  function arm(kind, opts = {}){
    const part = partByKind(kind);
    if (!part) return false;
    if (g.move) cancelMove();
    g.part = part;
    g.tpl = opts.tpl || part.template(ctx, opts.from || null);
    g.reuse = !opts.move;
    g.baseQuat = opts.baseQuat || null;
    g.innerBonds = opts.innerBonds || [];
    g.move = opts.move || null;
    if (opts.poseMode) g.poseMode = opts.poseMode;
    if (opts.freeTurn != null) g.freeTurn = opts.freeTurn;
    g.standYaw = opts.move ? 0 : cameraFacingYaw();
    setMembers(g.tpl, opts.members);
    g.snap = null; g.parked = false; g.dragging = false; g.freeOnly = false; g.lastFree = null;
    g.shownFresh = true; g.rest = null;
    g.dirty = true;
    if (opts.pointer) setPointer(opts.pointer.x, opts.pointer.y);
    emit();
    return true;
  }
  function disarm(){
    if (g.move) cancelMove();
    g.part = null; g.tpl = null; g.members = null; g.snap = null; g.hasPose = false;
    g.parked = false; g.dragging = false; g.baseQuat = null; g.rest = null;
    ghostRoot.visible = false; ring.visible = false; dots.visible = false; shakeT = -1;
    emit();
  }
  function cancelMove(){
    const snap = g.move.snap; g.move = null;
    try { ctx.loadScene(snap, { history: true }); } catch (_) {}
  }

  // a standing post turns a broad face to the camera, so rails lap along the row you see
  function cameraFacingYaw(){
    const d = new THREE.Vector3().subVectors(camera.position, ctx.controls ? ctx.controls.target : new THREE.Vector3());
    if (Math.hypot(d.x, d.z) < 1e-6) return 0;
    const step = STEP_DEG * DEG;
    return Math.round(Math.atan2(d.z, -d.x) / step) * step;
  }
  function setPointer(x, y){
    if (g.rest && Math.hypot(x - g.rest.x, y - g.rest.y) > REST_PX) g.rest = null;
    g.pointer.x = x; g.pointer.y = y; g.pointer.has = true; g.dirty = true; g.freeOnly = false;
  }
  function setNoSnap(on){
    on = !!on;
    if (on === g.noSnap) return;
    g.noSnap = on; g.dirty = true;
  }
  // Phone: park the first ghost as a free part on the nearest clear patch of mat (never
  // clicked onto the starter pile, never blocked), searching outward from (cx, cy) and
  // staying between minY and maxY on screen.
  function parkFree(cx, cy, minY, maxY){
    if (!g.part) return false;
    const R = snapPx() + 6, step = 22;
    const spots = [];
    for (let dy = -10; dy <= 10; dy++) for (let dx = -10; dx <= 10; dx++){
      const x = cx + dx * step, y = cy + dy * step;
      if (x < 24 || x > innerWidth - 24 || y < minY || y > maxY) continue;
      spots.push({ x, y, d: Math.hypot(dx, dy * 1.3) + (dy < 0 ? 0.6 : 0) });   // nearer you first
    }
    spots.sort((a, b) => a.d - b.d);
    g.lastFree = null;
    for (const s of spots){
      g.lastFree = null;
      const free = solveFree(s.x, s.y);
      if (!free || free.pos.y > 0.02) continue;              // on the mat, not on top of the pile
      const M = ctx.MAT;
      if (M && (free.pos.x < M.x0 + 0.04 || free.pos.x > M.x1 - 0.04 || free.pos.z < M.z0 + 0.03 || free.pos.z > M.z1 - 0.03)) continue;
      g.pose.pos.copy(free.pos); g.pose.quat.copy(free.quat);
      if (g.part.stick && !isClear(g.pose, null)) continue;
      // keep clear of dots, so the first touch does not click it onto a stick
      let crowded = false;
      for (const { rec } of sticksNear(s.x, s.y, R + 40)){
        for (const n of worldNodes(rec)){
          if (projectPx(n.pos, _sp) && Math.hypot(_sp.x - s.x, _sp.y - s.y) < R + 30){ crowded = true; break; }
        }
        if (crowded) break;
      }
      if (crowded) continue;
      g.pointer.x = s.x; g.pointer.y = s.y; g.pointer.has = true;
      g.freeOnly = true; g.snap = null; g.dirty = true; g.parked = true;
      g.lastFree = null;
      emit();
      return true;
    }
    g.lastFree = null;
    return false;
  }
  // the aim a touch may need to put back: a two-finger gesture never moves a parked ghost
  function aimState(){
    return { pointer: { ...g.pointer }, parked: g.parked, snap: g.snap, turns: { ...g.turns },
      freeTurn: g.freeTurn, freeOnly: g.freeOnly, hasPose: g.hasPose, valid: g.valid, grounded: g.grounded,
      pos: g.pose.pos.clone(), quat: g.pose.quat.clone(), part: g.part };
  }
  function restoreAim(a){
    if (!a || a.part !== g.part) return false;
    Object.assign(g.pointer, a.pointer);
    g.parked = a.parked; g.snap = a.snap; g.turns = { ...a.turns }; g.freeTurn = a.freeTurn;
    g.freeOnly = a.freeOnly; g.hasPose = a.hasPose; g.valid = a.valid; g.grounded = a.grounded;
    g.pose.pos.copy(a.pos); g.pose.quat.copy(a.quat);
    if (g.snap && !ctx.sticks.includes(g.snap.rec)) g.snap = null;
    g.dirty = !g.snap && g.pointer.has && !g.parked;
    emit();
    return true;
  }
  // the table was swapped under the ghost (undo / redo): forget the old joint, keep the part
  function sceneChanged(){
    if (!g.part) return;
    g.snap = null; g.dirty = true;
  }
  function clearPointer(){ g.pointer.has = false; g.dirty = true; }

  // ---------- turn / fit / stand ----------
  function turn(steps = 1){
    if (!g.part) return false;
    if (g.snap){
      const t = g.snap.cand ? g.snap.cand.rule.type : g.snap.cands[g.snap.fitIndex % g.snap.cands.length].rule.type;
      g.turns[t] = (g.turns[t] || 0) + steps;
      if (g.snap.cand && g.snap.cand.rule.solve === 'mate') g.turns[t] = ((g.turns[t] % 24) + 24) % 24;
    }
    else g.freeTurn = ((g.freeTurn + steps) % 24 + 24) % 24;
    g.dirty = true; if (ctx.tick) ctx.tick(); emit();
    return true;
  }
  // Flip: the same joint turned half way round (a beam pointing the other way). An apex
  // opens within its own range instead, so it has no flip.
  function flip(){
    if (!g.part) return false;
    if (g.snap && g.snap.cand && g.snap.cand.rule.solve === 'hinge'){ if (ctx.deny) ctx.deny(); return false; }
    return turn(12);
  }
  function fit(dir = 1){
    if (!g.part || !g.snap) { if (ctx.deny) ctx.deny(); return false; }
    const n = g.snap.cands.length;
    g.snap.fitIndex = ((g.snap.fitIndex + dir) % n + n) % n;
    g.dirty = true; ringPulse = reduced ? 0 : 1; echoOnCatch = true;
    if (ctx.tick) ctx.tick(); emit();
    return true;
  }
  function stand(mode){
    if (!g.part || !g.part.stick) return false;
    const order = g.part.poses;
    if (mode === true) mode = 'stand';
    else if (mode === false) mode = 'lay';
    g.poseMode = order.includes(mode) ? mode : order[(order.indexOf(g.poseMode) + 1) % order.length];
    g.baseQuat = null;
    g.dirty = true; emit();
    return g.poseMode;
  }

  // ---------- placement ----------
  const jitter = (s) => (Math.random() - 0.5) * 2 * s;
  function jitteredPose(){
    const pos = g.pose.pos.clone(), quat = g.pose.quat.clone();
    if (!g.part.stick) return { pos, quat };
    const rot = jitter(0.5 * DEG), slide = 0.0003;
    if (g.snap){
      const c = g.snap.cand, P = g.snap.point;
      const axis = c.rule.solve === 'hinge'
        ? new THREE.Vector3(1, 0, 0).applyQuaternion(quat)       // apex: twist about its own axis
        : g.snap.normal.clone();                                  // lap/butt: turn in the joint plane
      const dq = new THREE.Quaternion().setFromAxisAngle(axis, rot);
      pos.sub(P).applyQuaternion(dq).add(P); quat.premultiply(dq);
      const t1 = new THREE.Vector3().crossVectors(axis, Math.abs(axis.y) < .9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
      if (c.rule.solve === 'hinge') pos.addScaledVector(new THREE.Vector3(0, 0, 1).applyQuaternion(quat), jitter(slide));
      else {
        const t2 = new THREE.Vector3().crossVectors(axis, t1);
        pos.addScaledVector(t1, jitter(slide)).addScaledVector(t2, jitter(slide));
      }
      return { pos, quat };
    }
    const dq = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
    quat.premultiply(dq);
    pos.x += jitter(slide); pos.z += jitter(slide);
    pos.y = dropY(pos, quat);
    return { pos, quat };
  }

  // touching AT A NODE: one part's node lies on (within 1.2 mm of) the other's box
  const _inv = new THREE.Quaternion(), _l = new THREE.Vector3();
  function nodeTouch(a, b){
    for (const [p, q] of [[a, b], [b, a]]){
      const he = q.halfExtents;
      _inv.copy(q.currQuat).invert();
      for (const n of worldNodes(p)){
        _l.copy(n.pos).sub(q.currPos).applyQuaternion(_inv);
        const dx = Math.max(0, Math.abs(_l.x) - he.x), dy = Math.max(0, Math.abs(_l.y) - he.y),
              dz = Math.max(0, Math.abs(_l.z) - he.z);
        if (Math.hypot(dx, dy, dz) < 0.0012) return n.pos.clone();
      }
    }
    return null;
  }
  // touching ANYWHERE: the two boxes' real surface gap is under 1.2 mm (the Glue button)
  function surfaceTouch(a, b){
    if (!a.cuboid || !b.cuboid) return null;
    const pa = a.currPos, qa = a.currQuat, pb = b.currPos, qb = b.currQuat;
    let c = null;
    try {
      c = a.cuboid.contactShape({ x: pa.x, y: pa.y, z: pa.z }, { x: qa.x, y: qa.y, z: qa.z, w: qa.w },
        b.cuboid, { x: pb.x, y: pb.y, z: pb.z }, { x: qb.x, y: qb.y, z: qb.z, w: qb.w }, 0.0012);
    } catch (_) { return null; }
    if (!c || c.distance > 0.0012) return null;
    return new THREE.Vector3(c.point1.x, c.point1.y, c.point1.z).add(new THREE.Vector3(c.point2.x, c.point2.y, c.point2.z)).multiplyScalar(0.5);
  }
  function autoBond(rec, skip){
    let n = 0;
    for (const s of ctx.sticks){
      if (s === rec || skip.has(s) || s.cured) continue;
      if (s.currPos.distanceTo(rec.currPos) > (s.len + rec.len) / 2 + 0.01) continue;
      if (!ctx.inContact(rec, s)) continue;
      const at = nodeTouch(rec, s);
      if (at && ctx.bondSticks(s, rec, at)) n++;
    }
    return n;
  }

  function place(){
    if (!g.part) return null;
    if (g.dirty) solve();
    if (!g.hasPose || !g.valid || (g.part.stick && !ctx.buildMode) || (!g.part.runOk && !ctx.buildMode)){
      if (ctx.deny) ctx.deny();
      flashBlocked();
      if (g.hasPose && !g.valid && ctx.buildMode){
        if (!reduced) shakeT = 0;
        if (ctx.onPlaceBlocked) ctx.onPlaceBlocked();
      }
      return null;
    }
    const snapScene = ctx.buildMode ? (g.move ? g.move.snap : ctx.snapshotScene()) : null;
    const pose = jitteredPose();
    const recs = [];
    eachMember(pose, (m, p, q) => {
      const rec = g.part.spawn(ctx, { pos: p.clone(), quat: q.clone() }, m.tpl);
      recs.push(rec);
    });
    if (recs.some(r => !r)){ if (ctx.deny) ctx.deny(); return null; }
    let bonds = 0;
    if (g.part.stick){
      for (const b of g.innerBonds){
        const at = V(b.bead).applyQuaternion(pose.quat).add(pose.pos);
        if (ctx.bondSticks(recs[b.ai], recs[b.bi], at)) bonds++;
      }
      const own = new Set(recs);
      if (g.snap && ctx.sticks.includes(g.snap.rec)){
        if (ctx.bondSticks(g.snap.rec, recs[0], g.snap.point)) bonds++;
        own.add(g.snap.rec);
        for (const r of recs) bonds += autoBond(r, own);
      } else for (const r of recs) bonds += autoBond(r, own);
    }
    if (snapScene) ctx.pushUndoSnapshot(snapScene);
    ctx.clack(0.7, recs[0].len);
    if (ctx.metrics) ctx.metrics.onPlace();
    const placed = recs[0];
    const joint = g.snap ? g.snap.cand.rule.type : null;
    window.__leanto.lastPlacement = { id: placed.id || null, joint, bonds, kind: g.part.kind };
    ringPulse = reduced ? 0 : 1.4;
    if (g.snap && g.snap.point){
      fireEcho(0, g.snap.point); fireEcho(90, g.snap.point);
      if (joint && bonds > 0) fx.play(g.snap.point, g.snap.normal);
    }
    if (g.move){ g.move = null; }
    if (!g.reuse){ disarm(); }
    else {
      g.snap = null; g.dirty = true; g.parked = false;
      if (isTouch()) clearPointer();       // phone: the next ghost waits for the next touch
      // mouse: the next ghost waits until the pointer moves on, so it never re-catches the
      // joint the new part now fills and turns the moment of success into a red "in the way"
      else if (g.pointer.has) g.rest = { x: g.pointer.x, y: g.pointer.y };
    }
    if (ctx.onPlaced) ctx.onPlaced({ joint: bonds > 0 ? joint : null, kind: window.__leanto.lastPlacement.kind, moved: !g.reuse });
    emit();
    return placed;
  }
  let blockedFlash = 0;
  function flashBlocked(){ blockedFlash = 0.35; }

  // ---------- Move / Copy from a placed part ----------
  function attitudeOf(rec){
    const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat);
    const tilt = Math.acos(Math.min(1, Math.abs(ax.y))) / DEG;         // 0 = upright
    const mode = tilt < 8 ? 'stand' : Math.abs(tilt - LEAN_DEG) < 8 ? 'lean' : 'lay';
    return mode;
  }
  function pickUp(rec, whole){
    if (!ctx.buildMode || !rec || rec.cured || rec.articulated) return false;
    const snap = ctx.snapshotScene();
    const group = whole ? ctx.assemblyOf(rec) : [rec];
    const inv = rec.currQuat.clone().invert();
    const members = group.map(m => ({
      tpl: { len: m.len, ends: m.ends.slice(), tint: '#' + m.tint.getHexString(), rough: m.rough },
      relPos: m.currPos.clone().sub(rec.currPos).applyQuaternion(inv),
      relQuat: inv.clone().multiply(m.currQuat),
    }));
    const innerBonds = [];
    if (whole){
      for (const j of ctx.joints){
        const ai = group.indexOf(j.a), bi = group.indexOf(j.b);
        if (ai < 0 || bi < 0) continue;
        const w = j.bead.getWorldPosition(new THREE.Vector3()).sub(rec.currPos).applyQuaternion(inv);
        innerBonds.push({ ai, bi, bead: [w.x, w.y, w.z] });
      }
    }
    // the carried piece keeps its attitude; yaw turns in 15° steps from there
    let baseQuat = null, poseMode = 'lay';
    if (whole && group.length > 1) baseQuat = rec.currQuat.clone();
    else {
      poseMode = attitudeOf(rec);
      if (poseMode === 'lay' && Math.abs(new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat).y) > 0.1)
        baseQuat = rec.currQuat.clone();
    }
    let freeTurn = 0;
    if (!baseQuat){
      const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat);
      const yaw = poseMode === 'lay' ? Math.atan2(-ax.z, ax.x)
        : Math.atan2(new THREE.Vector3(0, 0, 1).applyQuaternion(rec.currQuat).x, new THREE.Vector3(0, 0, 1).applyQuaternion(rec.currQuat).z);
      freeTurn = ((Math.round(yaw / (STEP_DEG * DEG)) % 24) + 24) % 24;
    }
    // lift it off the table: its bonds go with it (Cancel restores everything exactly)
    for (const m of group) ctx.removeStick(m);
    ctx.refreshQueries();
    const sp = { x: 0, y: 0 };
    projectPx(rec.currPos, sp);
    arm(partOfRec(rec).kind, { tpl: members[0].tpl, members, innerBonds, move: { snap }, baseQuat,
      poseMode, freeTurn, pointer: { x: sp.x, y: sp.y } });
    g.parked = isTouch();
    return true;
  }
  function copyOf(rec){
    if (!rec || rec.articulated) return false;
    const part = partOfRec(rec);
    if (!part) return false;
    return arm(part.kind, { tpl: part.template(ctx, rec), poseMode: attitudeOf(rec) });
  }

  // ---------- attach-by-index (scripting / tests) ----------
  function attachTo(rec, nodeIndex, opts = {}){
    if (!g.part || !rec) return false;
    const n = worldNodes(rec)[nodeIndex];
    if (!n) return false;
    const sp = { x: 0, y: 0 };
    if (!projectPx(n.pos, sp)) return false;
    g.pointer.x = sp.x; g.pointer.y = sp.y; g.pointer.has = true;
    const cands = buildCands(rec, nodeIndex);
    if (!cands.length) return false;
    // put the requested target node's fits first, keeping their score order
    cands.sort((a, b) => (b.tn.index === nodeIndex) - (a.tn.index === nodeIndex));
    g.snap = { rec, index: nodeIndex, key: `${rec.id}:${nodeIndex}`, cands, fitIndex: 0 };
    if (opts.fit != null){
      const want = typeof opts.fit === 'number' ? opts.fit
        : cands.findIndex(c => c.rule.type === opts.fit && c.tn.index === nodeIndex);
      g.snap.fitIndex = Math.max(0, want) % cands.length;
    }
    const c = g.snap.cands[g.snap.fitIndex];
    if (opts.turn != null) g.turns[c.rule.type] = opts.turn;
    const pose = candPose(c);
    g.snap.cand = c; g.snap.point = c.tn.pos.clone(); g.snap.normal = c.tn.normal.clone(); g.snap.deg = pose.deg;
    g.pose.pos.copy(pose.pos); g.pose.quat.copy(pose.quat);
    g.valid = isClear(g.pose, rec); g.grounded = isGrounded(lowest(g.pose));
    g.hasPose = true; g.dirty = false; g.parked = true;
    emit();
    return true;
  }

  // ---------- Cut guide ----------
  const cut = { rec: null, frac: null, snapped: false, ok: false };
  function cutHover(rec, px, py){
    cut.rec = rec; cut.ok = false;
    if (!rec || rec.cured || !ctx.buildMode){ ctx.snipHover(null, null); return false; }
    const a = new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat).multiplyScalar(-rec.len / 2).add(rec.currPos);
    const b = new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat).multiplyScalar(rec.len / 2).add(rec.currPos);
    const sa = { x: 0, y: 0 }, sb = { x: 0, y: 0 };
    if (!projectPx(a, sa) || !projectPx(b, sb)){ ctx.snipHover(null, null); return false; }
    const dx = sb.x - sa.x, dy = sb.y - sa.y, l2 = dx * dx + dy * dy || 1;
    let t = THREE.MathUtils.clamp(((px - sa.x) * dx + (py - sa.y) * dy) / l2, 0, 1);
    const dist = Math.hypot(px - (sa.x + t * dx), py - (sa.y + t * dy));
    const lenPx = Math.sqrt(l2), tol = (isTouch() ? 18 : 11) / lenPx;
    cut.snapped = false;
    let near = null;                                   // the closest mark within reach wins
    for (const f of CUT_FRACTIONS) if (Math.abs(t - f) < tol && (near == null || Math.abs(t - f) < Math.abs(t - near))) near = f;
    if (near != null){ t = near; cut.snapped = true; }
    cut.frac = t;
    // a snapped cut centres the 0.4 mm kerf on the mark, so halves come out equal
    const KERF = 0.0004;
    const lx = cut.snapped ? t * rec.len - KERF / 2 - rec.len / 2 : t * rec.len - rec.len / 2;
    const p = new THREE.Vector3(1, 0, 0).applyQuaternion(rec.currQuat).multiplyScalar(lx).add(rec.currPos);
    ctx.snipHover(rec, p, cut.snapped);
    cut.ok = dist < (isTouch() ? 44 : 30);
    return cut.ok;
  }
  function cutCommit(){
    if (!cut.rec || !cut.ok) return false;
    const ok = ctx.snip();
    cut.rec = null;
    return ok;
  }
  function cutClear(){ cut.rec = null; cut.ok = false; ctx.snipHover(null, null); }
  function cutReady(){ return !!(cut.rec && cut.ok); }

  // ---------- per-frame visuals ----------
  const _ring = new THREE.Vector3();
  function pxScale(px){ return px / innerHeight * 2 * Math.tan(camera.fov * DEG / 2); }
  function frame(dt){
    if (g.part && g.dirty) solve();
    const show = !!g.part && g.hasPose && (g.pointer.has || g.parked);
    ghostRoot.visible = show;
    if (show){
      // a fast critically-damped follow: snaps read as a quick click, never as lag
      const k = g.shownFresh ? 1 : 1 - Math.exp(-dt * 38);
      g.shownFresh = false;
      g.shown.pos.lerp(g.pose.pos, k); g.shown.quat.slerp(g.pose.quat, k);
      ghostRoot.position.copy(g.shown.pos); ghostRoot.quaternion.copy(g.shown.quat);
      blockedFlash = Math.max(0, blockedFlash - dt);
      const bad = !g.valid || blockedFlash > 0 || (!ctx.buildMode && !g.part.runOk);
      matOk.opacity = isTouch() ? .8 : .72;
      for (const m of ghostMeshes){
        m.material = bad ? matBad : matOk;
        if (m.userData.shell) m.userData.shell.material = bad ? shellBad : shellOk;
      }
      if (shakeT >= 0){
        shakeT += dt;
        if (shakeT >= .18) shakeT = -1;
        else {
          _right.set(1, 0, 0).applyQuaternion(camera.quaternion);
          const amp = pxScale(3) * camera.position.distanceTo(g.shown.pos);
          ghostRoot.position.addScaledVector(_right, amp * Math.sin(shakeT * Math.PI * 2 * 2 / .18) * (1 - shakeT / .18));
        }
      }
    } else { g.shownFresh = true; shakeT = -1; }

    // ring on the joint
    if (show && g.snap){
      ringPulse = Math.max(0, ringPulse - dt * 6);
      ring.visible = true; ring.position.copy(g.snap.point);
      ring.scale.setScalar(pxScale(ringPx() * (1 + ringPulse * 0.6)));
      ring.material.color.setHex(g.valid ? 0xffffff : 0xb89a9a);
      if (echoOnCatch){ echoOnCatch = false; fireEcho(0, g.snap.point); }
    } else { ring.visible = false; echoOnCatch = false; }
    // echo rings: 1 -> 2.1x the ring, fading .5 -> 0 over 320 ms (ease-out cubic)
    const now = performance.now();
    for (const e of echoes){
      if (!e.live) continue;
      const t = (now - e.start) / 320;
      if (t < 0){ e.sp.visible = false; continue; }
      if (t >= 1){ e.live = false; e.sp.visible = false; continue; }
      const k = 1 - Math.pow(1 - t, 3);
      e.sp.visible = true; e.sp.scale.setScalar(e.base * (1 + 1.1 * k)); e.sp.material.opacity = .5 * (1 - k);
    }
    fxFrame();

    // node dots on the sticks near the pointer (and the cut marks while cutting)
    const pos = dotGeo.attributes.position, col = dotGeo.attributes.color;
    const kinds = dotGeo.attributes.kind, sizeAt = dotGeo.attributes.aSize;
    let n = 0, kindMoved = false;
    const pr = renderer().getPixelRatio();
    const base = isTouch() ? 12 : 10;
    const hotAt = [];                          // the indices that swell (the caught node)
    if (cut.rec && ctx.sticks.includes(cut.rec)){
      for (const f of CUT_FRACTIONS){
        _ring.set(1, 0, 0).applyQuaternion(cut.rec.currQuat).multiplyScalar((f - 0.5) * cut.rec.len).add(cut.rec.currPos);
        _ring.addScaledVector(toCamera(_ring).clone(), 0.0012);
        pos.setXYZ(n, _ring.x, _ring.y, _ring.z);
        const hot = cut.snapped && Math.abs(cut.frac - f) < 1e-6;
        const c = hot ? DOT_HOT : DOT_CUT;
        col.setXYZ(n, c.r, c.g, c.b);
        if (kinds.getX(n) !== 0){ kinds.setX(n, 0); kindMoved = true; }
        if (hot) hotAt.push(n);
        n++;
      }
    } else if (show && g.part.stick && ctx.buildMode){
      // dots on the stick nearest the pointer (a few on desktop) and the one it is clicked onto
      const near = sticksNear(g.pointer.x, g.pointer.y, isTouch() ? 90 : 120).slice(0, isTouch() ? 1 : 3).map(o => o.rec);
      if (g.snap && !near.includes(g.snap.rec)) near.push(g.snap.rec);
      for (const rec of near){
        const ns = worldNodes(rec);
        const cam = toCamera(rec.currPos).clone();
        const top = ns[0].normal.dot(cam) >= 0 ? 1 : -1;
        for (const nd of ns){
          if (nd.kind === 'face' && nd.face !== top) continue;
          if (n >= MAX_DOTS) break;
          const hot = g.snap && g.snap.rec === rec && (g.snap.cand.tn.index === nd.index ||
            (nd.kind === 'face' && g.snap.cand.tn.kind === 'face' && g.snap.cand.tn.t === nd.t));
          pos.setXYZ(n, nd.pos.x, nd.pos.y, nd.pos.z);
          const c = hot ? DOT_HOT : g.snap ? DOT_DIM : DOT_IDLE;
          col.setXYZ(n, c.r, c.g, c.b);
          const kd = nd.kind === 'end' ? 1 : 0;
          if (kinds.getX(n) !== kd){ kinds.setX(n, kd); kindMoved = true; }
          if (hot) hotAt.push(n);
          n++;
        }
      }
    }
    dotGeo.setDrawRange(0, n);
    pos.needsUpdate = true; col.needsUpdate = true;
    if (kindMoved) kinds.needsUpdate = true;
    // a caught node swells 35%, easing at 18/s; the attribute uploads only when one moved
    const ease = reduced ? 1 : 1 - Math.exp(-dt * 18);
    let sizeMoved = false, h = 0;
    for (let i = 0; i < n; i++){
      const isHot = h < hotAt.length && hotAt[h] === i; if (isHot) h++;
      const target = isHot ? base * 1.35 : base, cur = sizeAt.getX(i);
      if (Math.abs(target - cur) > .01){ sizeAt.setX(i, cur + (target - cur) * ease); sizeMoved = true; }
    }
    if (sizeMoved) sizeAt.needsUpdate = true;
    dots.material.size = pr;
    dots.visible = n > 0;
    emit();
  }
  const renderer = () => ctx.renderer;

  // ---------- state out ----------
  function state(){
    const c = g.snap && g.snap.cand;
    return {
      armed: g.part ? g.part.kind : null,
      moving: !!g.move,
      pose: g.hasPose ? { pos: g.pose.pos.toArray().map(v => +v.toFixed(5)),
                          quat: g.pose.quat.toArray().map(v => +v.toFixed(5)) } : null,
      valid: !!(g.part && g.hasPose && g.valid),
      grounded: !!g.grounded,
      node: c ? { stickId: c.rec.id, nodeIndex: c.tn.index, ghostNode: c.gi } : null,
      joint: c ? c.rule.type : null,
      angle: c && g.snap.deg != null ? +g.snap.deg.toFixed(2) : null,
      fitIndex: g.snap ? g.snap.fitIndex : null,
      fits: g.snap ? g.snap.cands.length : 0,
      turn: g.snap && g.snap.cand ? turnOf(g.snap.cand) : g.freeTurn,
      free: g.noSnap,
      stand: g.part && g.part.stick ? g.poseMode : null,
      parked: g.parked,
      len: g.tpl && g.tpl.len ? +g.tpl.len.toFixed(5) : null,
      members: g.members ? g.members.length : 0,
    };
  }
  function emit(){
    const s = state();
    const key = `${s.armed}|${s.joint}|${s.valid}|${s.parked}|${s.stand}|${s.fitIndex}|${!!s.pose}|${s.moving}|${s.free}|${s.angle}`;
    if (key === g.lastEmit) return;
    g.lastEmit = key;
    if (ctx.onBuilderChange) ctx.onBuilderChange(s);
  }

  const api = {
    arm, disarm, setPointer, clearPointer, turn, flip, fit, stand, place, pickUp, copyOf, attachTo,
    setNoSnap, parkFree, aimState, restoreAim, sceneChanged, surfaceTouch,
    worldNodes, frame, state, cutHover, cutCommit, cutClear, cutReady,
    // dev hook: freeze the joint-made bead at an age in ms (null lets it run on the clock)
    fxProbe(ms){ fx.probe = ms == null ? null : +ms; return fx.probe; },
    get armed(){ return g.part; }, get moving(){ return !!g.move; },
    get parked(){ return g.parked; }, set parked(v){ g.parked = !!v; emit(); },
    get dragging(){ return g.dragging; }, set dragging(v){ g.dragging = !!v; },
    get pointer(){ return g.pointer; },
    projectPx,
  };
  ctx.builder = api;
  return api;
}
