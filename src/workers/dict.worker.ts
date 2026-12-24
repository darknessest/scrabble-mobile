import type { DictKey } from '../app/types';
import { prepareDict } from '../dict/prepare';
import type { StoredDict } from '../dict/stored';

export type PrepareReply = { loaded: number; total: number | null } | { dict: StoredDict } | { error: string };

const reply = (message: PrepareReply, transfer: Transferable[] = []) => self.postMessage(message, { transfer });

self.onmessage = async ({ data: key }: MessageEvent<DictKey>) => {
  try {
    const dict = await prepareDict(key, (loaded, total) => reply({ loaded, total }));
    const { firstChild, lo, hi, terminal } = dict.trie;
    reply({ dict }, [firstChild, lo, hi, terminal].map((column) => column.buffer as ArrayBuffer));
  } catch (err) {
    reply({ error: err instanceof Error ? err.message : String(err) });
  }
};
