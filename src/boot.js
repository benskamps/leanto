// Entry point. Lives in its own file (not an inline <script>) so the page runs
// under a strict Content-Security-Policy (script-src 'self'), as it does on
// brokenbranch.dev. three.js and Rapier are vendored under src/vendor/ for the
// same reason — see src/vendor/README.md.
// A host page may add its own bars round the toy: a <header> and a fixed <footer>
// straight under <body> (brokenbranch.dev's mirror does). The loading screen and the
// workbench keep clear of them at whatever height they wrap to on this screen, so the
// tray never sits on the footer and the site's nav stays visible while sticks load.
(function fitHostBars(){
  const head = document.querySelector('body > header'), foot = document.querySelector('body > footer');
  if (!head && !foot) return;
  const root = document.documentElement;
  const fit = () => {
    const fixedFoot = foot && getComputedStyle(foot).position === 'fixed';
    root.style.setProperty('--host-top', `${head ? Math.ceil(head.getBoundingClientRect().height) : 0}px`);
    root.style.setProperty('--host-bottom', `${fixedFoot ? Math.ceil(foot.getBoundingClientRect().height) : 0}px`);
    root.dataset.hostBars = '';
  };
  fit();
  if (foot && window.ResizeObserver) new ResizeObserver(fit).observe(foot);
  addEventListener('resize', fit);
})();
window.__leanto = { ready:false, sticks:0, frames:0, physSteps:0, error:null, buildMode:true, glueMode:false, joints:0, metrics:null };
import('./main.js').then(m => m.boot()).catch(err => {
  window.__leanto.error = String(err && err.stack || err);
  document.getElementById('loading').style.display = 'none';
  const errEl = document.getElementById('err');
  errEl.style.display = 'block';
  errEl.textContent = 'leanto failed to start:\n' + window.__leanto.error;
});
