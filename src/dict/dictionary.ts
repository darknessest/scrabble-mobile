// The word lists on this device. Each is a graph (core/trie.ts) that is read from IndexedDB in one piece (dict/stored.ts). Making
// one, from a download or from what an earlier version left, takes a phone seconds: dict/prepare.ts does that in a worker.

import { alphabet } from '../core/tiles';
import { hasWord, type Trie } from '../core/trie';
import type { WordList } from '../core/types';
import type { DictKey } from '../app/types';
import { idbAtomic, idbGet, idbHas, LEGACY_DICT_PREFIX } from '../storage/db';
import type { DictProgress } from './prepare';
import type { PrepareReply } from '../workers/dict.worker';
import { graphKey, LANGUAGE, loadDict, metaKey, TEXT_FORMAT, type DictMeta, type StoredDict } from './stored';

const KEYS: DictKey[] = ['en', 'ru', 'ru-strict'];

/** The text a graph was made from stays this long: a window of the version before may still be open, or that version come back. */
const KEEP_TEXT_MS = 7 * 24 * 3600_000;

export type LoadedDict = WordList & { readonly size: number; readonly trie: Trie };

const inMemory = new Map<DictKey, LoadedDict>();
const inFlight = new Map<DictKey, Promise<LoadedDict>>();

export type DictStatus = Record<DictKey, { ready: boolean; words?: number }>;

/** Which lists this device has, in whatever form. Reads only the small metadata records, never the words. */
export async function dictStatus(): Promise<DictStatus> {
  const status = {} as DictStatus;
  await Promise.all(
    KEYS.map(async (key) => {
      const [graph, old] = await Promise.all([graphKey(key), key].map((k) => idbGet<DictMeta>('dicts', metaKey(k))));
      if (graph && old && Date.now() - graph.savedAt > KEEP_TEXT_MS) dropText(key);
      const meta = graph ?? (old?.format === TEXT_FORMAT ? old : null);
      status[key] = meta ? { ready: true, words: meta.words } : { ready: await idbHas('dicts', LEGACY_DICT_PREFIX + key) };
    }),
  );
  return status;
}

function dropText(key: DictKey): void {
  void idbAtomic('dicts', async (s) => {
    s.delete(key);
    s.delete(metaKey(key));
  }).catch(() => undefined); // the next start tries again
}

/** The graph of a list that is in memory; null until ensureDict() has brought it there. */
export const loadedTrie = (key: DictKey): Trie | null => inMemory.get(key)?.trie ?? null;

export function ensureDict(key: DictKey, onProgress?: DictProgress): Promise<LoadedDict> {
  const ready = inMemory.get(key);
  if (ready) return Promise.resolve(ready);
  let pending = inFlight.get(key);
  if (!pending) {
    // Storage may be blocked altogether: the list is then downloaded for this page alone.
    pending = loadDict(key)
      .catch(() => null)
      .then((stored) => stored ?? prepare(key, onProgress))
      .then(({ trie, words }) => {
        const letters = alphabet(LANGUAGE[key]);
        const dict = { size: words, trie, has: (word: string) => hasWord(trie, word, letters) };
        inMemory.set(key, dict);
        return dict;
      })
      .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return pending;
}

/** Has the list converted or downloaded, and stored, by a worker that lives only for this. */
function prepare(key: DictKey, onProgress?: DictProgress): Promise<StoredDict> {
  const worker = new Worker(new URL('../workers/dict.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<StoredDict>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<PrepareReply>) => {
      if ('loaded' in data) onProgress?.(data.loaded, data.total);
      else if ('dict' in data) resolve(data.dict);
      else reject(new Error(data.error));
    };
    worker.onerror = (e) => reject(new Error(e.message || 'the worker did not start'));
    worker.postMessage(key);
  }).finally(() => worker.terminate());
}
