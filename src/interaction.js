// interaction.js — one explicit vocabulary for control state and command help.
// Input plumbing stays in main.js; this module owns the inspectable state and the
// registry consumed by the workbench UI (help panel, hints), diagnostics, and tests.
// Every row is a promise the code keeps: if a binding changes, change it here.

export const COMMANDS = [
  { id:'pick', label:'Pick a part', hint:'choose Stick, Half stick or Doll from the tray',
    bindings:{ mouse:'click it in the tray', touch:'tap it in the tray', keyboard:'Space · Shift+Space · K' } },
  { id:'join', label:'Click it together', hint:'bring the ghost near a dot on another stick',
    bindings:{ mouse:'move near a dot', touch:'drag; it rides above your finger', keyboard:'—' } },
  { id:'free', label:'Place freely', hint:'no clicking onto dots: lay a stick beside another',
    bindings:{ mouse:'hold Alt', keyboard:'Alt' } },
  { id:'place', label:'Place', hint:'warm ghost = it fits; grey-red = something is in the way',
    bindings:{ mouse:'click', touch:'lift your finger, then ✓ Place', keyboard:'Enter' } },
  { id:'turn', label:'Turn', hint:'15° a step about the joint (or on the table); each joint type keeps its turn',
    bindings:{ mouse:'Shift+scroll', touch:'⟳ Turn, or a two-finger twist', keyboard:'R · Q · E' } },
  { id:'flip', label:'Flip', hint:'the same joint, pointing the other way (180°)',
    bindings:{ mouse:'—', keyboard:'T' } },
  { id:'fit', label:'Fit', hint:'try the other ways it fits here: end, middle, quarter, lap or butt',
    bindings:{ mouse:'—', touch:'Fit', keyboard:'V · Shift+V' } },
  { id:'stand', label:'Stand', hint:'away from joints: lying, standing, or leaning 30°',
    bindings:{ mouse:'—', touch:'Stand', keyboard:'S' } },
  { id:'cancel', label:'Put the part down', hint:'stop placing (a moved part goes back)',
    bindings:{ mouse:'right-click, or its tray button again', touch:'✕ Cancel', keyboard:'Esc' } },
  { id:'select', label:'Edit a part', hint:'Move · Turn · Copy · Cut · Glue · Delete',
    bindings:{ mouse:'click it', touch:'tap it', keyboard:'[ / ] to step through' } },
  { id:'move', label:'Move it', hint:'pick it up again (Whole: with everything glued to it)',
    bindings:{ mouse:'Move', touch:'Move', keyboard:'Enter · Shift+Enter' } },
  { id:'copy', label:'Copy · Delete', hint:'a ghost of the same piece; or remove it',
    bindings:{ mouse:'Copy · Delete', touch:'Copy · Delete', keyboard:'C · Delete' } },
  { id:'cut', label:'Cut', hint:'snaps to ¼ ⅓ ½ ⅔ ¾ — this is how you make furniture pieces',
    bindings:{ mouse:'Cut, then click along it', touch:'Cut, slide the mark, then ✓ Cut', keyboard:'X, then click' } },
  { id:'glue', label:'Glue', hint:'glue it to every part it touches, or unglue it',
    bindings:{ mouse:'Glue', touch:'Glue', keyboard:'G' } },
  { id:'nudge', label:'Nudge', hint:'slide the selected piece 5 mm (Shift: 1 mm)',
    bindings:{ mouse:'—', keyboard:'arrow keys' } },
  { id:'orbit', label:'Orbit camera', hint:'look around the table',
    bindings:{ mouse:'right-drag, or drag empty table', touch:'drag empty table, or twist two fingers', keyboard:'1–4 views' } },
  { id:'pan', label:'Pan camera', hint:'slide the view',
    bindings:{ mouse:'middle-drag or Shift+right-drag', touch:'two-finger drag', keyboard:'—' } },
  { id:'zoom', label:'Zoom', hint:'toward the pointer',
    bindings:{ mouse:'scroll', touch:'pinch', keyboard:'—' } },
  { id:'view', label:'Views / frame', hint:'¾ · front · side · top, and fit the build',
    bindings:{ mouse:'—', touch:'View', keyboard:'1–4 · F' } },
  { id:'reveal', label:'BUILD / RUN', hint:'joints are glue; gravity tests them',
    bindings:{ mouse:'the BUILD / RUN switch', touch:'the BUILD / RUN switch', keyboard:'B' } },
  { id:'throw', label:'In RUN', hint:'grab anything and throw it',
    bindings:{ mouse:'drag a part', touch:'drag a part', keyboard:'—' } },
  { id:'undo', label:'Undo / Redo', hint:'every placement is one step; a part you are placing stays in hand',
    bindings:{ mouse:'↶ ↷', touch:'↶ ↷', keyboard:'Ctrl/Cmd+Z · Ctrl/Cmd+Y' } },
  { id:'file', label:'Save / open', hint:'your table as a file',
    bindings:{ mouse:'—', keyboard:'Ctrl/Cmd+S · Ctrl/Cmd+O' } },
  { id:'photo', label:'Photo mode', hint:'hide the workbench and turn slowly; Shift+P saves a picture',
    bindings:{ mouse:'—', keyboard:'P · Shift+P' } },
  { id:'sound', label:'Sound', hint:'the workshop clatter',
    bindings:{ mouse:'the Sound button', touch:'the Sound button', keyboard:'M' } },
];

export function createInteraction(ctx) {
  const state = {
    world: 'build',
    tool: 'hand',                // 'hand' | 'place' | 'cut'
    armed: null,                 // part kind on the pointer
    joint: null,                 // 'lap' | 'butt' | 'apex' while the ghost is clicked onto a node
    valid: false,
    parked: false,
    stand: null,
    free: false,                 // Alt held: placing without clicking onto dots
    fitIndex: null,              // which of the `fits` ways it fits here is showing
    fits: 0,
    angle: null,                 // the joint's angle in degrees, while clicked onto a node
    selection: { ids: [], primary: null },
    gesture: 'idle',
    target: null,
    device: matchMedia('(pointer:coarse)').matches ? 'touch' : 'mouse',
  };
  const listeners = new Set();
  const snapshot = () => ({
    ...state,
    selection: { ids: state.selection.ids.slice(), primary: state.selection.primary },
  });
  function emit(){
    const next = snapshot();
    window.__leanto.interaction = next;
    for (const fn of listeners) fn(next);
  }
  function patch(next){ Object.assign(state, next); emit(); }
  function select(id){
    state.selection.ids = id == null ? [] : [id];
    state.selection.primary = id == null ? null : id;
    emit();
  }
  function beginGesture(gesture, target, device){
    state.gesture = gesture;
    state.target = target || null;
    if (device) state.device = device;
    emit();
  }
  function endGesture(){ state.gesture = 'idle'; state.target = null; emit(); }
  function subscribe(fn){ listeners.add(fn); fn(snapshot()); return () => listeners.delete(fn); }

  const api = {
    state, commands: COMMANDS, snapshot, subscribe, patch, select, beginGesture, endGesture,
    setWorld: world => patch({ world }),
    setTool: tool => patch({ tool }),
  };
  ctx.interaction = api;
  emit();
  return api;
}
