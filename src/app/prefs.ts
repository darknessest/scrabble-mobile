import type { AppDeps } from './deps';
import { NAME_MAX } from './types';
import type { AppState, SessionSettings } from './types';

type Prefs = AppState['prefs'];

const KEY = 'scrabble.prefs';
const BEST_KEY = 'scrabble.best';

export function sanitizePrefs(raw: unknown): Prefs {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const t = (p.timer && typeof p.timer === 'object' ? p.timer : {}) as Record<string, unknown>;
  return {
    name: typeof p.name === 'string' ? p.name.slice(0, NAME_MAX) : '',
    language: p.language === 'ru' ? 'ru' : 'en',
    ruVariant: p.ruVariant === 'strict' ? 'strict' : 'full',
    minWordLength: clampInt(p.minWordLength, 2, 15, 2),
    timer: {
      enabled: typeof t.enabled === 'boolean' ? t.enabled : true,
      seconds: clampInt(t.seconds, 60, 600, 300),
    },
    sound: typeof p.sound === 'boolean' ? p.sound : false, // opt-in: a fresh install is silent until Sound is switched on
    haptics: typeof p.haptics === 'boolean' ? p.haptics : true,
    scoreFlight: typeof p.scoreFlight === 'boolean' ? p.scoreFlight : true,
    theme: p.theme === 'light' || p.theme === 'dark' ? p.theme : 'auto',
  };
}

/** The rules part of prefs with the same clamps (min word 2..15, timer 60..600 s), for session settings. */
export function sanitizeSettings(raw: unknown): SessionSettings {
  const { language, ruVariant, minWordLength, timer } = sanitizePrefs(raw);
  return { language, ruVariant, minWordLength, timer };
}

/** The saved prefs; `now` when there are none, or when storage is blocked. */
export function loadPrefs(store: AppDeps['prefs'], now: Prefs = sanitizePrefs(null)): Prefs {
  try {
    const saved = store.getItem(KEY);
    return saved === null ? now : sanitizePrefs(JSON.parse(saved));
  } catch {
    return now;
  }
}

export function savePrefs(store: AppDeps['prefs'], prefs: Prefs): void {
  try {
    store.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Storage blocked or full: the prefs still apply for this visit.
  }
}

/** Best solo scores by `${DictKey}:${minWordLength}`. */
export function loadBest(store: AppDeps['prefs']): AppState['best'] {
  try {
    const raw: unknown = JSON.parse(store.getItem(BEST_KEY) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter(([, score]) => Number.isFinite(score)));
  } catch {
    return {};
  }
}

export function saveBest(store: AppDeps['prefs'], best: AppState['best']): void {
  try {
    store.setItem(BEST_KEY, JSON.stringify(best));
  } catch {
    // Storage blocked or full: the record still counts for this visit.
  }
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}
