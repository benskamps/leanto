// workbench.js — restrained DOM chrome around the full-canvas craft table.
// State comes from interaction.js; the tray is generated from the part registry
// (parts.js), the help sheet from the command registry (interaction.js), and actions
// are injected by main after its input functions exist, keeping the UI independent
// of physics and placement details.

import { PARTS } from './parts.js';

export function createWorkbench(ctx) {
  const q = id => document.getElementById(id);
  const els = {
    root:q('workbench'), mode:q('mode-toggle'), modeLabel:q('mode-label'),
    hint:q('context-hint'), status:q('status'), help:q('help-panel'),
    helpOpen:q('help-open'), helpClose:q('help-close'), helpList:q('help-list'),
    undo:q('undo-button'), redo:q('redo-button'), sound:q('sound-toggle'), view:q('view-button'),
    cottage:q('load-cottage'), tray:q('tray'), trayParts:q('tray-parts'),
    placeBar:q('place-bar'), contextBar:q('context-bar'),
    pbPlace:q('pb-place'), pbTurn:q('pb-turn'), pbFit:q('pb-fit'), pbStand:q('pb-stand'), pbCancel:q('pb-cancel'),
  };
  let actions = {};
  const run = name => (...args) => { if (actions[name]) actions[name](...args); };

  // ---------- the parts tray: one button per registry entry ----------
  const partButtons = new Map();
  for (const part of PARTS){
    const b = document.createElement('button');
    b.className = 'tool'; b.type = 'button'; b.dataset.part = part.kind;
    b.setAttribute('aria-pressed', 'false');
    b.title = `${part.label} (${part.key})`;
    b.innerHTML = `<span class="glyph" aria-hidden="true">${part.icon}</span><span class="label">${part.label}</span>`;
    b.addEventListener('click', () => run('pickPart')(part.kind));
    els.trayParts.appendChild(b);
    partButtons.set(part.kind, b);
  }

  els.mode.addEventListener('click', run('toggleMode'));
  els.undo.addEventListener('click', run('undo'));
  els.redo.addEventListener('click', run('redo'));
  els.sound.addEventListener('click', run('toggleSound'));
  els.view.addEventListener('click', run('view'));
  els.cottage.addEventListener('click', run('loadCottage'));
  els.cottage.addEventListener('click', () => { fresh = false; });
  els.pbPlace.addEventListener('click', run('place'));
  els.pbTurn.addEventListener('click', () => run('turn')(1));
  els.pbFit.addEventListener('click', () => run('fit')(1));
  els.pbStand.addEventListener('click', run('stand'));
  els.pbCancel.addEventListener('click', run('cancel'));
  for (const b of els.contextBar.querySelectorAll('[data-act]'))
    b.addEventListener('click', e => run('context')(b.dataset.act, e));
  // keep the canvas from treating bar taps as table taps
  for (const el of [els.tray, els.placeBar, els.contextBar])
    el.addEventListener('pointerdown', e => e.stopPropagation());

  function setHelp(on){
    els.help.hidden = !on; els.helpOpen.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (on) els.helpClose.focus(); else els.helpOpen.focus();
  }
  els.helpOpen.addEventListener('click', () => setHelp(true));
  els.helpClose.addEventListener('click', () => setHelp(false));
  els.help.addEventListener('click', e => { if (e.target === els.help) setHelp(false); });
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && !els.help.hidden){ e.preventDefault(); e.stopImmediatePropagation(); setHelp(false); return; }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey) setHelp(true);
  });

  // the help sheet is generated from the command registry, for this device
  function renderHelp(device){
    els.helpList.textContent = '';
    for (const command of ctx.interaction.commands) {
      const binding = command.bindings[device] || command.bindings.mouse;
      const row = document.createElement('li');
      const name = document.createElement('span'); name.textContent = command.label;
      const what = document.createElement('small'); what.textContent = command.hint;
      const key = document.createElement('kbd'); key.textContent = binding;
      const left = document.createElement('div'); left.append(name, what);
      row.append(left, key);
      els.helpList.appendChild(row);
    }
  }
  let helpDevice = null;

  let fresh = true;                          // the opening invitation stays until the first real action
  function hintFor(s){
    const tap = s.device === 'touch' ? 'tap' : 'click';
    if (s.armed || s.selection.primary != null || s.world === 'run' || s.tool !== 'hand') fresh = false;
    if (s.world === 'run'){
      if (s.armed) return `${cap(tap)} where the doll goes.`;
      return s.gesture === 'idle' ? 'Gravity is answering. Grab anything and throw it.' : 'Let go to throw.';
    }
    if (s.tool === 'cut') return `${cap(tap)} along the stick where to cut. It snaps to ¼ ⅓ ½ ⅔ ¾.`;
    if (s.armed){
      if (s.joint && !s.valid) return 'Something is in the way. Turn, Fit, or try another dot.';
      if (s.joint){
        const name = { lap:'Lap joint', butt:'Butt joint', apex:'Apex joint' }[s.joint] || 'Joint';
        return s.device === 'touch' ? `${name}. Turn or Fit, then ✓ Place.` : `${name}. Click to place · R turns · V fits.`;
      }
      if (!s.valid && s.parked) return 'Something is in the way here.';
      if (s.armed === 'doll') return `${cap(tap)} where the doll stands.`;
      return s.device === 'touch' ? 'Drag it near a dot to click it on, or set it on the mat.'
        : 'Bring it near a dot to click it on, or set it on the mat. S stands it up.';
    }
    if (typeof s.selection.primary === 'string' && s.selection.primary.startsWith('doll-'))
      return 'Delete it, or press Run and throw it.';
    if (s.selection.primary != null) return 'Move, turn, copy, cut, glue or delete it.';
    return fresh ? 'Pick a stick from the tray, then tap where it goes.'
      : `Pick a part, or ${tap} one to edit it.`;
  }
  const cap = w => w[0].toUpperCase() + w.slice(1);

  let lastState = null;
  ctx.interaction.subscribe(s => {
    lastState = s;
    const build = s.world === 'build';
    els.root.dataset.world = s.world; els.root.dataset.tool = s.tool;
    if (s.joint) els.root.dataset.joint = s.joint; else delete els.root.dataset.joint;
    els.modeLabel.textContent = build ? ': building, press to run it' : ': running, press to freeze';
    const hint = hintFor(s);
    if (els.hint.textContent !== hint) els.hint.textContent = hint;
    for (const part of PARTS){
      const b = partButtons.get(part.kind), on = s.armed === part.kind;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.disabled = !build && !part.runOk;
    }
    els.undo.disabled = !build; els.redo.disabled = !build;
    // the placing bar
    els.placeBar.hidden = !s.armed;
    els.pbPlace.disabled = !(s.valid && (s.parked || s.device !== 'touch'));
    els.pbFit.disabled = !s.joint;
    els.pbStand.hidden = s.stand == null;
    els.pbTurn.hidden = s.armed === 'doll';
    els.pbFit.hidden = s.armed === 'doll';
    if (s.stand) els.pbStand.querySelector('.label').textContent =
      { lay:'Lying', stand:'Standing', lean:'Leaning' }[s.stand] || 'Stand';
    if (helpDevice !== s.device){ helpDevice = s.device; renderHelp(s.device); }
  });

  // ---------- the context bar: near the part, clamped on screen, clear of the chrome ----------
  const ctxButtons = Object.fromEntries([...els.contextBar.querySelectorAll('[data-act]')].map(b => [b.dataset.act, b]));
  function showContext(spec){
    if (!spec){ els.contextBar.hidden = true; return; }
    els.contextBar.hidden = false;
    for (const [name, b] of Object.entries(ctxButtons)) b.hidden = !spec.buttons.includes(name);
    if (spec.glueLabel) ctxButtons.glue.querySelector('.label').textContent = spec.glueLabel;
    ctxButtons.whole.setAttribute('aria-pressed', spec.whole ? 'true' : 'false');
  }
  const rectOf = el => { if (!el || el.hidden) return null; const r = el.getBoundingClientRect();
    return r.width && r.height ? r : null; };
  const hits = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  let lastXY = '';
  function placeContext(anchor){
    if (els.contextBar.hidden || !anchor) return;
    const W = els.root.clientWidth || innerWidth, H = els.root.clientHeight || innerHeight;
    const base = els.root.getBoundingClientRect();
    const w = els.contextBar.offsetWidth, h = els.contextBar.offsetHeight;
    const rel = r => r && { left:r.left - base.left, right:r.right - base.left, top:r.top - base.top, bottom:r.bottom - base.top };
    const tray = rel(rectOf(els.tray)), hint = rel(rectOf(els.hint)), dial = rel(rectOf(ctx.daylightDial));
    const tops = [rel(rectOf(els.mode)), rel(rectOf(document.querySelector('.top-actions'))), hint,
      rel(rectOf(document.querySelector('.brand')))].filter(Boolean);
    const safeTop = Math.max(8, ...tops.map(r => r.bottom + 8));
    const safeBottom = (tray ? tray.top : H) - 8;
    const avoid = [tray, hint, dial, ...tops].filter(Boolean);
    const ax = anchor.x - base.left, top = anchor.top - base.top, bottom = anchor.bottom - base.top;
    let best = null;
    for (const y0 of [top - h - 16, bottom + 16, (safeTop + safeBottom - h) / 2]){
      const y = Math.min(Math.max(y0, safeTop), Math.max(safeTop, safeBottom - h));
      for (const x0 of [ax - w / 2, dial ? dial.left - 8 - w : ax - w / 2, 8]){
        const x = Math.min(Math.max(x0, 8), W - w - 8);
        const r = { left:x, right:x + w, top:y, bottom:y + h };
        const clash = avoid.some(a => hits(r, a));
        if (!best || (!clash && best.clash)) best = { x, y, clash };
        if (!clash) break;
      }
      if (best && !best.clash) break;
    }
    const xy = `${Math.round(best.x)},${Math.round(best.y)}`;
    if (xy !== lastXY){ lastXY = xy; els.contextBar.style.transform = `translate(${xy.replace(',', 'px,')}px)`; }
  }

  function bind(next){ actions = next || {}; }
  function setStatus(text){ els.status.textContent = text; }
  function setMuted(muted){
    els.sound.textContent = muted ? '♩' : '♪';
    els.sound.setAttribute('aria-pressed', muted ? 'true' : 'false');
    els.sound.setAttribute('aria-label', muted ? 'Turn sound on' : 'Mute sound');
    els.sound.title = muted ? 'Sound is off' : 'Sound is on';
  }
  function hide(on){ els.root.hidden = !!on; }
  return { bind, setStatus, setMuted, setHelp, hide, els, showContext, placeContext, state: () => lastState };
}
