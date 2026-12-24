// What a sighted player sees happen on the table, said by one polite live region in the root: moves, turns, the tiles I drew, the
// connection, my last seconds, and the word I am building. Toasts, the countdown and rule changes have their own live regions.

import type { AppState } from '../app/types';
import { errorText } from '../app/errors';
import { dictKeyFor } from '../dict/dictionary';
import { h } from './dom';
import type { UiEvent } from './events';
import { nameOf, points, tileCount } from './format';

/** The word is judged aloud once no tile has moved for this long (ms). */
const QUIET_MS = 500;
/** What was said is gone again after this long (ms), so nobody finds old news when reading through the page. */
const FORGET_MS = 6000;
/** My own clock is called out as it passes these (seconds). */
const WARN_S = [30, 10];

export interface Announcer {
  el: HTMLElement;
  /** Says what this render's events mean, at once: the animations are still running. */
  update(s: AppState, ev: UiEvent[]): void;
  /** Follows my turn's clock; called with the frames that draw it. */
  tick(s: AppState, now: number): void;
  /** Says a line of its own: what the next press of an armed button does, a letter I do not hold. */
  say(line: string): void;
}

/** The turns that were just played, then my new tiles, then whose turn it is. Same words as the store's toasts (see update). */
function sentences(s: AppState, ev: UiEvent[]): (string | null)[] {
  const turns = ev.filter((e) => e.t === 'move' || e.t === 'pass' || e.t === 'exchange');
  // One event per new history entry, in order (events.ts).
  const entries = (turns.length && s.view?.history.slice(-turns.length)) || [];
  const friend = nameOf(s, s.opponent);
  const mine = s.view?.currentPlayer === s.me;
  return [
    ...turns.map((e, i) => {
      const who = e.by === 'me' ? 'You' : nameOf(s, e.player);
      if (e.t === 'exchange') return e.by === 'me' ? `You swapped ${tileCount(e.count)}` : `${who} swapped ${tileCount(e.count)}`;
      if (e.t === 'pass') return !e.timeout ? `${who} passed` : e.by === 'me' ? "Time's up: turn passed" : `${who} ran out of time`;
      const entry = entries[i];
      return `${who} played ${entry?.type === 'move' ? entry.words[0] : 'a word'}, ${points(e.score)}${e.bingo ? ', bingo' : ''}`;
    }),
    ...ev.map((e) => (e.t === 'draw' ? `You drew ${tileCount(e.ids.length)}` : null)),
    ...ev.map((e) => {
      switch (e.t) {
        case 'turn':
          return e.mine ? 'Your turn' : null;
        case 'deal':
          return e.silent || s.role === 'solo' ? null : mine ? 'Your turn' : `${friend} starts`;
        case 'ready':
          return e.by === 'them' ? `${friend} is ready` : null;
        case 'link':
          // Leaving on purpose has its own toast; the drop that follows is no news.
          return e.status === 'restored' ? 'Connected' : e.status === 'lost' && !s.gone ? 'Connection lost' : null;
        default:
          return null;
      }
    })
  ];
}

/** The word in progress: its points, or why it does not count yet. */
function verdict(s: AppState): string | null {
  const ev = s.local.evaluation;
  const set = s.session?.settings;
  if (!ev || !set) return null;
  if (ev.ok) return `${ev.words[0]?.word ?? ''}, ${points(ev.score)}`;
  return errorText(ev.error, ev.word, s.dicts[dictKeyFor(set.language, set.ruVariant)].state);
}

export function createAnnouncer(): Announcer {
  const el = h('div', { class: 'vh', role: 'status', 'aria-live': 'polite' });
  let state: AppState | null = null;
  let toastId = 0;
  let selected: string | null = null;
  let plan = '';
  let quiet = 0;
  let forget = 0;
  let wished = false;
  let clock = { turn: '', left: 0 };

  function say(...lines: (string | null)[]): void {
    // A set: at Go the deal and the turn may say the same.
    const text = [...new Set(lines.filter(Boolean))].join('. ');
    // A fresh node each time: the same sentence twice in a row is still news.
    if (!text) return;
    el.replaceChildren(h('p', {}, `${text}.`));
    clearTimeout(forget);
    forget = window.setTimeout(() => el.replaceChildren(), FORGET_MS);
  }

  return {
    el,
    say: (line) => say(line),
    update(s, ev) {
      state = s;
      // A toast of this render is read out on its own.
      const toasts = s.ui.toasts.filter((t) => t.id > toastId).map((t) => t.text);
      toastId = s.ui.toasts.reduce((m, t) => Math.max(m, t.id), toastId);
      const wish = !!s.opponent && !!s.session?.rematch[s.opponent];
      const tile = s.local.selected === selected ? undefined : s.view?.rack.find((t) => t.id === s.local.selected);
      say(
        ...sentences(s, ev).filter((line) => line === null || !toasts.includes(line)),
        wish && !wished ? `${nameOf(s, s.opponent)} wants a rematch` : null,
        tile ? `${tile.letter || 'Blank'} selected` : null
      );
      wished = wish;
      selected = s.local.selected;

      const now = s.local.placements.map((p) => `${p.tileId}@${p.x},${p.y}${p.letter}`).join();
      if (now === plan) return;
      plan = now;
      clearTimeout(quiet);
      if (now) quiet = window.setTimeout(() => state && say(verdict(state)), QUIET_MS);
    },
    tick(s, now) {
      const v = s.view;
      const ends = s.clock.turnEndsAt;
      if (!v || v.ended || ends === null || !s.session?.started || v.currentPlayer !== s.me) return;
      const left = (ends - now) / 1000;
      const turn = `${v.sessionId}:${v.moveNumber}`;
      // A turn picked up with less left (a resume) is not warned about what has already passed.
      const passed = turn === clock.turn ? WARN_S.filter((w) => clock.left > w && left <= w).pop() : undefined;
      clock = { turn, left };
      if (passed) say(`${passed} seconds left`);
    }
  };
}
