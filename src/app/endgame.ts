// Host/solo only: asks the endgame worker whether anybody can still move once the bag is empty.

import type { GameState, RuVariant } from '../core/types';
import { loadedTrie } from '../dict/dictionary';
import { dictKeyFor } from '../dict/stored';
import type { ScanReply, ScanRequest, ScanResult } from '../workers/scan';
import type { DictKey } from './types';

let worker: Worker | null = null;
/** The list whose graph the worker has. */
let given: DictKey | null = null;
let nextId = 1;
let pending: { id: number; resolve: (result: ScanResult) => void } | null = null;
let last: { key: string; result: Promise<ScanResult> } | null = null;

/** 'stuck' means no player has a legal move. Asked once per sessionId:moveNumber; 'unavailable' is never cached. */
export function checkStuck(state: GameState, ruVariant: RuVariant): Promise<ScanResult> {
  if (state.ended || state.bag.length > 0) return Promise.resolve('moves');
  const key = `${state.sessionId}:${state.moveNumber}`;
  if (last?.key === key) return last.result;
  const result = run({
    id: nextId++,
    board: state.board,
    racks: state.players.map((player) => state.racks[player]),
    language: state.language,
    minWordLength: state.rules.minWordLength,
    dict: dictKeyFor(state.language, ruVariant)
  }).then((outcome) => {
    if (outcome === 'unavailable' && last?.result === result) last = null;
    return outcome;
  });
  last = { key, result };
  return result;
}

function run(request: Omit<ScanRequest, 'trie'>): Promise<ScanResult> {
  const { dict } = request;
  const trie = loadedTrie(dict);
  if (!trie) return Promise.resolve('unavailable');
  const scanner = getWorker();
  if (!scanner) return Promise.resolve('unavailable'); // never on this thread: it takes too long
  return new Promise((resolve) => {
    // Only the newest request matters; an older one is answered now and its late reply ignored.
    pending?.resolve('unavailable');
    pending = { id: request.id, resolve };
    scanner.postMessage({ ...request, trie: given === dict ? null : trie } satisfies ScanRequest);
    given = dict;
  });
}

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  try {
    worker = new Worker(new URL('../workers/endgame.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  given = null;
  worker.onmessage = (event: MessageEvent<ScanReply>) => {
    if (!pending || event.data.id !== pending.id) return;
    pending.resolve(event.data.result);
    pending = null;
  };
  worker.onerror = worker.onmessageerror = () => {
    pending?.resolve('unavailable');
    pending = null;
    worker?.terminate();
    worker = null;
  };
  return worker;
}
