/// <reference types="vite/client" />

// VITE_RELAY_URL and __APP_VERSION__ are declared in src/app/env.d.ts.
interface ImportMetaEnv {
  /** Dictionary base URL; the dev server points it at its /dev-dicts middleware. */
  readonly VITE_DICT_BASE?: string;
  /** owner/repo whose `assets` branch hosts the dictionaries. */
  readonly VITE_GITHUB_REPO?: string;
}
