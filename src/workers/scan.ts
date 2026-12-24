// The endgame scan, run by endgame.worker.ts.

import type { DictKey } from '../app/types';
import { hasAnyMove } from '../core/movegen';
import { alphabet } from '../core/tiles';
import type { Trie } from '../core/trie';
import type { Board, Language, RuVariant, Tile } from '../core/types';
import { dictKeyFor, loadDict } from '../dict/stored';

export interface ScanRequest {
  id: number;
  board: Board;
  racks: Tile[][];
  language: Language;
  ruVariant: RuVariant;
  minWordLength: number;
}

export type ScanResult = 'stuck' | 'moves' | 'unavailable';

export interface ScanReply {
  id: number;
  result: ScanResult;
}

// One list at a time: a game uses a single dictionary.
let cached: { key: DictKey; trie: Trie } | null = null;

async function trieFor(key: DictKey): Promise<Trie | null> {
  if (cached?.key !== key) {
    const stored = await loadDict(key);
    cached = stored && { key, trie: stored.trie };
  }
  return cached?.trie ?? null;
}

export async function scan(request: ScanRequest): Promise<ScanResult> {
  try {
    const trie = await trieFor(dictKeyFor(request.language, request.ruVariant));
    if (!trie) return 'unavailable';
    const letters = alphabet(request.language);
    const rules = { minWordLength: request.minWordLength };
    return request.racks.some((rack) => hasAnyMove(request.board, rack, trie, letters, rules)) ? 'moves' : 'stuck';
  } catch {
    return 'unavailable';
  }
}
