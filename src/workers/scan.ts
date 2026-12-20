// The endgame scan shared by the worker and the in-thread fallback in app/endgame.ts.

import type { DictKey } from '../app/types';
import { buildTrie, hasAnyMove, type Trie } from '../core/movegen';
import { alphabet } from '../core/tiles';
import type { Board, Language, RuVariant, Tile } from '../core/types';
import { dictKeyFor, loadWordArray } from '../dict/dictionary';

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

// One trie at a time: a game uses a single dictionary and a Russian trie is large.
let cached: { key: DictKey; trie: Promise<Trie | null> } | null = null;

async function trieFor(key: DictKey, language: Language): Promise<Trie | null> {
  if (cached?.key !== key) {
    cached = { key, trie: loadWordArray(key).then((words) => words && buildTrie(words, alphabet(language))) };
  }
  const { trie } = cached;
  const result = await trie.catch(() => null);
  // A missing or broken dictionary is looked up again next time.
  if (!result && cached?.trie === trie) cached = null;
  return result;
}

export async function scan(request: ScanRequest): Promise<ScanResult> {
  try {
    const trie = await trieFor(dictKeyFor(request.language, request.ruVariant), request.language);
    if (!trie) return 'unavailable';
    const letters = alphabet(request.language);
    const rules = { minWordLength: request.minWordLength };
    return request.racks.some((rack) => hasAnyMove(request.board, rack, trie, letters, rules)) ? 'moves' : 'stuck';
  } catch {
    return 'unavailable';
  }
}
