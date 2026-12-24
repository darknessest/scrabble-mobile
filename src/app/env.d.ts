declare const __APP_VERSION__: string;

/** Puts a theme on the page (the script in index.html). */
interface Window {
  setTheme(choice: import('./types').Theme): void;
}

interface ImportMetaEnv {
  /** Signaling relay base URL (wss:// or https://). Unset: only the manual two-QR pairing is offered. */
  readonly VITE_RELAY_URL?: string;
}
