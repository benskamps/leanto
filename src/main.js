// main.js — boot, input wiring, and the render/physics loop.
// All shared state lives on `ctx`; each module hangs its piece on it.
//
// How you build (2026-12-04): pick a part from the tray, and its ghost follows the
// pointer; near another stick it clicks onto an attach node (builder.js, parts.js).
// Click / ✓ Place puts it down, glued at the joint. A placed part is edited from its
// context bar. The camera never steals a builder gesture: mouse right-drag orbits,
// middle or Shift+right-drag pans, the wheel zooms; on a phone one finger is the
// builder's and two fingers are the camera's.

export async function boot() {
  const THREE = await import('./vendor/three/three.module.min.js');
  const RAPIER_mod = await import('./vendor/rapier/rapier.es.js');
  const RAPIER = RAPIER_mod.default ?? RAPIER_mod;
  await RAPIER.init();

  const { createPhysics } = await import('./physics.js');
  const { createScene }   = await import('./scene.js');
  const { createAudio }   = await import('./audio.js');
  const { createSolver }  = await import('./solver.js');
  const { createSticks }  = await import('./sticks.js');
  const { createRagdolls } = await import('./ragdoll.js');
  const { createGlue }    = await import('./glue.js');
  const { createTools }   = await import('./tools.js');
  const { createSave }    = await import('./save.js');
  const { createCharm }   = await import('./charm.js');
  const { createMetrics } = await import('./metrics.js');
  const { createCamera }  = await import('./camera.js');
  const { createInteraction } = await import('./interaction.js');
  const { createBuilder } = await import('./builder.js');
  const { createWorkbench } = await import('./workbench.js');
  const { partByKind } = await import('./parts.js');

  const loadingEl = document.getElementById('loading');
  const workbenchEl = document.getElementById('workbench');

  const ctx = { THREE, RAPIER, held: null, heldBody: null };
  createPhysics(ctx);
  createScene(ctx);
  createAudio(ctx);
  createSolver(ctx);
  createSticks(ctx);
  createRagdolls(ctx);
  createGlue(ctx);
  createTools(ctx);
  createSave(ctx);
  createCharm(ctx);
  createMetrics(ctx);
  createCamera(ctx);
  createInteraction(ctx);
  const builder = createBuilder(ctx);
  const workbench = createWorkbench(ctx);
  let cottageScene = null;
  const toggleAudio = () => workbench.setMuted(ctx.toggleMute());
  workbench.setMuted(ctx.isMuted());
  const { world, eventQueue, camera, renderer, controls,
          sticks, stickMeshes, ragdolls, ragdollParts, ragdollMeshes,
          FIXED_DT, MAX_SUBSTEPS } = ctx;
  const canvas = renderer.domElement;

  // the camera: right-drag orbits, middle-drag pans, Shift+right-drag pans (OrbitControls'
  // own modifier rule), the wheel zooms. Left-drag on the table also orbits while nothing
  // is armed. Touches never reach OrbitControls: the touch camera below owns them, so one
  // finger can belong to the builder and two to the camera.
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };

  // tiny tween system for the charm layer (bead pop-ins, etc.)
  const tweens = [];
  ctx.addTween = (dur, fn) => tweens.push({ t: 0, dur, fn });

  // survival celebration bookkeeping: snapshot the table at every RUN reveal
  let runWatch = null;                       // { entries:[{rec,p}], elapsed, driftTimer, done }
  const rawSetBuildMode = ctx.setBuildMode;
  ctx.setBuildMode = (on) => {
    if (!on){                                // nothing half-built rides into RUN
      if (cutRec) endCut();
      if (builder.armed && (builder.moving || !builder.armed.runOk)) builder.disarm();
      selectRec(null);
    }
    rawSetBuildMode(on);
    ctx.interaction.setWorld(on ? 'build' : 'run');
    if (!on){
      window.__leanto.maxDrift = 0;
      runWatch = { entries: sticks.map(s => ({ rec: s, p: s.currPos.clone() })),
                   elapsed: 0, driftTimer: 0, done: false,
                   tall: sticks.some(s => s.currPos.y > 0.03), bonded: ctx.joints.length > 0 };
      ctx.metrics.onRunReveal();      // BUILD->RUN: count it + arm survival watch + one-tap rating
    } else { runWatch = null; ctx.metrics.onBuildReturn(); }
    refreshContext();
  };

  // six sticks set out on the cutting mat like a fresh craft kit: a loose fanned
  // bundle and a pair already crossed. Fixed layout, so the first frame (and the card
  // photo) is the same every visit. BUILD is the default mode.
  for (const [x, z, yaw] of [[-0.085,0.030,0.30],[-0.080,0.046,0.22],[-0.074,0.062,0.13],[-0.066,0.079,0.03],
                              [0.070,0.020,-0.62],[0.074,0.026,0.66]])
    ctx.spawnStick(x, 0, z, yaw, { rest:true });

  // ---------- pointer basics ----------
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane(new THREE.Vector3(0,1,0), 0);
  const keys = {};
  const isTouchDevice = () => ctx.interaction.state.device === 'touch';
  function setNdc(e){
    ndc.x = (e.clientX/innerWidth)*2 - 1;
    ndc.y = -(e.clientY/innerHeight)*2 + 1;
  }
  function cursorOnPlane(h, out){
    plane.constant = -h;                    // plane y = h
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray.intersectPlane(plane, out);
  }

  // ---------- selection: outline + glow, and the context bar ----------
  const SELECT_EMISSIVE = 0x241706;
  let selectedRec = null;
  let wholePiece = false;                    // context bar: Move carries the whole glued piece
  const isSelectable = rec => !!rec && (sticks.includes(rec) || ragdollParts.includes(rec));
  function idleEmissive(rec){ return rec && rec === selectedRec ? SELECT_EMISSIVE : 0x000000; }
  const outlineMat = new THREE.LineBasicMaterial({ color:0xffb347, transparent:true, opacity:.95, depthTest:false });
  // a 1 px line alone is lost in a pile, so the selected part also wears an amber rim with a
  // thin dark edge outside it: two back-face hulls, the same language as the placing ghost
  const rimMat = new THREE.MeshBasicMaterial({ color:0xffa93a, side:THREE.BackSide });
  const rimEdgeMat = new THREE.MeshBasicMaterial({ color:0x2e1c0b, side:THREE.BackSide, transparent:true, opacity:.55, depthWrite:false });
  const edgeCache = new Map();
  let outline = null, rims = [];
  function setOutline(rec){
    if (outline){ outline.removeFromParent(); outline = null; }
    for (const r of rims) r.removeFromParent();
    rims = [];
    if (!rec || !rec.mesh) return;
    let eg = edgeCache.get(rec.mesh.geometry.uuid);
    if (!eg){ eg = new THREE.EdgesGeometry(rec.mesh.geometry, 30); edgeCache.set(rec.mesh.geometry.uuid, eg); }
    outline = new THREE.LineSegments(eg, outlineMat);
    outline.renderOrder = 25; outline.raycast = () => {};
    rec.mesh.add(outline);
    const stick = sticks.includes(rec);
    for (const [mat, sStick, sOther, order] of [[rimMat, [1.03, 2.4, 1.45], 1.1, 2], [rimEdgeMat, [1.045, 3.1, 1.7], 1.16, 1]]){
      const hull = new THREE.Mesh(rec.mesh.geometry, mat);
      if (stick) hull.scale.set(...sStick); else hull.scale.setScalar(sOther);
      hull.renderOrder = order; hull.raycast = () => {};
      rec.mesh.add(hull); rims.push(hull);
    }
  }
  function selectRec(rec){
    if (rec && !isSelectable(rec)) rec = null;
    const old = selectedRec; selectedRec = rec;
    if (old !== rec) wholePiece = false;
    if (old && old !== ctx.held && isSelectable(old)) old.mesh.material.emissive.setHex(0x000000);
    if (rec && rec !== ctx.held) rec.mesh.material.emissive.setHex(SELECT_EMISSIVE);
    setOutline(rec && ctx.buildMode ? rec : null);
    ctx.interaction.select(rec ? rec.id : null);
    refreshContext();
  }
  const bondsOf = rec => ctx.joints.filter(j => j.a === rec || j.b === rec);
  function contextSpec(){
    if (cutRec) return isTouchDevice() ? { buttons:['done', 'cutok'], cutReady: builder.cutReady() } : { buttons:['done'] };
    if (!selectedRec || !ctx.buildMode || builder.armed) return null;
    if (selectedRec.articulated) return { buttons:['delete'] };
    const bonded = bondsOf(selectedRec).length > 0;
    const buttons = ['move', 'turn', 'copy', 'cut', 'glue', 'delete'];
    if (bonded) buttons.splice(1, 0, 'whole');
    return { buttons, glueLabel: bonded ? 'Unglue' : 'Glue', whole: wholePiece };
  }
  function refreshContext(){ workbench.showContext(contextSpec()); }
  const _ca = new THREE.Vector3(), _cs = { x:0, y:0 };
  function contextAnchor(){
    const rec = cutRec || selectedRec;
    if (!rec) return null;
    let x = 0, top = Infinity, bottom = -Infinity, left = Infinity, right = -Infinity, n = 0;
    const pts = rec.len ? [-.5, 0, .5] : [0];
    for (const f of pts){
      _ca.set(1, 0, 0).applyQuaternion(rec.mesh.quaternion).multiplyScalar(f * (rec.len || 0)).add(rec.mesh.position);
      if (!builder.projectPx(_ca, _cs)) continue;
      x += _cs.x; n++; top = Math.min(top, _cs.y); bottom = Math.max(bottom, _cs.y);
      left = Math.min(left, _cs.x); right = Math.max(right, _cs.x);
    }
    if (!n) return null;
    return { x: x / n, top: top - 10, bottom: bottom + 10, left: left - 10, right: right + 10 };
  }

  // ---------- the builder hooks: arm / place / cancel ----------
  let lastCanvasPointer = null;              // where the pointer last was over the table
  ctx.onPlaceBlocked = () => workbench.warnBlocked();
  ctx.onPlaced = (p) => workbench.placed(p);
  ctx.onBuilderChange = (s) => {
    ctx.interaction.patch({ armed:s.armed, joint:s.joint, valid:s.valid, parked:s.parked, stand:s.stand, free:s.free, posed:!!s.pose,
      fitIndex:s.fitIndex, fits:s.fits, angle:s.angle,
      tool: s.armed ? 'place' : cutRec ? 'cut' : 'hand' });
    refreshContext();
  };
  function armAt(kind, opts = {}){
    const p = !isTouchDevice() && lastCanvasPointer ? lastCanvasPointer
      : { x: innerWidth / 2, y: innerHeight * 0.52 };
    const ok = builder.arm(kind, { ...opts, pointer: p });
    if (ok && isTouchDevice()) parkOnMat();
    return ok;
  }
  // the phone parks a fresh ghost free on the nearest clear patch of mat, between the
  // hint and the placing bar, never clicked onto the starter pile
  function parkOnMat(){
    const r = id => { const el = document.getElementById(id); if (!el || el.hidden) return null;
      const b = el.getBoundingClientRect(); return b.width ? b : null; };
    const hint = r('context-hint'), bar = r('place-bar'), tray = r('tray');
    const minY = (hint ? hint.bottom : 100) + 40;
    const maxY = Math.min(bar ? bar.top : innerHeight, tray ? tray.top : innerHeight) - 30;
    if (!builder.parkFree(innerWidth / 2, (minY + maxY) / 2, minY, Math.max(minY + 1, maxY)))
      builder.parked = true;
  }
  function pickPart(kind){
    const part = partByKind(kind);
    if (!part) return false;
    if (builder.armed && builder.armed.kind === kind && !builder.moving){ builder.disarm(); return false; }
    if (!ctx.buildMode && !part.runOk){ ctx.deny(); return false; }
    if (cutRec) endCut();
    selectRec(null);
    ctx.metrics.onGrab(null);
    return armAt(kind);
  }
  function placeGhost(){
    const rec = builder.place();
    if (rec && rec.mesh) ctx.metrics.onRelease(rec);
    return rec;
  }
  function cancelPlacing(){ if (builder.armed){ builder.disarm(); return true; } return false; }
  // undo / redo while placing: a pending Move goes back, a fresh tray or Copy ghost stays armed
  function historyStep(redo){
    if (ctx.held) return;
    if (builder.moving) cancelPlacing();
    endCut();
    if (redo) ctx.redo(); else ctx.undo();
    builder.sceneChanged();
    if (selectedRec && !isSelectable(selectedRec)) selectRec(null);
  }

  // ---------- context actions ----------
  let cutRec = null;
  function startCut(rec){
    if (!ctx.buildMode || !rec || rec.articulated || rec.cured){ ctx.deny(); return false; }
    builder.disarm();
    selectRec(null);
    cutRec = rec;
    setOutline(rec);
    ctx.setSnipMode(true);
    ctx.interaction.patch({ tool:'cut' });
    if (isTouchDevice()){                    // the phone starts the guide at the half mark
      const mid = screenOf(rec.currPos);
      if (mid) builder.cutHover(rec, mid[0], mid[1]);
    }
    refreshContext();
    return true;
  }
  function endCut(){
    if (!cutRec) return;
    cutRec = null; builder.cutClear(); ctx.setSnipMode(false); setOutline(selectedRec);
    ctx.interaction.patch({ tool: builder.armed ? 'place' : 'hand' });
    refreshContext();
  }
  function commitCut(x, y){
    if (!cutRec) return false;
    if (x == null ? !builder.cutReady() : !builder.cutHover(cutRec, x, y)) { endCut(); return false; }
    const before = new Set(sticks);
    const ok = builder.cutCommit();
    const pieces = sticks.filter(s => !before.has(s));
    cutRec = null; ctx.setSnipMode(false);
    ctx.interaction.patch({ tool:'hand' });
    if (ok && pieces.length) selectRec(pieces[0]); else selectRec(null);
    return ok;
  }
  function toggleGlue(rec){
    if (!ctx.buildMode || !rec || rec.articulated || rec.cured){ ctx.deny(); return false; }
    const snap = ctx.snapshotScene();
    const mine = bondsOf(rec);
    if (mine.length){
      for (const j of mine) ctx.removeBond(j);
      ctx.pushUndoSnapshot(snap); refreshContext(); return 'off';
    }
    let n = 0;
    for (const s of sticks){                  // only parts that really touch (under 1.2 mm apart)
      if (s === rec || s.cured || !ctx.inContact(rec, s)) continue;
      if (builder.surfaceTouch(rec, s) && ctx.bondSticks(rec, s, null)) n++;   // the bead goes where glue.js puts it
    }
    if (!n){ ctx.deny(); return false; }
    ctx.pushUndoSnapshot(snap); refreshContext(); return 'on';
  }
  function contextAction(name, shift = false){
    const rec = selectedRec;
    switch (name){
      case 'move': {
        if (!rec || rec.articulated) { ctx.deny(); return false; }
        const whole = wholePiece || shift;
        selectRec(null);
        ctx.metrics.onGrab(rec);
        const ok = builder.pickUp(rec, whole);
        if (ok && !isTouchDevice() && lastCanvasPointer) builder.setPointer(lastCanvasPointer.x, lastCanvasPointer.y);
        return ok;
      }
      case 'turn': return turnSelected(shift ? -1 : 1);
      case 'copy': {
        if (!rec || rec.articulated) { ctx.deny(); return false; }
        selectRec(null);
        const ok = builder.copyOf(rec);
        if (ok){
          if (isTouchDevice()) parkOnMat();
          else if (lastCanvasPointer) builder.setPointer(lastCanvasPointer.x, lastCanvasPointer.y);
          else builder.setPointer(innerWidth / 2, innerHeight * 0.52);
        }
        return ok;
      }
      case 'cut': return startCut(rec);
      case 'glue': return toggleGlue(rec);
      case 'whole': wholePiece = !wholePiece; refreshContext(); return wholePiece;
      case 'delete': { const ok = deleteSelected(); if (ok) ctx.clack(); else ctx.deny(); return ok; }
      case 'done': endCut(); return true;
      case 'cutok': return commitCut();
    }
    return false;
  }
  function turnSelected(steps){
    if (!selectedRec || selectedRec.articulated){ ctx.deny(); return false; }
    const ok = keyboardTransform({ axis:new THREE.Vector3(0, 1, 0), angle: steps * 15 * Math.PI / 180 });
    if (ok) ctx.clack(0.3, selectedRec.len); else ctx.deny();
    return ok;
  }

  // ---------- RUN: grab & throw (kept from the hold model; BUILD no longer drags) ----------
  let grabMode = null;
  let heldGroup = null;                       // [{rec, relPos, relQuat}] — held stick + its glued assembly
  const grabOffset = new THREE.Vector3();     // keep the grabbed point under the cursor
  const heldQuat = new THREE.Quaternion();
  const targetPos = new THREE.Vector3();
  const smoothPos = new THREE.Vector3();
  let pendingGrab = null;
  const _heldMeshes = new Set();
  function solveHeldTarget(out){             // RUN drags happen on a free hand plane
    if (!cursorOnPlane(smoothPos.y, out)) return false;
    out.x += grabOffset.x; out.z += grabOffset.z;
    return true;
  }

  const _mq = new THREE.Quaternion();
  const motionSamples = [];                   // recent root targets, used to preserve throw momentum
  const releaseLinear = new THREE.Vector3(), releaseAngular = new THREE.Vector3();
  const _motionDelta = new THREE.Quaternion(), _motionInv = new THREE.Quaternion();
  const _motionTarget = new THREE.Vector3();
  function recordHeldMotion(pos = smoothPos, quat = heldQuat, now = performance.now()){
    if (!ctx.heldBody) return;
    const lastSample = motionSamples[motionSamples.length - 1];
    if (lastSample && lastSample.pos.distanceToSquared(pos) < 1e-10 &&
        Math.abs(lastSample.quat.dot(quat)) > .999999) return;
    motionSamples.push({ t:now, pos:pos.clone(), quat:quat.clone() });
    while (motionSamples.length > 2 && now - motionSamples[0].t > 180) motionSamples.shift();
  }
  function releaseVelocity(commit){
    releaseLinear.set(0, 0, 0); releaseAngular.set(0, 0, 0);
    if (!commit || !motionSamples.length) {
      window.__leanto.lastReleaseMotion = { samples:motionSamples.length, linear:[0,0,0], angular:[0,0,0] };
      return;
    }
    const newest = motionSamples[motionSamples.length - 1];
    let oldest = newest;
    for (let i = motionSamples.length - 2; i >= 0; i--){
      const moved = newest.pos.distanceToSquared(motionSamples[i].pos) > 1e-9 ||
                    Math.abs(newest.quat.dot(motionSamples[i].quat)) < .999999;
      if (moved && newest.t - motionSamples[i].t > 18) { oldest = motionSamples[i]; break; }
    }
    const idleMs = performance.now() - newest.t;
    const dt = Math.max(.016, (newest.t - oldest.t) / 1000);
    if (oldest === newest || idleMs > 140) {
      window.__leanto.lastReleaseMotion = {
        samples:motionSamples.length, linear:[0,0,0], angular:[0,0,0],
        idleMs, history:motionSamples.map(s => ({ t:s.t, pos:s.pos.toArray() })),
      };
      return;
    }
    const handoff = THREE.MathUtils.clamp(1 - idleMs / 160, 0, 1);
    releaseLinear.subVectors(newest.pos, oldest.pos).multiplyScalar(1 / dt);
    releaseLinear.multiplyScalar(handoff);
    if (releaseLinear.length() > 1.8) releaseLinear.setLength(1.8);
    _motionInv.copy(oldest.quat).invert();
    _motionDelta.copy(newest.quat).multiply(_motionInv).normalize();
    if (_motionDelta.w < 0) _motionDelta.set(
      -_motionDelta.x, -_motionDelta.y, -_motionDelta.z, -_motionDelta.w);
    const angle = 2 * Math.acos(THREE.MathUtils.clamp(_motionDelta.w, -1, 1));
    const sinHalf = Math.sqrt(Math.max(0, 1 - _motionDelta.w * _motionDelta.w));
    if (sinHalf > 1e-5 && angle > 1e-5)
      releaseAngular.set(_motionDelta.x, _motionDelta.y, _motionDelta.z)
        .multiplyScalar(angle * handoff / (sinHalf * dt));
    if (releaseAngular.length() > 24) releaseAngular.setLength(24);
    window.__leanto.lastReleaseMotion = {
      samples:motionSamples.length,
      linear:releaseLinear.toArray(),
      angular:releaseAngular.toArray(),
      spanMs:newest.t - oldest.t,
      idleMs,
      delta:newest.pos.clone().sub(oldest.pos).toArray(),
      history:motionSamples.map(s => ({ t:s.t, pos:s.pos.toArray() })),
    };
  }
  function grab(rec, hitPoint){
    ctx.metrics.onGrab(rec);                 // evidence loop: time-to-first-grab + re-grab count
    ctx.held = rec; grabMode = 'move';
    _heldMeshes.clear();
    motionSamples.length = 0;

    if (rec.cured){
      // RUN, dry assembly: grab the whole compound body and steer it
      ctx.heldBody = rec.cured.body;
      heldGroup = null;
      const t = ctx.heldBody.translation(), r = ctx.heldBody.rotation();
      heldQuat.set(r.x, r.y, r.z, r.w);
      smoothPos.set(t.x, t.y, t.z);
      grabOffset.set(0, 0, 0);
      if (hitPoint) grabOffset.set(t.x - hitPoint.x, 0, t.z - hitPoint.z);
      ctx.heldBody.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      for (const s of sticks) if (s.cured && s.cured.body === ctx.heldBody){
        s.mesh.material.emissive.setHex(0x3a2300); _heldMeshes.add(s.mesh);
      }
      recordHeldMotion();
      return;
    }

    // a loose stick (or a doll limb) in RUN
    ctx.heldBody = rec.body;
    const t = rec.body.translation(), r = rec.body.rotation();
    heldQuat.set(r.x, r.y, r.z, r.w);
    smoothPos.set(t.x, t.y, t.z);
    grabOffset.set(0, 0, 0);
    if (hitPoint) grabOffset.set(t.x - hitPoint.x, 0, t.z - hitPoint.z); // grabbed point stays under cursor
    const qInv = heldQuat.clone().invert();
    heldGroup = ctx.assemblyOf(rec).map(m => {
      const mt = m.body.translation(), mr = m.body.rotation();
      const relPos = new THREE.Vector3(mt.x, mt.y, mt.z).sub(smoothPos).applyQuaternion(qInv);
      const relQuat = qInv.clone().multiply(_mq.set(mr.x, mr.y, mr.z, mr.w).clone());
      m.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      m.mesh.material.emissive.setHex(0x3a2300);
      _heldMeshes.add(m.mesh);
      return { rec: m, relPos, relQuat };
    });
    recordHeldMotion();
  }

  function release(commit = true){
    releaseVelocity(commit);
    const rec = ctx.held; ctx.held = null;
    if (commit) ctx.metrics.onRelease(rec);
    const group = heldGroup; heldGroup = null;
    const body = ctx.heldBody; ctx.heldBody = null;
    _heldMeshes.clear();
    hoverRec = null;
    ctx.interaction.endGesture(); grabMode = null;
    controls.enabled = true;
    if (group){
      for (const m of group){
        m.rec.mesh.material.emissive.setHex(idleEmissive(m.rec));
        if (ctx.buildMode){ m.rec.body.setBodyType(RAPIER.RigidBodyType.Fixed, true); continue; }
        m.rec.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
        const relWorld = m.relPos.clone().applyQuaternion(heldQuat);
        const tangential = releaseAngular.clone().cross(relWorld);
        const velocity = releaseLinear.clone().add(tangential);
        m.rec.body.setLinvel({ x:velocity.x, y:velocity.y, z:velocity.z }, true);
        m.rec.body.setAngvel({ x:releaseAngular.x, y:releaseAngular.y, z:releaseAngular.z }, true);
        m.rec.body.wakeUp();
      }
      ctx.refreshQueries();
      return;
    }
    // compound grab (RUN)
    for (const s of sticks) if (s.cured && s.cured.body === body) s.mesh.material.emissive.setHex(idleEmissive(s));
    body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    body.setLinvel({ x:releaseLinear.x, y:releaseLinear.y, z:releaseLinear.z }, true);
    body.setAngvel({ x:releaseAngular.x, y:releaseAngular.y, z:releaseAngular.z }, true);
    body.wakeUp();
    ctx.refreshQueries();
  }

  // ---------- picking: exact ray hit, else the nearest thin stick within a few px ----------
  const HOVER_EMISSIVE = 0x241606;
  let hoverRec = null, lastHoverT = 0;
  const _pa = new THREE.Vector3(), _pb = new THREE.Vector3();
  const _sa = { x:0, y:0 }, _sb = { x:0, y:0 };
  const _ux2 = new THREE.Vector3();
  function nearestStick(cx, cy){
    let best = null, bestD = isTouchDevice() ? 22 : 12, bestT = 0;
    for (const s of sticks){
      _ux2.set(1, 0, 0).applyQuaternion(s.currQuat);
      _pa.copy(s.currPos).addScaledVector(_ux2,  s.len/2);
      _pb.copy(s.currPos).addScaledVector(_ux2, -s.len/2);
      if (!builder.projectPx(_pa, _sa) || !builder.projectPx(_pb, _sb)) continue;
      const dx = _sb.x - _sa.x, dy = _sb.y - _sa.y, l2 = dx*dx + dy*dy;
      let t = l2 ? ((cx - _sa.x)*dx + (cy - _sa.y)*dy) / l2 : 0;
      t = Math.max(0, Math.min(1, t));
      const d = Math.hypot(cx - (_sa.x + t*dx), cy - (_sa.y + t*dy));
      if (d < bestD){ bestD = d; best = s; bestT = t; }
    }
    if (!best) return null;
    _ux2.set(1, 0, 0).applyQuaternion(best.currQuat);
    const point = best.currPos.clone().addScaledVector(_ux2, best.len/2 - bestT*best.len);
    return { rec: best, point };
  }
  function pickStick(cx, cy){
    ndc.x = (cx/innerWidth)*2 - 1;
    ndc.y = -(cy/innerHeight)*2 + 1;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(stickMeshes.concat(ragdollMeshes), false);
    if (hits.length) return { rec: hits[0].object.userData.rec, point: hits[0].point };
    return nearestStick(cx, cy);
  }
  function setHover(rec){
    if (rec === hoverRec) return;
    clearHover();
    if (isSelectable(rec) && rec !== ctx.held && rec !== selectedRec && !_heldMeshes.has(rec.mesh)){
      rec.mesh.material.emissive.setHex(HOVER_EMISSIVE);
      hoverRec = rec;
    }
  }
  function clearHover(){
    if (hoverRec && hoverRec !== ctx.held && !_heldMeshes.has(hoverRec.mesh) && isSelectable(hoverRec))
      hoverRec.mesh.material.emissive.setHex(idleEmissive(hoverRec));
    hoverRec = null;
  }
  function updateHover(x, y){
    const now = performance.now();
    if (now - lastHoverT < 20) return;
    lastHoverT = now;
    const picked = pickStick(x, y);
    setHover(picked ? picked.rec : null);
  }

  // ---------- touch camera: two fingers orbit (twist), pan (drag) and zoom (pinch) ----------
  const _off = new THREE.Vector3(), _sph = new THREE.Spherical();
  function orbitBy(dAz, dPolar){
    _off.copy(camera.position).sub(controls.target); _sph.setFromVector3(_off);
    _sph.theta -= dAz;
    _sph.phi = THREE.MathUtils.clamp(_sph.phi - dPolar, 0.05, controls.maxPolarAngle);
    _off.setFromSpherical(_sph); camera.position.copy(controls.target).add(_off); camera.lookAt(controls.target);
  }
  function dollyBy(scale){
    _off.copy(camera.position).sub(controls.target);
    _off.setLength(THREE.MathUtils.clamp(_off.length() * scale, controls.minDistance, controls.maxDistance));
    camera.position.copy(controls.target).add(_off);
  }
  function panBy(dx, dy){
    const dist = camera.position.distanceTo(controls.target);
    const k = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) / innerHeight;
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const d = right.multiplyScalar(-dx * k).addScaledVector(up, dy * k);
    controls.target.add(d); camera.position.add(d);
  }
  const touches = new Map();                 // pointerId -> { x, y, x0, y0 }
  let touchMode = null;                      // 'ghost-wait' | 'ghost' | 'cut' | 'tap' | 'orbit' | 'grab' | 'two' | 'rest'
  let two = null;                            // { mid, dist, angle, twist }
  // One finger on the table while a part is armed does not move the ghost at once: it
  // waits for a real drag (6 px) or a held finger (90 ms). A second finger in that time,
  // or later in the same gesture, puts the parked ghost (and its joint) back exactly, so
  // a pinch or twist to look closer never loses the fit you just set.
  // While dragging, the ghost and its dot search sit TOUCH_LIFT px above the fingertip
  // (a thin tether shows the link), so the thumb never covers what it is placing.
  const TOUCH_LIFT = 64;
  let ghostSaved = null, ghostTimer = 0;
  const tether = document.createElement('div');
  tether.id = 'touch-tether'; tether.hidden = true; tether.setAttribute('aria-hidden', 'true');
  tether.innerHTML = '<span class="tether-line"></span><span class="tether-dot"></span>';
  workbenchEl.appendChild(tether);
  const tetherLine = tether.firstChild, tetherDot = tether.lastChild;
  function liftedPoint(x, y){ return { x, y: Math.max(8, y - TOUCH_LIFT) }; }
  function showTether(x, y){
    const p = liftedPoint(x, y), len = y - p.y;
    tether.hidden = false;
    tetherLine.style.transform = `translate(${x - 1}px,${p.y}px)`; tetherLine.style.height = `${Math.max(0, len - 10)}px`;
    tetherDot.style.transform = `translate(${p.x - 6}px,${p.y - 6}px)`;
  }
  function hideTether(){ tether.hidden = true; }
  function ghostFollow(x, y){ const p = liftedPoint(x, y); builder.setPointer(p.x, p.y); showTether(x, y); }
  function startGhostDrag(){
    clearTimeout(ghostTimer);
    if (touchMode !== 'ghost-wait' || touches.size !== 1 || !builder.armed) return;
    const t = [...touches.values()][0];
    touchMode = 'ghost'; builder.dragging = true; builder.parked = false;
    ghostFollow(t.x, t.y);
  }
  function restoreGhost(){
    clearTimeout(ghostTimer);
    if (ghostSaved) builder.restoreAim(ghostSaved);
    builder.dragging = false; builder.parked = true; hideTether();
  }
  const pair = () => { const [a, b] = [...touches.values()];
    return { mid:{ x:(a.x + b.x) / 2, y:(a.y + b.y) / 2 }, dist:Math.hypot(b.x - a.x, b.y - a.y),
             angle:Math.atan2(b.y - a.y, b.x - a.x) }; };
  function swallow(e){ e.preventDefault(); e.stopImmediatePropagation(); }

  function onTouchDown(e){
    swallow(e);
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    touches.set(e.pointerId, { x:e.clientX, y:e.clientY, x0:e.clientX, y0:e.clientY });
    if (ctx.camCancel) ctx.camCancel();
    if (touches.size === 1){
      const x = e.clientX, y = e.clientY;
      if (builder.armed){
        touchMode = 'ghost-wait'; ghostSaved = builder.aimState();
        clearTimeout(ghostTimer); ghostTimer = setTimeout(startGhostDrag, 90);
      }
      else if (cutRec){ touchMode = 'cut'; builder.cutHover(cutRec, x, y); refreshContext(); }
      else if (!ctx.buildMode){
        const picked = pickStick(x, y);
        if (picked){
          touchMode = 'grab';
          setNdc(e);
          pendingGrab = { rec:picked.rec, point:picked.point, x, y, pointerId:e.pointerId, pointerType:'touch' };
        } else touchMode = 'tap';
      } else touchMode = 'tap';
      return;
    }
    if (touches.size === 2){
      if (touchMode === 'grab' || ctx.held){ touchMode = 'grab'; return; }   // a held part keeps its finger
      if (touchMode === 'ghost' || touchMode === 'ghost-wait') restoreGhost();
      touchMode = 'two'; two = { ...pair(), twist:0 };
    }
  }
  function onTouchMove(e){
    const t = touches.get(e.pointerId);
    if (!t) return;
    const px = t.x, py = t.y;
    t.x = e.clientX; t.y = e.clientY;
    if (touchMode === 'ghost-wait' && Math.hypot(t.x - t.x0, t.y - t.y0) > 6) startGhostDrag();
    else if (touchMode === 'ghost') ghostFollow(t.x, t.y);
    else if (touchMode === 'cut' && cutRec){ builder.cutHover(cutRec, t.x, t.y); refreshContext(); }
    else if (touchMode === 'tap' && Math.hypot(t.x - t.x0, t.y - t.y0) > 8) touchMode = 'orbit';
    else if (touchMode === 'orbit'){
      const h = canvas.clientHeight || innerHeight;
      orbitBy(2 * Math.PI * (t.x - px) / h, 2 * Math.PI * (t.y - py) / h);
    } else if (touchMode === 'two' && touches.size >= 2){
      const now = pair();
      panBy(now.mid.x - two.mid.x, now.mid.y - two.mid.y);
      if (two.dist > 10 && now.dist > 10) dollyBy(two.dist / now.dist);
      let dA = now.angle - two.angle;
      if (dA > Math.PI) dA -= 2 * Math.PI; if (dA < -Math.PI) dA += 2 * Math.PI;
      if (builder.armed){                     // a twist turns the ghost, 15° at a time
        two.twist += dA;
        const step = 15 * Math.PI / 180;
        while (two.twist > step){ builder.turn(1); two.twist -= step; }
        while (two.twist < -step){ builder.turn(-1); two.twist += step; }
      } else orbitBy(-dA, 0);
      two.mid = now.mid; two.dist = now.dist; two.angle = now.angle;
    }
  }
  function onTouchUp(e, cancelled){
    const t = touches.get(e.pointerId);
    if (!t) return;
    touches.delete(e.pointerId);
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
    if (touches.size) { if (touchMode === 'two') touchMode = 'rest'; return; }
    const mode = touchMode; touchMode = null; two = null;
    clearTimeout(ghostTimer); hideTether();
    if (mode === 'ghost-wait' && !cancelled && builder.armed){   // a quick tap moves it there
      const p = liftedPoint(t.x, t.y); builder.setPointer(p.x, p.y);
    }
    if (mode === 'ghost' || mode === 'ghost-wait'){
      if (cancelled) builder.restoreAim(ghostSaved);
      builder.dragging = false; builder.parked = true; ghostSaved = null; return;
    }
    if (mode === 'cut'){                     // the guide stays where the finger lifts: ✓ Cut cuts
      if (!cancelled && cutRec) builder.cutHover(cutRec, t.x, t.y);
      refreshContext(); return;
    }
    if (mode === 'tap' && !cancelled){
      if (builder.armed) return;
      const picked = pickStick(t.x, t.y);
      if (ctx.buildMode) selectRec(picked ? picked.rec : null);
    }
  }

  // ---------- mouse ----------
  let mouseDown = null;                      // { button, x, y, pointerId, swallowed }
  canvas.addEventListener('pointerdown', (e) => {
    const dev = e.pointerType === 'touch' ? 'touch' : 'mouse';
    if (ctx.interaction.state.device !== dev) ctx.interaction.patch({ device: dev });
    // a tray or bar button clicked a moment ago must not keep the keyboard: Enter and
    // Space belong to the table again
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused.closest && focused.closest('#workbench')) focused.blur();
    if (e.pointerType === 'touch') { onTouchDown(e); return; }
    setNdc(e);
    lastCanvasPointer = { x:e.clientX, y:e.clientY };
    builder.setNoSnap(e.altKey);
    mouseDown = { button:e.button, x:e.clientX, y:e.clientY, pointerId:e.pointerId, swallowed:false, shift:e.shiftKey,
                  t:e.timeStamp };
    if (e.button !== 0) return;               // right / middle: the camera's (OrbitControls)
    const capture = () => { mouseDown.swallowed = true; swallow(e);
      try { canvas.setPointerCapture(e.pointerId); } catch (_) {} };
    if (builder.armed){ builder.setPointer(e.clientX, e.clientY); capture(); return; }  // click places (on release)
    if (cutRec){ builder.cutHover(cutRec, e.clientX, e.clientY); capture(); return; }
    if (!ctx.buildMode){                      // RUN: grab anything and throw it
      const picked = pickStick(e.clientX, e.clientY);
      if (picked){
        pendingGrab = { rec:picked.rec, point:picked.point, x:e.clientX, y:e.clientY,
          pointerId:e.pointerId, pointerType:e.pointerType || 'mouse' };
        controls.enabled = false; capture();
      }
    }
    // BUILD with nothing armed: OrbitControls orbits on a drag; a click selects (on release)
  }, true);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch'){ onTouchMove(e); }
    const overCanvas = e.target === canvas;
    if (e.pointerType !== 'touch' && overCanvas && !(mouseDown && mouseDown.button !== 0)){
      lastCanvasPointer = { x:e.clientX, y:e.clientY };
      builder.setNoSnap(e.altKey);
      if (builder.armed) builder.setPointer(e.clientX, e.clientY);
      else if (cutRec) builder.cutHover(cutRec, e.clientX, e.clientY);
    }
    if (overCanvas || ctx.held || pendingGrab) setNdc(e);
    if (pendingGrab && e.pointerId === pendingGrab.pointerId){
      if (Math.hypot(e.clientX - pendingGrab.x, e.clientY - pendingGrab.y) < 4) return;
      const p = pendingGrab; pendingGrab = null;
      controls.enabled = false;
      grab(p.rec, p.point);
      ctx.interaction.beginGesture('move', 'part', p.pointerType);
    }
    if (e.pointerType !== 'touch' && ctx.buildMode && !builder.armed && !cutRec && !ctx.held && overCanvas && !mouseDown)
      updateHover(e.clientX, e.clientY);
    else if (builder.armed || cutRec) clearHover();
    if (!ctx.held) return;
    if (solveHeldTarget(_motionTarget)) recordHeldMotion(_motionTarget);
    else recordHeldMotion();
  });
  function endPointer(e, cancelled){
    if (e.pointerType === 'touch') onTouchUp(e, cancelled);
    if (pendingGrab && e.pointerId === pendingGrab.pointerId){
      pendingGrab = null; controls.enabled = true;
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
      return;
    }
    if (ctx.held){
      release(!cancelled);
      try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}
      return;
    }
    if (e.pointerType === 'touch' || !mouseDown || e.pointerId !== mouseDown.pointerId) return;
    const md = mouseDown; mouseDown = null;
    if (cancelled) return;
    const moved = Math.hypot(e.clientX - md.x, e.clientY - md.y) > 5;
    if (md.button === 0){
      if (md.swallowed && builder.armed){
        if (e.target === canvas) builder.setPointer(e.clientX, e.clientY);
        placeGhost();
      } else if (md.swallowed && cutRec){
        if (!moved) commitCut(e.clientX, e.clientY);
      } else if (!moved && ctx.buildMode && !builder.armed && !cutRec){
        const picked = pickStick(e.clientX, e.clientY);
        selectRec(picked ? picked.rec : null);
      }
    } else if (md.button === 2 && Math.hypot(e.clientX - md.x, e.clientY - md.y) < 3 &&
               e.timeStamp - md.t < 250){   // a quick right click (no orbit nudge) puts the part down
      if (builder.armed) cancelPlacing();
      else if (cutRec) endCut();
      else if (selectedRec) selectRec(null);
    }
  }
  window.addEventListener('pointerup', (e) => endPointer(e, false));
  window.addEventListener('pointercancel', (e) => endPointer(e, true));

  // wheel: zoom (OrbitControls). Shift+wheel turns the armed ghost instead; while a part
  // is held in RUN the wheel raises or lowers it.
  let wheelAcc = 0;
  canvas.addEventListener('wheel', (e) => {
    if (builder.armed && e.shiftKey){
      swallow(e);
      const d = e.deltaY || e.deltaX;          // Shift turns some wheels sideways
      if (Math.abs(d) >= 50){ builder.turn(Math.sign(d)); wheelAcc = 0; return; }   // one notch, one step
      wheelAcc += d;                          // trackpads: a step per 100 px of scroll
      if (Math.abs(wheelAcc) >= 100){ builder.turn(Math.sign(wheelAcc)); wheelAcc = 0; }
      return;
    }
    if (!ctx.held) return;
    swallow(e);
    smoothPos.y = Math.min(0.6, Math.max(0.002, smoothPos.y - e.deltaY * 0.00022));
    recordHeldMotion();
  }, { passive: false, capture: true });

  // ---------- table edits ----------
  function deleteSelected(){
    if (!ctx.buildMode || !selectedRec || selectedRec.cured || ctx.held) return false;
    const snap = ctx.snapshotScene();
    const rec = selectedRec; selectRec(null);
    if (rec.articulated) ctx.removeRagdoll(rec.doll);
    else ctx.removeStick(rec);               // dissolves its bonds too (bead pops)
    ctx.pushUndoSnapshot(snap);
    return true;
  }
  function cycleSelection(dir = 1){
    if (!sticks.length){ selectRec(null); return; }
    const at = selectedRec ? sticks.indexOf(selectedRec) : -1;
    selectRec(sticks[(at + dir + sticks.length) % sticks.length]);
  }
  function setFixedPose(rec,pos,quat){
    rec.body.setTranslation({ x:pos.x,y:pos.y,z:pos.z },true);
    rec.body.setRotation({ x:quat.x,y:quat.y,z:quat.z,w:quat.w },true);
    rec.currPos.copy(pos); rec.prevPos.copy(pos); rec.currQuat.copy(quat); rec.prevQuat.copy(quat);
    rec.mesh.position.copy(pos); rec.mesh.quaternion.copy(quat);
  }
  // nudge / turn the selected part's glued piece as a Fixed whole, one undo step
  function keyboardTransform({ delta = null, axis = null, angle = 0 }){
    if (!ctx.buildMode || !selectedRec || selectedRec.cured || selectedRec.articulated) return false;
    const snap = ctx.snapshotScene();
    const group = ctx.assemblyOf(selectedRec);
    const before = group.map(rec => ({ rec,pos:rec.currPos.clone(),quat:rec.currQuat.clone() }));
    const root = selectedRec.currPos.clone();
    const dq = axis ? new THREE.Quaternion().setFromAxisAngle(axis.clone().normalize(),angle) : null;
    for (const item of before){
      const pos = item.pos.clone(), quat = item.quat.clone();
      if (delta) pos.add(delta);
      if (dq){ pos.sub(root).applyQuaternion(dq).add(root); quat.premultiply(dq); }
      setFixedPose(item.rec,pos,quat);
    }
    ctx.refreshQueries();
    ctx.pushUndoSnapshot(snap);
    ctx.metrics.onPlace();
    return true;
  }

  // ---------- keys ----------
  const typing = e => e.target.closest?.('input, select, textarea, [contenteditable]');
  const onButton = e => e.target.closest?.('button, input, select, textarea, a[href], [contenteditable]');
  window.addEventListener('keydown', (e) => {
    window.__leanto.lastKey = e.key;
    keys[e.key.toLowerCase()] = true;
    if (e.key === 'Alt'){ e.preventDefault(); builder.setNoSnap(true); return; }
    if (typing(e)) return;                   // the daylight slider owns its keys
    const k = e.key.toLowerCase(), plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    if (e.key === 'Escape'){
      if (ctx.held){ e.preventDefault(); release(false); return; }
      if (cancelPlacing()){ e.preventDefault(); return; }
      if (cutRec){ e.preventDefault(); endCut(); return; }
      if (selectedRec){ e.preventDefault(); selectRec(null); return; }
    }
    if (e.key === 'Enter' && !onButton(e)){
      if (builder.armed){ e.preventDefault(); placeGhost(); return; }
      if (selectedRec && !selectedRec.articulated && ctx.buildMode){ e.preventDefault(); contextAction('move', e.shiftKey); return; }
    }
    if (e.key === 'Delete' && selectedRec && !ctx.held){
      e.preventDefault(); contextAction('delete'); return;
    }
    if (plain && !e.repeat && builder.armed){
      if (k === 'r' || k === 'e'){ e.preventDefault(); builder.turn(e.shiftKey ? -1 : 1); return; }
      if (k === 'q'){ e.preventDefault(); builder.turn(-1); return; }
      if (k === 'v'){ e.preventDefault(); builder.fit(e.shiftKey ? -1 : 1); return; }
      if (k === 't'){ e.preventDefault(); builder.flip(); return; }
      if (k === 's'){ e.preventDefault(); builder.stand(); return; }
    }
    if (plain && !e.repeat && selectedRec && ctx.buildMode && !builder.armed && !cutRec){
      if (k === 'r' || k === 'e'){ e.preventDefault(); turnSelected(e.shiftKey ? -1 : 1); return; }
      if (k === 'q'){ e.preventDefault(); turnSelected(-1); return; }
      if (k === 'c'){ e.preventDefault(); contextAction('copy'); return; }
      if (k === 'x'){ e.preventDefault(); contextAction('cut'); return; }
      if (k === 'g'){ e.preventDefault(); contextAction('glue'); return; }
    }
    if (plain && (e.key === '[' || e.key === ']') && !builder.armed){
      e.preventDefault(); cycleSelection(e.key === '[' ? -1 : 1); return;
    }
    if (selectedRec && ctx.buildMode && !ctx.held && e.key.startsWith('Arrow') && !builder.armed){
      e.preventDefault();
      const step = e.shiftKey ? .001 : .005;
      const camRight = new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion); camRight.y = 0; camRight.normalize();
      const camForward = new THREE.Vector3(0,0,-1).applyQuaternion(camera.quaternion); camForward.y = 0; camForward.normalize();
      const delta = (e.key === 'ArrowLeft' || e.key === 'ArrowRight' ? camRight : camForward)
        .multiplyScalar((e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 1)*step);
      keyboardTransform({ delta });
      return;
    }
    // Space on a focused button or slider is that control's own key
    if (e.code === 'Space' && !onButton(e) && !e.repeat) {
      e.preventDefault();
      pickPart(e.shiftKey ? 'half' : 'stick');
    }
    if (k === 'k' && !e.repeat && plain) pickPart('doll');
    if (k === 'z' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      historyStep(e.shiftKey);
    }
    if (k === 'y' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      historyStep(true);
    }
    if (k === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ctx.downloadScene(); return; }
    if (k === 'o' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); ctx.openScenePicker(); return; }
    if (k === 'm' && plain) toggleAudio();
    if (k === 'b' && !e.repeat && plain) {
      if (ctx.held) release();
      ctx.setBuildMode(!ctx.buildMode);
    }
    if (!ctx.held && plain) {                 // camera rig: canned angles + frame-the-build
      if (e.key === '1') ctx.camGoto('hero');
      if (e.key === '2') ctx.camGoto('front');
      if (e.key === '3') ctx.camGoto('side');
      if (e.key === '4') ctx.camGoto('top');
      if (k === 'f' && !e.repeat) ctx.camFrame();
    }
    if (k === 'p' && !e.repeat && plain) {
      if (e.shiftKey){                        // Shift+P: save a clean PNG of the current view
        renderer.render(ctx.scene, camera);
        const a = document.createElement('a');
        a.href = renderer.domElement.toDataURL('image/png');
        a.download = 'leanto.png';
        a.click();
      } else setPhotoMode(!photoMode);        // P: hide the HUD, slow turntable
    }
    if (e.key === 'Backspace') {              // sweep is destructive — ask twice
      e.preventDefault();
      if (performance.now() < sweepArmedUntil){
        sweepArmedUntil = 0;
        if (ctx.held) release();
        cancelPlacing(); endCut(); selectRec(null);
        if (ctx.clearUndo) ctx.clearUndo();
        ctx.sweep();
      } else sweepArmedUntil = performance.now() + 2000;
    }
  });
  let sweepArmedUntil = 0;
  window.addEventListener('keyup', (e) => {
    keys[e.key.toLowerCase()] = false;
    if (e.key === 'Alt'){ e.preventDefault(); builder.setNoSnap(false); }
  });
  window.addEventListener('blur', () => builder.setNoSnap(false));

  workbench.bind({
    toggleMode(){
      if (ctx.held) release();
      ctx.setBuildMode(!ctx.buildMode);
    },
    undo(){ historyStep(false); },
    redo(){ historyStep(true); },
    toggleSound(){ toggleAudio(); },
    view(){ ctx.camCycle(); },
    pickPart,
    place(){ placeGhost(); },
    turn(steps){ builder.turn(steps); },
    fit(dir){ builder.fit(dir); },
    stand(){ builder.stand(); },
    cancel(){ cancelPlacing(); },
    context(name, e){ contextAction(name, !!(e && e.shiftKey)); },
    loadCottage(){
      if (!cottageScene) return;
      try { cancelPlacing(); endCut(); selectRec(null); ctx.loadScene(cottageScene); workbench.setHelp(false); }
      catch (_) { ctx.deny(); }
    },
  });

  let photoMode = false;
  function setPhotoMode(on){
    photoMode = on;
    workbench.hide(on);
    controls.autoRotate = on && !ctx.reducedMotion;
    controls.autoRotateSpeed = 0.8;
    window.__leanto.photoMode = on;
  }
  ctx.setPhotoMode = setPhotoMode;

  function applyHeldRotation(){              // RUN: Q/E/Z/X spin what you hold, a quiet secondary control
    const s = 0.045, dq = new THREE.Quaternion(), ax = new THREE.Vector3();
    const add = (x,y,z,sign) => dq.multiply(new THREE.Quaternion().setFromAxisAngle(ax.set(x,y,z), s*sign));
    if (keys['q']) add(0,1,0, 1); if (keys['e']) add(0,1,0,-1);
    if (keys['z']) add(0,0,1, 1); if (keys['x']) add(0,0,1,-1);
    heldQuat.premultiply(dq);
  }

  // ---------- loop ----------
  // Physics runs on the fixed clock (see physics.js); rendering interpolates between
  // the last two physics poses so motion stays silky at any frame rate.
  let acc = 0, last = performance.now();
  const _kp = new THREE.Vector3(), _kq = new THREE.Quaternion();
  const _cp = new THREE.Vector3(), _cq = new THREE.Quaternion();
  const _camP = new THREE.Vector3(), _camQ = new THREE.Quaternion();

  function stepOnce(){
    if (ctx.heldBody) {
      if (heldGroup){
        for (const m of heldGroup){
          _kp.copy(m.relPos).applyQuaternion(heldQuat).add(smoothPos);
          _kq.copy(heldQuat).multiply(m.relQuat);
          m.rec.body.setNextKinematicTranslation({ x:_kp.x, y:_kp.y, z:_kp.z });
          m.rec.body.setNextKinematicRotation({ x:_kq.x, y:_kq.y, z:_kq.z, w:_kq.w });
        }
      } else {
        ctx.heldBody.setNextKinematicTranslation({ x:smoothPos.x, y:smoothPos.y, z:smoothPos.z });
        ctx.heldBody.setNextKinematicRotation({ x:heldQuat.x, y:heldQuat.y, z:heldQuat.z, w:heldQuat.w });
      }
    }
    if (ctx.runRamp >= 0) {                   // ease gravity 0.25 -> 1 over ~0.8s of SIMULATION time
      ctx.runRamp += FIXED_DT;
      const gs = Math.min(1, 0.25 + 0.94 * (ctx.runRamp / 0.8));
      for (const s of sticks) if (!s.cured && s.body && s !== ctx.held) s.body.setGravityScale(gs, true);
      for (const c of ctx.compounds) c.body.setGravityScale(gs, true);
      for (const p of ragdollParts) if (p !== ctx.held) p.body.setGravityScale(gs, true);
      if (ctx.runRamp >= 0.8) ctx.runRamp = -1;
    }
    for (const s of sticks){ s.prevPos.copy(s.currPos); s.prevQuat.copy(s.currQuat); }
    ctx.ragdollBeforeStep();
    world.step(eventQueue);
    eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      let strength = 0.5, len;
      try {                                   // gain from impact speed, pitch from stick length
        const b1 = world.getCollider(h1)?.parent(), b2 = world.getCollider(h2)?.parent();
        const v1 = b1 ? b1.linvel() : { x:0, y:0, z:0 };
        const v2 = b2 ? b2.linvel() : { x:0, y:0, z:0 };
        strength = Math.min(1, Math.hypot(v1.x-v2.x, v1.y-v2.y, v1.z-v2.z) / 0.8);
        const rec = (b1 && ctx.recByBody.get(b1.handle)) || (b2 && ctx.recByBody.get(b2.handle));
        if (rec) len = rec.len;
      } catch (_) {}
      ctx.clack(strength, len);
    });
    for (const s of sticks){
      if (s.cured){
        const bt = s.cured.body.translation(), br = s.cured.body.rotation();
        _cq.set(br.x, br.y, br.z, br.w);
        s.currPos.copy(s.cured.relPos).applyQuaternion(_cq).add(_cp.set(bt.x, bt.y, bt.z));
        s.currQuat.copy(_cq).multiply(s.cured.relQuat);
      } else {
        const t = s.body.translation(), r = s.body.rotation();
        s.currPos.set(t.x, t.y, t.z); s.currQuat.set(r.x, r.y, r.z, r.w);
      }
    }
    ctx.ragdollAfterStep();
    window.__leanto.physSteps++;
  }

  function loop(now){
    const frameDt = Math.min(0.1, (now - last)/1000); last = now;

    if (ctx.held) {
      applyHeldRotation();
      if (grabMode === 'move' && solveHeldTarget(targetPos)) smoothPos.lerp(targetPos, 0.4);
    }
    if (ctx.held && (keys['q'] || keys['e'] || keys['z'] || keys['x']))
      recordHeldMotion();

    const stableBuild = ctx.buildMode && !ctx.held && ctx.runRamp < 0;
    if (stableBuild) acc = 0;
    else acc += frameDt;
    let n = 0;
    while (acc >= FIXED_DT && n < MAX_SUBSTEPS){ stepOnce(); acc -= FIXED_DT; n++; }
    if (n === MAX_SUBSTEPS){
      acc = 0;                                          // badly throttled: drop the backlog, don't spiral
      window.__leanto.droppedBacklogs = (window.__leanto.droppedBacklogs || 0) + 1;
    }
    const alpha = acc / FIXED_DT;

    for (const s of sticks) {
      s.mesh.position.lerpVectors(s.prevPos, s.currPos, alpha);
      s.mesh.quaternion.slerpQuaternions(s.prevQuat, s.currQuat, alpha);
    }
    ctx.renderRagdolls(alpha);
    if (selectedRec && !isSelectable(selectedRec)) selectRec(null);
    if (cutRec && !sticks.includes(cutRec)) endCut();

    // charm layer: motes drift, confetti falls, light swells
    ctx.charmUpdate(frameDt);
    for (let i = tweens.length - 1; i >= 0; i--){
      const tw = tweens[i];
      tw.t += frameDt;
      const k = Math.min(1, tw.t / tw.dur);
      tw.fn(k);
      if (k >= 1) tweens.splice(i, 1);
    }

    // the survival watch: a real structure (20+ sticks, glued, standing tall) that rides
    // out 10 seconds of live physics without drifting earns a quiet celebration
    if (!ctx.buildMode && runWatch){
      runWatch.elapsed += frameDt;
      runWatch.driftTimer += frameDt;
      if (runWatch.driftTimer > 0.25){
        runWatch.driftTimer = 0;
        const alive = new Set(sticks);
        let md = window.__leanto.maxDrift || 0;
        for (const en of runWatch.entries)
          if (alive.has(en.rec)) md = Math.max(md, en.rec.currPos.distanceTo(en.p));
        window.__leanto.maxDrift = md;
        if (!runWatch.done && runWatch.elapsed >= 10 && runWatch.bonded && runWatch.tall &&
            sticks.length >= 20 && md < 0.005){
          runWatch.done = true;
          const c = new THREE.Vector3();
          for (const s of sticks) c.add(s.currPos);
          c.divideScalar(sticks.length);
          ctx.celebrate(c);
        }
      }
    }

    ctx.camUpdate(frameDt);                             // camera glides + tabletop pan clamp
    controls.update();
    // the camera moved under a following ghost: re-aim it at the same screen point
    if (!camera.position.equals(_camP) || !camera.quaternion.equals(_camQ)){
      _camP.copy(camera.position); _camQ.copy(camera.quaternion);
      if (builder.armed && !builder.parked && builder.pointer.has)
        builder.setPointer(builder.pointer.x, builder.pointer.y);
    }
    builder.frame(frameDt);                             // ghost, joint ring, node dots, cut marks
    if (cutRec || (selectedRec && ctx.buildMode && !builder.armed)) workbench.placeContext(contextAnchor());
    renderer.render(ctx.scene, camera);
    window.__leanto.frames++;
    if (sticks.length) {
      window.__leanto.firstY = sticks[0].currPos.y;
      window.__leanto.lastY = sticks[sticks.length - 1].currPos.y;
    }
    requestAnimationFrame(loop);
  }

  // dev/verification hooks (console + headless checks)
  window.__leanto.dev = ctx;

  // ---------- the friendly scripting api (authoring, showcases, headless gates) ----------
  const byId = (id) => sticks.find(s => s.id === id);
  const screenOf = (v) => { const p = { x:0, y:0 }; return builder.projectPx(v, p) ? [Math.round(p.x), Math.round(p.y)] : null; };
  window.__leanto.api = {
    // spawn a stick from a plain descriptor; returns its id.
    // d: { x,y,z, yaw, len, ends:[L,R], quat:[x,y,z,w], tint:'#hex', rough, rest }
    spawn(d = {}){
      const opts = { rest: d.rest, len: d.len, ends: d.ends, rough: d.rough };
      if (d.quat) opts.quat = new THREE.Quaternion(d.quat[0], d.quat[1], d.quat[2], d.quat[3]);
      if (d.tint) opts.tint = new THREE.Color(d.tint);
      const rec = ctx.spawnStick(d.x || 0, d.y || 0, d.z || 0, d.yaw || 0, opts);
      return rec ? rec.id : null;
    },
    ragdoll(d = {}){
      const doll = ctx.spawnRagdoll(d.x || 0, d.z || 0);
      return doll ? doll.id : null;
    },
    place(id, pos, quat){                    // teleport a stick to an exact pose (stays frozen in BUILD)
      const rec = byId(id); if (!rec || rec.cured) return false;
      const q = quat ? new THREE.Quaternion(quat[0], quat[1], quat[2], quat[3]) : rec.currQuat;
      rec.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      rec.body.setTranslation({ x: pos[0], y: pos[1], z: pos[2] }, true);
      rec.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
      rec.body.setBodyType(ctx.buildMode ? RAPIER.RigidBodyType.Fixed : RAPIER.RigidBodyType.Dynamic, true);
      rec.currPos.set(pos[0], pos[1], pos[2]); rec.prevPos.copy(rec.currPos);
      rec.currQuat.copy(q); rec.prevQuat.copy(q);
      rec.mesh.position.copy(rec.currPos); rec.mesh.quaternion.copy(q);
      ctx.refreshQueries();
      return true;
    },
    bond(idA, idB, at){                      // weld two sticks (authoring skips proximity checks)
      const a = byId(idA), b = byId(idB); if (!a || !b) return false;
      return !!ctx.bondSticks(a, b, at ? new THREE.Vector3(at[0], at[1], at[2]) : null);
    },
    snipAt(id, localX){
      const rec = byId(id); if (!rec) return false;
      const t = rec.body.translation(), r = rec.body.rotation();
      const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
      const ux = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const p = new THREE.Vector3(t.x, t.y, t.z).addScaledVector(ux, localX);
      ctx.setSnipMode(true); ctx.snipHover(rec, p);
      const ok = ctx.snip(); ctx.setSnipMode(false);
      return ok;
    },
    setMode(build){ if (ctx.held) release(); ctx.setBuildMode(!!build); },
    sweep(){ cancelPlacing(); endCut(); selectRec(null); ctx.sweep(); },
    undo(){ historyStep(false); return ctx.historyDepth(); },
    redo(){ historyStep(true); return ctx.historyDepth(); },
    history(){ return ctx.historyDepth(); },
    select(id){
      const rec = byId(id) || ragdollParts.find(part => part.id === id);
      if (!rec) return false; builder.disarm(); endCut(); selectRec(rec); return true;
    },
    selected(){ return selectedRec ? selectedRec.id : null; },
    removeSelected(){ return deleteSelected(); },   // Delete-key path, scriptable for tests
    // ---- the builder (click-together joints) ----
    pickPart(kind){ return pickPart(kind); },        // arm a tray part; picking it again disarms
    cancel(){ return cancelPlacing(); },
    ghost(){ return builder.state(); },
    fxProbe(ms){ return builder.fxProbe(ms); },     // freeze the joint-made bead at an age (ms), or null
    nodes(id){                                       // world attach nodes of a stick, with screen px
      const rec = byId(id); if (!rec) return null;
      return builder.worldNodes(rec).map(n => ({ index:n.index, kind:n.kind, t:n.t, face:n.face ?? null, end:n.end ?? null,
        pos:n.pos.toArray().map(v => +v.toFixed(5)), normal:n.normal.toArray().map(v => +v.toFixed(4)),
        screen:screenOf(n.pos) }));
    },
    placeAtScreen(x, y){
      if (!builder.armed) return null;
      builder.setPointer(x, y);
      const rec = placeGhost();
      return rec ? (rec.id ?? null) : null;
    },
    attachTo(id, nodeIndex, opts = {}){ return builder.attachTo(byId(id), nodeIndex, opts); },
    turn(steps = 1){ return builder.armed ? builder.turn(steps) : turnSelected(steps); },
    fit(next = 1){ return builder.fit(next === false || next < 0 ? -1 : 1); },
    stand(on){ return builder.stand(on === undefined ? undefined : on); },
    placeGhost(){ const rec = placeGhost(); return rec ? (rec.id ?? null) : null; },
    contextAction(name, shift){ return contextAction(name, !!shift); },
    context(){ return contextSpec(); },
    cutAt(fraction){                                 // Cut guide at a fraction of the cutting stick
      if (!cutRec) return false;
      const ax = new THREE.Vector3(1,0,0).applyQuaternion(cutRec.currQuat).multiplyScalar((fraction - .5) * cutRec.len).add(cutRec.currPos);
      const s = screenOf(ax); if (!s) return false;
      return commitCut(s[0], s[1]);
    },
    save(){ return ctx.serialize(); },
    load(json){ cancelPlacing(); endCut(); selectRec(null); return ctx.loadScene(json); },
    testScene(){ return ctx.testScene(); },        // the seeded lean-to as plain JSON
    loadTest(){ cancelPlacing(); endCut(); selectRec(null); return ctx.loadTestScene(); },
    metrics(){ return ctx.metrics.snapshot(); },    // read the local session evidence
    rate(v){ return ctx.metrics.rate(v); },         // record a 👍/👎 feel rating ('up'|'down')
    stress(count = 300){                            // deterministic loose-stick perf scene
      ctx.setBuildMode(true); cancelPlacing(); selectRec(null); ctx.sweep();
      const total = Math.min(ctx.MAX_STICKS, Math.max(1, count|0));
      for (let i=0;i<total;i++){
        const x=-.52+(i%20)*.055, z=-.34+(Math.floor(i/20)%15)*.048, y=.002+(i%3)*.003;
        ctx.spawnStick(x,y,z,(i%2)*Math.PI/2,{});
      }
      return window.__leanto.api.stats();
    },
    async measure(frames = 180){                    // p50/p95/p99, not a flattering average alone
      frames = Math.min(1200,Math.max(30,frames|0));
      const f0=window.__leanto.frames,p0=window.__leanto.physSteps;
      const d0=window.__leanto.droppedBacklogs||0,t0=performance.now(),samples=[];
      let prev=t0;
      for(let i=0;i<frames;i++){
        await new Promise(requestAnimationFrame); const now=performance.now();
        samples.push(now-prev); prev=now;
      }
      const dt=(performance.now()-t0)/1000; samples.sort((a,b)=>a-b);
      const at = p => samples[Math.min(samples.length-1,Math.floor(samples.length*p))];
      return { frames, fps:+((window.__leanto.frames-f0)/dt).toFixed(2),
        physicsHz:+((window.__leanto.physSteps-p0)/dt).toFixed(2),
        p50:+at(.5).toFixed(2),p95:+at(.95).toFixed(2),p99:+at(.99).toFixed(2),
        droppedBacklogs:(window.__leanto.droppedBacklogs||0)-d0,
        drawCalls:renderer.info.render.calls,triangles:renderer.info.render.triangles,
        sticks:sticks.length,bonds:ctx.joints.length,world:ctx.buildMode?'build':'run' };
    },
    stats(){
      let ridge = 0;
      for (const s of sticks) ridge = Math.max(ridge, s.currPos.y);
      return { sticks: sticks.length, bonds: ctx.joints.length, ragdolls:ragdolls.length, buildMode: ctx.buildMode,
               maxDrift: window.__leanto.maxDrift || 0, ridgeY: ridge,
               frames: window.__leanto.frames, physSteps: window.__leanto.physSteps };
    },
  };

  // Concise, automation-friendly view of the same state a player sees.
  window.render_game_to_text = () => JSON.stringify({
    coordinateSystem:'metres; +x right across table, +y up, +z toward initial camera',
    world:ctx.buildMode ? 'build' : 'run',
    tool:ctx.interaction.state.tool,
    gesture:ctx.interaction.state.gesture,
    device:ctx.interaction.state.device,
    ghost:builder.state(),
    selection:{ id:selectedRec ? selectedRec.id : null, context:contextSpec(), cutting:cutRec ? cutRec.id : null },
    selectedId:selectedRec ? selectedRec.id : null,
    sticks:sticks.slice(0,30).map(s => ({ id:s.id,
      len:+s.len.toFixed(4),
      pos:[+s.currPos.x.toFixed(3),+s.currPos.y.toFixed(3),+s.currPos.z.toFixed(3)],
      quat:[+s.currQuat.x.toFixed(3),+s.currQuat.y.toFixed(3),+s.currQuat.z.toFixed(3),+s.currQuat.w.toFixed(3)],
      screen:screenOf(s.currPos),
      selected:s === selectedRec })),
    stickCount:sticks.length,
    bonds:ctx.joints.length,
    ragdolls:ragdolls.map(doll => {
      const head = doll.parts.find(part => part.name === 'head');
      const torso = doll.parts.find(part => part.name === 'torso');
      return { id:doll.id,
        head:head ? head.currPos.toArray().map(v => +v.toFixed(3)) : null,
        torso:torso ? torso.currPos.toArray().map(v => +v.toFixed(3)) : null,
        awake:!ctx.buildMode && doll.parts.some(part => !part.body.isSleeping()) };
    }),
    metrics:ctx.metrics.snapshot(),
    camera:{ pos:camera.position.toArray().map(v=>+v.toFixed(3)),
      target:controls.target.toArray().map(v=>+v.toFixed(3)) },
  });
  if (typeof window.advanceTime !== 'function')
    window.advanceTime = ms => new Promise(resolve => setTimeout(resolve, Math.max(0,ms)));

  // showcase: if the bundled cottage ships alongside, offer it in Help
  fetch('./assets/cottage.json').then(r => r.ok ? r.json() : null).then(cottage => {
    if (!cottage) return;
    cottageScene = cottage;
    const el = document.getElementById('load-cottage');
    if (!el) return;
    el.hidden = false;
  }).catch(() => {});

  // the opening shot: drift down from the room onto the kit, then hand over the camera
  const OPEN_TARGET = new THREE.Vector3(-0.005, 0.004, 0.05);
  const OPEN_POS = new THREE.Vector3(0.24, 0.21, 0.38)          // pulled back on a tall phone screen
    .multiplyScalar(Math.max(1, Math.pow(camera.aspect, -0.85))).add(OPEN_TARGET);
  controls.target.copy(OPEN_TARGET);
  camera.position.set(0.52, 0.62, 0.98);
  ctx.camGlide(OPEN_POS, OPEN_TARGET, 2.4);

  loadingEl.style.display = 'none';
  workbenchEl.hidden = false;
  window.__leanto.ready = true;
  ctx.metrics.onReady();                     // start the session clock (time-to-first-grab origin)

  // seeded test scene via URL param: ?scene=leanto (or ?scene=test) loads the fixed
  // three-stick lean-to so a before/after feel comparison starts from the same table.
  try {
    const want = new URLSearchParams(location.search).get('scene');
    if (want === 'leanto' || want === 'test') ctx.loadTestScene();
  } catch (err) { console.warn('leanto: test scene param failed —', err); }

  requestAnimationFrame(loop);

  // lightweight on-screen status
  setInterval(() => {
    const mode = ctx.buildMode ? 'BUILD · frozen' : 'live';
    const g = builder.state();
    const placing = g.armed ? ` · placing ${g.armed}${g.joint ? ` (${g.joint})` : ''}` : '';
    const cutting = cutRec ? ' · CUT: choose where' : '';
    const sweepHint = performance.now() < sweepArmedUntil ? ' · BACKSPACE AGAIN TO SWEEP' : '';
    const dolls = ragdolls.length ? ` · ${ragdolls.length} doll${ragdolls.length === 1 ? '' : 's'}` : '';
    workbench.setStatus(`${sticks.length} sticks${dolls} · ${ctx.joints.length} glued · ${ctx.held ? 'holding' : mode}${placing}${cutting}${sweepHint}`);
  }, 200);
}
