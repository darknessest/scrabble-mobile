// Service worker client. A new version installs in the background and waits until the user applies it.

const UPDATE_CHECK_MS = 60 * 60 * 1000;

let waiting: ServiceWorker | null = null;
let reloading = false;

const reload = () => {
  if (reloading) return;
  reloading = true;
  location.reload(); // pagehide persists the game first
};

/** Registers public/sw.js (production builds only) and calls `onUpdateReady` whenever a new version is waiting. */
export function registerServiceWorker(onUpdateReady: () => void): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

  // Activating a new version (from any tab) deletes the old build's caches, so every tab reloads onto the new build.
  // Only the first install claiming a page that loaded before any worker existed keeps running.
  let firstClaim = !navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (firstClaim) firstClaim = false;
    else reload();
  });

  const ready = (worker: ServiceWorker) => {
    waiting = worker;
    onUpdateReady();
  };

  navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((reg) => {
      // Uncontrolled but already installed (hard reload): any later claim is a new version.
      if (reg.active) firstClaim = false;
      if (reg.waiting) ready(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const worker = reg.installing;
        worker?.addEventListener('statechange', () => {
          // With no active worker this is the first install, which activates on its own.
          if (worker.state === 'installed' && reg.active) ready(worker);
        });
      });

      let lastCheck = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - lastCheck < UPDATE_CHECK_MS) return;
        lastCheck = Date.now();
        reg.update().catch((err: unknown) => console.warn('[sw] update check failed', err));
      });
    })
    .catch((err: unknown) => console.warn('[sw] registration failed', err));
}

/** Activates the waiting version and reloads once it controls the page. */
export function applyUpdate(): void {
  if (!waiting) return;
  navigator.serviceWorker.addEventListener('controllerchange', reload, { once: true });
  waiting.postMessage('SKIP_WAITING');
}
