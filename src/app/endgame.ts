// Host/solo only: asks the endgame worker whether anybody can still move once the bag is empty.

import type { GameState, RuVariant } from '../core/types';
import type { ScanReply, ScanRequest, ScanResult } from '../workers/scan';

let worker: Worker | null = null;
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
    ruVariant,
    minWordLength: state.rules.minWordLength
  }).then((outcome) => {
    if (outcome === 'unavailable' && last?.result === result) last = null;
    return outcome;
  });
  last = { key, result };
  return result;
}

function run(request: ScanRequest): Promise<ScanResult> {
  const scanner = getWorker();
  if (!scanner) {
    return import('../workers/scan').then(
      ({ scan }) => scan(request),
      () => 'unavailable'
    );
  }
  return new Promise((resolve) => {
    // Only the newest request matters; an older one is answered now and its late reply ignored.
    pending?.resolve('unavailable');
    pending = { id: request.id, resolve };
    scanner.postMessage(request);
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
