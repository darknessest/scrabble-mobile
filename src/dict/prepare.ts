// Makes the stored form of a word list, for dict.worker.ts: from what an earlier version of the app left on this device, or else
// from the gzipped JSON entry list on the assets branch.

import type { DictKey } from '../app/types';
import { alphabet } from '../core/tiles';
import { buildTrie } from '../core/trie';
import type { Language } from '../core/types';
import { idbAtomic, idbDelete, idbGet, LEGACY_DICT_PREFIX } from '../storage/db';
import { graphKey, LANGUAGE, loadDict, metaKey, TEXT_FORMAT, type DictMeta, type StoredDict } from './stored';

/** Bytes of the compressed download received so far; `total` is null when the server sends no Content-Length. */
export type DictProgress = (loaded: number, total: number | null) => void;

const WORD: Record<Language, RegExp> = { en: /^[A-Z]{2,15}$/, ru: /^[А-ЯЁ]{2,15}$/ };

const BASE_URL = (
  import.meta.env.VITE_DICT_BASE ||
  `https://raw.githubusercontent.com/${import.meta.env.VITE_GITHUB_REPO || 'darknessest/scrabble-mobile'}/assets/dicts`
).replace(/\/$/, '');

export async function prepareDict(key: DictKey, onProgress: DictProgress): Promise<StoredDict> {
  // Another tab may have made it meanwhile. Storage may be blocked: then there is nothing to find.
  const ready = await loadDict(key).catch(() => null);
  if (ready) return ready;
  const words = (await fromText(key).catch(() => null)) ?? (await fromLegacy(key).catch(() => null)) ?? (await download(key, onProgress));
  const dict: StoredDict = { words: words.size, trie: buildTrie(words, alphabet(LANGUAGE[key])) };
  try {
    await store(key, dict);
  } catch (err) {
    // A full device: the game can still use the list this session, and it is made again next time.
    console.warn(`[dict] could not store ${key}`, err);
  }
  return dict;
}

/** A text it was made from stays for a while: see KEEP_TEXT_MS in dictionary.ts. */
function store(key: DictKey, dict: StoredDict): Promise<void> {
  const meta: DictMeta = { words: dict.words, savedAt: Date.now() };
  return idbAtomic('dicts', async (s) => {
    s.delete(LEGACY_DICT_PREFIX + key);
    s.put(dict, graphKey(key));
    s.put(meta, metaKey(graphKey(key)));
  });
}

/** Version 2 of the stored form: the words, one a line. */
async function fromText(key: DictKey): Promise<Set<string> | null> {
  const meta = await idbGet<DictMeta>('dicts', metaKey(key));
  const text = meta?.format === TEXT_FORMAT ? await idbGet<unknown>('dicts', key) : null;
  return typeof text === 'string' && text.length > 0 ? new Set(text.split('\n')) : null;
}

/**
 * The previous app's copy, parked by the IndexedDB upgrade, so an offline first run keeps it. That app stored the downloaded entry
 * array as a JSON string; its plain-text fallback lists are not dictionaries. Unreadable data is dropped.
 */
async function fromLegacy(key: DictKey): Promise<Set<string> | null> {
  const raw = await idbGet<unknown>('dicts', LEGACY_DICT_PREFIX + key);
  if (raw === undefined) return null;
  try {
    const words = flatten(typeof raw === 'string' ? JSON.parse(raw) : raw, LANGUAGE[key]);
    if (words.size > 0) return words;
  } catch (err) {
    console.warn(`[dict] dropping the previous app's ${key}`, err);
  }
  await idbDelete('dicts', LEGACY_DICT_PREFIX + key);
  return null;
}

async function download(key: DictKey, onProgress: DictProgress): Promise<Set<string>> {
  const res = await fetch(`${BASE_URL}/${key}.json.gz`);
  if (!res.ok || !res.body) throw new Error(`Dictionary ${key}: HTTP ${res.status}`);
  const total = Number(res.headers.get('Content-Length')) || null;
  let loaded = 0;
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        onProgress(loaded, total);
        controller.enqueue(chunk);
      },
    }),
  );
  const json = await new Response(counted.pipeThrough(new DecompressionStream('gzip'))).text();
  const words = flatten(JSON.parse(json), LANGUAGE[key]);
  if (words.size === 0) throw new Error(`Dictionary ${key}: no words`);
  return words;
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
