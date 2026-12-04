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
  els.soundIcon = els.sound.querySelector('use');
  // read once at boot and on change, never per frame
  const rm = matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = rm.matches;
  if (rm.addEventListener) rm.addEventListener('change', e => { reduced = e.matches; });
  const narrow = matchMedia('(max-width: 700px)');
  let actions = {};
  const run = name => (...args) => { if (actions[name]) actions[name](...args); };

  // ---------- the parts tray: one button per registry entry ----------
  const partButtons = new Map();
  for (const part of PARTS){
    const b = document.createElement('button');
    b.className = 'tool'; b.type = 'button'; b.dataset.part = part.kind;
    b.setAttribute('aria-pressed', 'false');
    b.title = `${part.label} (${part.key})`;
    // the part drawn small from the sprite (the glyph when it has no art), on a kraft tab;
    // a phone shows the short name, a desktop its shortcut key
    const art = part.art ? `<svg class="part"><use href="#${part.art}"/></svg>` : part.icon;
    const key = part.key ? `<span class="key" aria-hidden="true">${part.key.replace('Shift+', '⇧')}</span>` : '';
    b.innerHTML = `<span class="glyph" aria-hidden="true">${art}</span>` +
      `<span class="label tab"><span class="long">${part.label}</span><span class="short">${part.short || part.label}</span></span>${key}`;
    b.addEventListener('click', () => run('pickPart')(part.kind));
    els.trayParts.appendChild(b);
    partButtons.set(part.kind, b);
  }
  // an empty tray says where to start: the Stick lifts twice on first load, then rests
  const first = els.trayParts.firstElementChild;
  if (first && !reduced){
    first.classList.add('nudge');
    first.addEventListener('animationend', e => { if (e.animationName === 'nudge') first.classList.remove('nudge'); });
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
  // keep the canvas from treating bar taps as table taps; a pointer click leaves no
  // keyboard focus behind (Enter and Space then still place and pick on the table)
  for (const el of [els.tray, els.placeBar, els.contextBar]){
    el.addEventListener('pointerdown', e => e.stopPropagation());
    el.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('button');
      if (b && e.detail > 0) b.blur();
    });
  }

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
  // touch: one column of touch bindings (rows with none are left out); mouse: the mouse
  // binding and the keyboard binding side by side
  const SVG = 'http://www.w3.org/2000/svg';
  function icon(id){
    const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'ico'); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#${id}`); svg.appendChild(use);
    return svg;
  }
  const HELP_ICON = { pick:'i-stick', join:'i-joint', free:'i-move', place:'i-place', turn:'i-turn', flip:'i-fit',
    fit:'i-fit', stand:'i-stand', cancel:'i-cancel', select:'i-move', move:'i-move', copy:'i-copy', cut:'i-cut',
    glue:'i-glue', nudge:'i-move', orbit:'i-view', pan:'i-view', zoom:'i-view', view:'i-view', reveal:'i-run',
    throw:'i-run', undo:'i-undo', photo:'i-sun', sound:'i-sound' };
  function renderHelp(device){
    els.helpList.textContent = '';
    const touch = device === 'touch';
    els.helpList.dataset.cols = touch ? '1' : '2';
    if (!touch){
      const head = document.createElement('li'); head.className = 'help-cols';
      const i = document.createElement('div'), l = document.createElement('div'), m = document.createElement('kbd'), k = document.createElement('kbd');
      m.textContent = 'mouse'; k.textContent = 'keyboard';
      head.append(i, l, m, k); els.helpList.appendChild(head);
    }
    for (const command of ctx.interaction.commands) {
      const b = command.bindings;
      if (touch && !b.touch) continue;
      const row = document.createElement('li');
      row.append(HELP_ICON[command.id] ? icon(HELP_ICON[command.id]) : document.createElement('div'));
      const name = document.createElement('span'); name.textContent = command.label;
      const what = document.createElement('small'); what.textContent = command.hint;
      const left = document.createElement('div'); left.append(name, what);
      row.append(left);
      const cells = touch ? [[b.touch, 'm']] : [[b.mouse || '—', 'm'], [b.keyboard || '—', 'k']];
      for (const [text, kind] of cells){
        const key = document.createElement('kbd');
        key.className = text === '—' ? 'none' : kind;
        if (kind === 'k' && text !== '—'){         // each key its own little keycap
          for (const k of text.split(' · ')){       // one cap per line, no separators
            const cap = document.createElement('kbd'); cap.textContent = k; key.append(cap);
          }
        } else key.textContent = text;
        row.append(key);
      }
      els.helpList.appendChild(row);
    }
    const intro = document.getElementById('help-intro');
    if (intro) intro.textContent = touch
      ? 'Pick a part from the tray and drag it on the table; it rides just above your finger. Near another stick it clicks onto a joint (lap, butt or apex) in 15° steps. Lift your finger, then ✓ Place. Joints are glue, and RUN tests them. Tap a placed part to move, turn, copy, cut, glue or delete it.'
      : 'Pick a part from the tray. Near another stick it clicks onto a joint (lap, butt or apex) in 15° steps; click to place it (hold Alt to place it freely). Joints are glue, and RUN tests them. Click a placed part to move, turn, copy, cut, glue or delete it.';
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
      if (!s.valid && s.parked) return 'Something is in the way here. Drag it somewhere clear.';
      if (s.free) return 'Placing freely (Alt): it will not click onto dots.';
      if (s.armed === 'doll') return `${cap(tap)} where the doll stands.`;
      if (s.device === 'touch' && !s.posed) return 'Touch where the next one goes, or Cancel.';
      return s.device === 'touch' ? 'Drag it near a dot, or set it on the mat.'
        : 'Bring it near a dot to click it on, or set it on the mat. S stands it up.';
    }
    if (typeof s.selection.primary === 'string' && s.selection.primary.startsWith('doll-'))
      return 'Delete it, or press Run and throw it.';
    if (s.selection.primary != null) return 'Move, turn, copy, cut, glue or delete it.';
    if (ctx.sticks && ctx.sticks.length === 0) return 'Nothing on the mat yet — pull a stick out of the tray.';
    return fresh ? `Pick a stick from the tray, then ${tap} where it goes.`
      : `Pick a part, or ${tap} one to edit it.`;
  }
  const cap = w => w[0].toUpperCase() + w.slice(1);

  // ---------- the hint slip: rendered only when its words change ----------
  // A leading joint name becomes a stamped tag, single keys become keycaps and the
  // verbs on the placing bar are underlined. Built from text nodes, so the slip's
  // textContent is exactly the hint string (the angle on the stamp is CSS content).
  const BLOCKED = 'Doesn\'t fit there — try Turn.';
  let warnUntil = 0, warnTimer = 0, hintKey = '', hintText = null;
  // a successful Place gets its own beat: a stamped "LAP JOINT glued." slip held at least
  // 600 ms (and up to 1.6 s, until the next ghost is up), during which no warning shows
  let okText = null, okMin = 0, okUntil = 0, okTimer = 0;
  const TOKENS = /(\b(?:Turn|Fit|Place)\b|(?<![\w↵])[RVSB↵](?![\w]))/;
  function hintNodes(text){
    const wrap = document.createElement('span'); wrap.className = 'hint-text';
    let rest = text;
    const m = /^(Lap|Butt|Apex) joint/i.exec(rest);
    if (m){
      const stamp = document.createElement('span'); stamp.className = 'stamp'; stamp.textContent = m[0];
      wrap.appendChild(stamp); rest = rest.slice(m[0].length);
      if (rest[0] === '.'){                  // the full stop stays in the words, out of sight
        const dot = document.createElement('span'); dot.className = 'sr-only'; dot.textContent = '.';
        wrap.appendChild(dot); rest = rest.slice(1).replace(/^ /, () => { wrap.appendChild(document.createTextNode(' ')); return ''; });
      }
    }
    for (const part of rest.split(TOKENS)){
      if (!part) continue;
      if (/^(Turn|Fit|Place)$/.test(part)){ const b = document.createElement('b'); b.textContent = part; wrap.appendChild(b); }
      else if (/^[RVSB↵]$/.test(part)){ const k = document.createElement('kbd'); k.textContent = part; wrap.appendChild(k); }
      else wrap.appendChild(document.createTextNode(part));
    }
    return wrap;
  }
  function renderHint(s){
    if (!s) return;
    const now = performance.now();
    const ok = okText && s.world === 'build' && (now < okMin || (now < okUntil && !(s.armed && s.posed)));
    const blocked = !ok && now < warnUntil && s.armed && s.world === 'build';
    const text = ok ? okText : blocked ? BLOCKED : hintFor(s);
    const warn = blocked || text.startsWith('Something is in the way');
    const angle = ok ? '' : !blocked && s.joint && s.angle != null ? `${Math.round(s.angle)}°` : '';
    const key = `${text}|${warn}|${angle}`;
    if (key === hintKey) return;
    hintKey = key;
    if (text !== hintText){
      hintText = text;
      els.hint.replaceChildren(hintNodes(text));
      els.hint.classList.remove('restick');
      if (!reduced && !warn){ void els.hint.offsetWidth; els.hint.classList.add('restick'); }
    }
    const stamp = els.hint.querySelector('.stamp');
    if (stamp){ if (angle) stamp.dataset.angle = angle; else delete stamp.dataset.angle; }
    els.hint.classList.toggle('warn', warn);
    els.hint.classList.toggle('ok', !!ok);
  }
  els.hint.addEventListener('animationend', () => els.hint.classList.remove('restick'));
  function placed({ joint, moved } = {}){
    const touch = lastState && lastState.device === 'touch';
    const name = { lap:'Lap joint', butt:'Butt joint', apex:'Apex joint' }[joint];
    const next = moved ? '' : touch ? ' Touch where the next one goes.' : ' Move on to place another.';
    okText = name ? `${name} glued.${next}` : `Set down.${next}`;
    const now = performance.now();
    okMin = now + 600; okUntil = now + 1600; warnUntil = 0;
    renderHint(lastState);
    clearTimeout(okTimer);
    okTimer = setTimeout(() => renderHint(lastState), 620);
    setTimeout(() => { if (performance.now() >= okUntil){ okText = null; renderHint(lastState); } }, 1650);
  }
  // a Place that is refused says so on the slip for a moment
  function warnBlocked(){
    okText = null;
    warnUntil = performance.now() + 1600;
    renderHint(lastState);
    clearTimeout(warnTimer); warnTimer = setTimeout(() => renderHint(lastState), 1650);
  }

  let lastState = null;
  ctx.interaction.subscribe(s => {
    lastState = s;
    const build = s.world === 'build';
    els.root.dataset.world = s.world; els.root.dataset.tool = s.tool;
    if (s.joint) els.root.dataset.joint = s.joint; else delete els.root.dataset.joint;
    els.modeLabel.textContent = build ? ': building, press to run it' : ': running, press to freeze';
    renderHint(s);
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
    const fit = s.joint && s.fits > 1 && s.fitIndex != null ? `${(s.fitIndex % s.fits) + 1}/${s.fits}` : null;
    if ((els.pbFit.dataset.fit || null) !== fit){ if (fit) els.pbFit.dataset.fit = fit; else delete els.pbFit.dataset.fit; }
    els.pbStand.hidden = s.stand == null;
    els.pbTurn.hidden = s.armed === 'doll';
    els.pbFit.hidden = s.armed === 'doll';
    // the button names what a tap will do next
    if (s.stand){
      const short = narrow.matches;              // a 50 px phone chip takes the short verb
      els.pbStand.querySelector('.label').textContent = (short ? { lay:'Stand', stand:'Lean', lean:'Lay' }
        : { lay:'Stand up', stand:'Lean', lean:'Lay flat' })[s.stand] || 'Stand';
      els.pbStand.title = { lay:'Now lying: stand it up (S)', stand:'Now standing: lean it 30° (S)', lean:'Now leaning: lay it flat (S)' }[s.stand] || 'Stand (S)';
    }
    if (helpDevice !== s.device){ helpDevice = s.device; renderHelp(s.device); }
  });

  // ---------- the context bar: near the part, clamped on screen, clear of the chrome ----------
  const ctxButtons = Object.fromEntries([...els.contextBar.querySelectorAll('[data-act]')].map(b => [b.dataset.act, b]));
  // the tap that selected a part must not also press the button that appears under it
  let shownAt = 0;
  els.contextBar.addEventListener('click', e => {
    if (performance.now() - shownAt < 300){ e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  function showContext(spec){
    if (!spec){ els.contextBar.hidden = true; return; }
    if (els.contextBar.hidden) shownAt = performance.now();
    els.contextBar.hidden = false;
    for (const [name, b] of Object.entries(ctxButtons)) b.hidden = !spec.buttons.includes(name);
    if (spec.glueLabel){                         // on = glued: the chip keeps the on fill, its label is the verb a press does
      const on = spec.glueLabel === 'Unglue', label = on ? 'Unglue' : 'Glue';
      const l = ctxButtons.glue.querySelector('.label');
      if (l.textContent !== label){
        l.textContent = label;
        ctxButtons.glue.setAttribute('aria-pressed', on ? 'true' : 'false');
        ctxButtons.glue.title = on ? 'Glued. Press to unglue (G)' : 'Glue it (G)';
        const use = ctxButtons.glue.querySelector('use');
        if (use) use.setAttribute('href', on ? '#i-unglue' : '#i-glue');
      }
    }
    if (ctxButtons.cutok) ctxButtons.cutok.disabled = !spec.cutReady;
    ctxButtons.whole.setAttribute('aria-pressed', spec.whole ? 'true' : 'false');
  }
  const rectOf = el => { if (!el || el.hidden) return null; const r = el.getBoundingClientRect();
    return r.width && r.height ? r : null; };
  const hits = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  let lastXY = '';
  const lastTail = { dir:'', x:'' };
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
    const ax = anchor.x - base.left, top = anchor.top - base.top, bottom = anchor.bottom - base.top;
    const part = anchor.left != null ? { left:anchor.left - base.left, right:anchor.right - base.left, top, bottom } : null;
    const avoid = [tray, hint, dial, part, ...tops].filter(Boolean);    // never over the part itself
    let best = null;
    // a phone docks it just above the tray, so it never covers the rest of the build
    const ys = ctx.interaction.state.device === 'touch' ? [safeBottom - h, top - h - 16, bottom + 16]
      : [top - h - 16, bottom + 16, (safeTop + safeBottom - h) / 2];
    for (const y0 of ys){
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
    if (xy !== lastXY){
      lastXY = xy; els.contextBar.style.transform = `translate(${xy.replace(',', 'px,')}px)`;
      // the card's paper tail points back at the part
      const dir = best.y + h <= top ? 'down' : best.y >= bottom ? 'up' : 'none';
      const tail = `${Math.round(Math.min(Math.max(ax - best.x, 16), w - 16))}px`;
      if (dir !== lastTail.dir){ lastTail.dir = dir; els.contextBar.dataset.tail = dir; }
      if (tail !== lastTail.x){ lastTail.x = tail; els.contextBar.style.setProperty('--tail', tail); }
    }
  }

  function bind(next){ actions = next || {}; }
  // the status line: the counts in bold and a lamp (amber frozen, rust running); the rest
  // of the readout (mode, what is being placed) is for screen readers only, so the tag never
  // rewraps or changes width. Written on change only.
  let statusText = null;
  function setStatus(text){
    if (lastState) renderHint(lastState);          // the table may have emptied
    if (text === statusText) return;
    statusText = text;
    const frag = document.createDocumentFragment();
    const m = /^(.*?\bglued)(.*)$/.exec(text);
    const shown = m ? m[1] : text, rest = m ? m[2] : '';
    for (const part of shown.split(/(\d+)/)){
      if (!part) continue;
      if (/^\d+$/.test(part)){ const b = document.createElement('b'); b.textContent = part; frag.appendChild(b); }
      else frag.appendChild(document.createTextNode(part));
    }
    const sweep = / · BACKSPACE AGAIN TO SWEEP/.exec(rest);
    const quiet = sweep ? rest.replace(sweep[0], '') : rest;
    if (quiet){ const sr = document.createElement('span'); sr.className = 'sr-only'; sr.textContent = quiet; frag.appendChild(sr); }
    const led = document.createElement('span'); led.className = 'led'; led.setAttribute('aria-hidden', 'true');
    frag.appendChild(led);
    if (sweep){ const w = document.createElement('span'); w.className = 'sweep'; w.textContent = 'Backspace again to sweep'; frag.appendChild(w); }
    els.status.replaceChildren(frag);
  }
  function setMuted(muted){
    if (els.soundIcon) els.soundIcon.setAttribute('href', muted ? '#i-sound-off' : '#i-sound');
    els.sound.setAttribute('aria-pressed', muted ? 'true' : 'false');
    els.sound.setAttribute('aria-label', muted ? 'Turn sound on' : 'Mute sound');
    els.sound.title = muted ? 'Sound is off' : 'Sound is on';
  }
  function hide(on){ els.root.hidden = !!on; }
  return { bind, setStatus, setMuted, setHelp, hide, els, showContext, placeContext, warnBlocked, placed, state: () => lastState };
}
