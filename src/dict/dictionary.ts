// Dictionaries: gzipped JSON entry lists on the assets branch, flattened once into an uppercase newline-joined
// word list stored in IndexedDB ('dicts' store: `${key}` = words, `${key}:meta` = DictMeta).

import type { Language, RuVariant, WordList } from '../core/types';
import type { DictKey } from '../app/types';
import { idbDelete, idbGet, idbPut, LEGACY_DICT_PREFIX } from '../storage/db';

/** Bumped whenever the stored word format changes; older entries count as missing and are downloaded again. */
const FORMAT = 2;
const KEYS: DictKey[] = ['en', 'ru', 'ru-strict'];
const LANGUAGE: Record<DictKey, Language> = { en: 'en', ru: 'ru', 'ru-strict': 'ru' };
const WORD: Record<Language, RegExp> = { en: /^[A-Z]{2,15}$/, ru: /^[А-ЯЁ]{2,15}$/ };

const BASE_URL = (
  import.meta.env.VITE_DICT_BASE ||
  `https://raw.githubusercontent.com/${import.meta.env.VITE_GITHUB_REPO || 'darknessest/scrabble-mobile'}/assets/dicts`
).replace(/\/$/, '');

interface DictMeta {
  format: number;
  words: number;
  savedAt: number;
}

/** A `Set` already satisfies this; it is not exposed as one so callers cannot mutate it. */
export type LoadedDict = WordList & { readonly size: number };

/** Bytes of the compressed download received so far; `total` is null when the server sends no Content-Length. */
export type DictProgress = (loaded: number, total: number | null) => void;

const inMemory = new Map<DictKey, LoadedDict>();
const inFlight = new Map<DictKey, Promise<LoadedDict>>();
const adopting = new Map<DictKey, Promise<DictMeta | null>>();

export function dictKeyFor(language: Language, ruVariant: RuVariant): DictKey {
  if (language === 'en') return 'en';
  return ruVariant === 'strict' ? 'ru-strict' : 'ru';
}

export type DictStatus = Record<DictKey, { ready: boolean; words?: number }>;

/** Reads only the small metadata records, never the word data. */
export async function dictStatus(): Promise<DictStatus> {
  const status = {} as DictStatus;
  for (const key of KEYS) {
    const meta = await readMeta(key);
    status[key] = meta ? { ready: true, words: meta.words } : { ready: false };
  }
  return status;
}

export function ensureDict(key: DictKey, onProgress?: DictProgress): Promise<LoadedDict> {
  const ready = inMemory.get(key);
  if (ready) return Promise.resolve(ready);
  return shared(key, async () => {
    // Storage may be blocked altogether: the list is then downloaded for this page alone.
    const stored = await loadWordArray(key).catch(() => null);
    return stored ? new Set(stored) : download(key, onProgress);
  });
}

/** IndexedDB only (no download); used by the endgame worker, which has its own module instance. */
export async function loadWordArray(key: DictKey): Promise<string[] | null> {
  if (!(await readMeta(key))) return null;
  const text = await idbGet<string>('dicts', key);
  return typeof text === 'string' && text.length > 0 ? text.split('\n') : null;
}

async function readMeta(key: DictKey): Promise<DictMeta | null> {
  const meta = await idbGet<DictMeta>('dicts', `${key}:meta`);
  if (meta?.format === FORMAT) return meta;
  let pending = adopting.get(key);
  if (!pending) {
    pending = adoptLegacy(key).finally(() => adopting.delete(key));
    adopting.set(key, pending);
  }
  return pending;
}

/**
 * Converts the previous app's copy of this dictionary, parked by the IndexedDB upgrade, so an offline first run keeps it.
 * That app stored the downloaded entry array as a JSON string; its plain-text fallback lists are not dictionaries and are
 * dropped. Unreadable data is dropped; a failed write keeps the parked copy for the next read to retry.
 */
async function adoptLegacy(key: DictKey): Promise<DictMeta | null> {
  const legacyKey = LEGACY_DICT_PREFIX + key;
  const raw = await idbGet<unknown>('dicts', legacyKey);
  if (raw === undefined) return null;
  let words: Set<string> | null = null;
  try {
    words = flatten(typeof raw === 'string' ? JSON.parse(raw) : raw, LANGUAGE[key]);
  } catch (err) {
    console.warn(`[dict] dropping the previous app's ${key}`, err);
  }
  if (!words?.size) {
    await idbDelete('dicts', legacyKey).catch(() => undefined);
    return null;
  }
  try {
    return await store(key, words); // removes the parked copy once stored
  } catch (err) {
    // Keep the parked copy (e.g. quota): the next read retries the conversion.
    console.warn(`[dict] could not convert the previous app's ${key}`, err);
    return null;
  }
}

function shared(key: DictKey, load: () => Promise<LoadedDict>): Promise<LoadedDict> {
  let pending = inFlight.get(key);
  if (!pending) {
    pending = load()
      .then((dict) => {
        // At most one dictionary per language in memory: 'ru' and 'ru-strict' are never needed together.
        for (const other of KEYS) if (LANGUAGE[other] === LANGUAGE[key]) inMemory.delete(other);
        inMemory.set(key, dict);
        return dict;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return pending;
}

async function download(key: DictKey, onProgress?: DictProgress): Promise<LoadedDict> {
  const res = await fetch(`${BASE_URL}/${key}.json.gz`);
  if (!res.ok || !res.body) throw new Error(`Dictionary ${key}: HTTP ${res.status}`);
  const total = Number(res.headers.get('Content-Length')) || null;
  let loaded = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        onProgress?.(loaded, total);
        controller.enqueue(chunk);
      },
    }),
  );
  const json = await new Response(counted.pipeThrough(new DecompressionStream('gzip'))).text();
  const words = flatten(JSON.parse(json), LANGUAGE[key]);
  if (words.size === 0) throw new Error(`Dictionary ${key}: no words`);

  try {
    await store(key, words);
  } catch (err) {
    // The game can still use the downloaded list this session; it is fetched again next time.
    console.warn(`[dict] could not store ${key}`, err);
  }
  return words;
}

/** Words first, metadata last: the metadata record is what marks the dictionary as present. */
async function store(key: DictKey, words: Set<string>): Promise<DictMeta> {
  const meta: DictMeta = { format: FORMAT, words: words.size, savedAt: Date.now() };
  await idbPut('dicts', key, [...words].join('\n'));
  await idbPut('dicts', `${key}:meta`, meta);
  // Converted or freshly downloaded: either way the previous app's parked copy is no longer needed.
  await idbDelete('dicts', LEGACY_DICT_PREFIX + key).catch(() => undefined);
  return meta;
}

interface Entry {
  word?: unknown;
  plural?: unknown;
  base?: unknown;
  forms?: unknown;
}

function flatten(entries: unknown, language: Language): Set<string> {
  if (!Array.isArray(entries)) throw new Error('Dictionary: expected a JSON array');
  const pattern = WORD[language];
  const words = new Set<string>();
  const add = (w: unknown) => {
    if (typeof w !== 'string') return;
    const upper = w.toUpperCase();
    if (pattern.test(upper)) words.add(upper);
  };
  for (const e of entries as Entry[]) {
    add(e.word);
    add(e.plural);
    add(e.base);
    if (Array.isArray(e.forms)) e.forms.forEach(add);
  }
  return words;
}
