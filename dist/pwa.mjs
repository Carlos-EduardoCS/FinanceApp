/** Installation and updates never change account data or reload a draft automatically. */
export async function initializePWA({ canReload, notify }) {
  if (!globalThis.isSecureContext || !globalThis.navigator?.serviceWorker
    || !['/', '/index.html'].includes(location.pathname)) return;
  const workers = navigator.serviceWorker;
  const panel = document.getElementById('pwa-update');
  const update = document.getElementById('pwa-update-now');
  const later = document.getElementById('pwa-update-later');
  let hadController = Boolean(workers.controller);
  let reloadRequested = false;
  let needsReload = false;
  const showUpdate = () => { update.disabled = false; panel.hidden = false; };
  const blocked = () => notify('Salve ou feche o formulário antes de atualizar o app.', 'error');
  try {
    const registration = await workers.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    if (registration.waiting && workers.controller) showUpdate();
    registration.addEventListener('updatefound', () => {
      const installing = registration.installing;
      installing?.addEventListener('statechange', () => {
        if (installing.state === 'installed' && workers.controller) showUpdate();
      });
    });
    workers.addEventListener('controllerchange', () => {
      // First installation is silent. Other tabs keep their drafts and update when chosen.
      if (!hadController) { hadController = true; return; }
      needsReload = true;
      if (reloadRequested && canReload()) { location.reload(); return; }
      if (reloadRequested) blocked();
      reloadRequested = false;
      showUpdate();
    });
    update.addEventListener('click', () => {
      if (!canReload()) { blocked(); return; }
      if (registration.waiting) {
        reloadRequested = true;
        update.disabled = true;
        registration.waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
      } else if (needsReload) location.reload();
    });
    later.addEventListener('click', () => { panel.hidden = true; });
    let lastCheck = Date.now();
    const check = () => {
      if (document.hidden || Date.now() - lastCheck < 60_000) return;
      lastCheck = Date.now();
      if (registration.waiting || needsReload) showUpdate();
      registration.update().catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    window.addEventListener('online', check);
  } catch {
    // Unsupported or blocked service workers must never prevent login or financial operations.
  }
}
