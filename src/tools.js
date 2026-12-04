// tools.js — fabrication & builder ergonomics.
// CUT: the builder's Cut guide (builder.js) positions a cut line on a selected stick,
//   snapping to the quarter/third/half marks; a tap snips it into two pieces.
// UNDO / REDO (Ctrl+Z / Ctrl+Y): snapshot command stack, BUILD-only, flushed on the RUN reveal.

import * as THREE from './vendor/three/three.module.min.js';

export function createTools(ctx) {
  const KERF = 0.0004;                       // the scissors eat 0.4mm
  const MIN_PIECE = 0.012;                   // pieces shorter than 12mm tear, not cut

  // cut-line indicator: a thin dark blade across the stick, shown while hovering
  const markGeo = new THREE.BoxGeometry(0.0007, 0.0035, 1);   // z scaled to the stick's width
  const markMat = new THREE.MeshBasicMaterial({ color: 0x7a2020, transparent: true, opacity: 0.9 });
  const mark = new THREE.Mesh(markGeo, markMat);
  mark.visible = false;
  ctx.scene.add(mark);

  let hoverRec = null, hoverLx = 0;

  function setSnipMode(on){
    ctx.snipMode = on;
    if (!on){ mark.visible = false; hoverRec = null; }
    window.__leanto.snipMode = on;
  }

  const _ux = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3();
  function snipHover(rec, point, snapped){   // called by the builder's Cut guide
    if (!rec || rec.cured || !ctx.buildMode){ mark.visible = false; hoverRec = null; return; }
    const t = rec.body.translation(), r = rec.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    _ux.set(1, 0, 0).applyQuaternion(q);
    _p.set(point.x - t.x, point.y - t.y, point.z - t.z);
    const lx = _p.dot(_ux);                  // cut position in stick-local x
    const lenL = lx + rec.len/2, lenR = rec.len - lenL - KERF;
    const legal = lenL >= MIN_PIECE && lenR >= MIN_PIECE;
    hoverRec = legal ? rec : null; hoverLx = lx;
    mark.visible = true;
    markMat.color.setHex(!legal ? 0x3a3a3a : snapped ? 0xd98a1c : 0x7a2020);
    _up.set(0, 1, 0).applyQuaternion(q);
    mark.position.set(t.x, t.y, t.z).addScaledVector(_ux, lx).addScaledVector(_up, 0.0004);
    mark.quaternion.copy(q);
    mark.scale.set(1, 1, ctx.STICK.W * 1.7);
  }

  function snip(){                           // called by the builder's Cut tap
    const rec = hoverRec;
    if (!rec) { ctx.deny(); return false; }
    const t = rec.body.translation(), r = rec.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    _ux.set(1, 0, 0).applyQuaternion(q);
    const lenL = hoverLx + rec.len/2;
    const lenR = rec.len - lenL - KERF;
    const { len, ends, tint, rough } = rec;
    const snap = snapshotScene();            // pre-cut table, bonds and all
    ctx.removeStick(rec);                    // dissolves its bonds too (bead pops)
    const cL = new THREE.Vector3(t.x, t.y, t.z).addScaledVector(_ux, -len/2 + lenL/2);
    const cR = new THREE.Vector3(t.x, t.y, t.z).addScaledVector(_ux,  len/2 - lenR/2);
    ctx.spawnStick(cL.x, cL.y, cL.z, 0, { len: lenL, ends: [ends[0], 'square'], quat: q, tint, rough });
    ctx.spawnStick(cR.x, cR.y, cR.z, 0, { len: lenR, ends: ['square', ends[1]], quat: q, tint, rough });
    mark.visible = false; hoverRec = null;
    ctx.clack();
    pushUndoSnapshot(snap);                  // undo respawns the original and re-bonds partners
    return true;
  }

  // ---------- undo / redo ----------
  // History entries are camera-less scene snapshots captured BEFORE each mutation
  // (see the ctx.snapshotScene call sites). Undo swaps the live table for the snapshot
  // on top of the stack, parking the pre-undo table on the redo stack; redo swaps back.
  // Restoring through the same versioned save path a file-load uses means history
  // survives the identity churn of snip/glue/delete (bonds and all) by construction.
  const HISTORY_CAP = 100;
  const undoStack = [], redoStack = [];
  function snapshotScene(){
    const data = ctx.serialize();
    delete data.camera;                      // history must never yank the camera
    return data;
  }
  function pushUndoSnapshot(snap){
    if (!snap) return;
    undoStack.push(snap);
    if (undoStack.length > HISTORY_CAP) undoStack.shift();
    redoStack.length = 0;                    // a fresh action forks history — the redo line dies
  }
  function restore(snap, parkOn){
    parkOn.push(snapshotScene());
    if (parkOn.length > HISTORY_CAP) parkOn.shift();
    ctx.loadScene(snap, { history: true });
  }
  function undo(){
    if (!ctx.buildMode || ctx.held || !undoStack.length) { ctx.deny(); return; }
    restore(undoStack.pop(), redoStack);
  }
  function redo(){
    if (!ctx.buildMode || ctx.held || !redoStack.length) { ctx.deny(); return; }
    restore(redoStack.pop(), undoStack);
  }
  function clearUndo(){ undoStack.length = 0; redoStack.length = 0; }
  function historyDepth(){ return { undo: undoStack.length, redo: redoStack.length }; }

  ctx.snipMode = false;
  ctx.lastPlaced = null;
  ctx.setSnipMode = setSnipMode;
  ctx.snipHover = snipHover;
  ctx.snip = snip;
  ctx.snapshotScene = snapshotScene;
  ctx.pushUndoSnapshot = pushUndoSnapshot;
  ctx.undo = undo;
  ctx.redo = redo;
  ctx.clearUndo = clearUndo;
  ctx.historyDepth = historyDepth;
}
