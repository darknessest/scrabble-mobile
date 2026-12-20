// Service worker client. A new version installs in the background and waits until the user applies it.

const UPDATE_CHECK_MS = 60 * 60 * 1000;

let waiting: ServiceWorker | null = null;

/** Registers public/sw.js (production builds only) and calls `onUpdateReady` whenever a new version is waiting. */
export function registerServiceWorker(onUpdateReady: () => void): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

  const ready = (worker: ServiceWorker) => {
    waiting = worker;
    onUpdateReady();
  };

  navigator.serviceWorker
    .register(`${import.meta.env.BASE_URL}sw.js`)
    .then((reg) => {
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
  const worker = waiting;
  if (!worker) return;
  const sw = navigator.serviceWorker;
  // Another tab may have applied it already: then this page only needs the reload.
  if (sw.controller === worker || worker.state === 'activated') return location.reload();
  const onChange = () => {
    if (sw.controller !== worker) return; // a later release, not the one this button applied
    sw.removeEventListener('controllerchange', onChange);
    location.reload();
  };
  sw.addEventListener('controllerchange', onChange);
  worker.postMessage('SKIP_WAITING');
}
