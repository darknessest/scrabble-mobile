// The endgame scan, run by endgame.worker.ts.

import type { DictKey } from '../app/types';
import { hasAnyMove } from '../core/movegen';
import { alphabet } from '../core/tiles';
import type { Trie } from '../core/trie';
import type { Board, Language, Tile } from '../core/types';

export interface ScanRequest {
  id: number;
  board: Board;
  racks: Tile[][];
  language: Language;
  minWordLength: number;
  dict: DictKey;
  /** The graph of `dict`, with the first request that needs it. */
  trie: Trie | null;
}

export type ScanResult = 'stuck' | 'moves' | 'unavailable';

export interface ScanReply {
  id: number;
  result: ScanResult;
}

// One list at a time: a game uses a single dictionary.
let held: { dict: DictKey; trie: Trie } | null = null;

export function scan(request: ScanRequest): ScanResult {
  try {
    const { dict } = request;
    if (request.trie) held = { dict, trie: request.trie };
    if (held?.dict !== dict) return 'unavailable';
    const { trie } = held;
    const letters = alphabet(request.language);
    const rules = { minWordLength: request.minWordLength };
    return request.racks.some((rack) => hasAnyMove(request.board, rack, trie, letters, rules)) ? 'moves' : 'stuck';
  } catch {
    return 'unavailable';
  }
}
