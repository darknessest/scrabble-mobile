declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /** Signaling relay base URL (wss:// or https://). Unset: only the manual two-QR pairing is offered. */
  readonly VITE_RELAY_URL?: string;
}
