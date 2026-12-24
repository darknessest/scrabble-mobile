// The room-code field: one real <input> (its text and caret invisible) lying over six wells, so every keyboard, paste menu and
// screen reader works as usual while the characters land as tiles. The input's own caret stays at the end; the well that takes
// the next character is `at`, so a wrong character is put right by tapping it, without retyping what follows.

import type { AppActions } from '../app/types';
import { h, icon } from './dom';
import { fx } from './fx';
import { once } from './motion';

const LEN = 6;
/** Crockford base32, as room codes use it (net/room.ts): no I, L, O or U. */
const CHAR = /^[0-9A-HJKMNP-TV-Z]$/;
/** The sixth character lands before the join; a correction in a full code leaves time for a second one. */
const JOIN_MS = 180;
const FIX_MS = 700;
/** Between the tiles of a pasted code (the pair screen's codeDeal stagger). */
const DEAL_MS = 40;

/** What a typed or pasted text means in a code: upper-case, O is 0, I and L are 1, spaces and hyphens do not count. */
const clean = (raw: string) => raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');

export interface CodeField {
  el: HTMLElement;
  input: HTMLElement;
  /** Empties the field, or shows `code` ready to be corrected. */
  reset(code?: string): void;
  focus(): void;
}

export function createCodeField(o: { accepts: AppActions['accepts']; join(input: string): void; onError(text: string): void }): CodeField {
  const slots: string[] = Array(LEN).fill('');
  /** The well that takes the next character: an empty one, or a filled one being replaced. LEN: none. */
  let at = 0;
  /** The input's value after the last change; the next input event is read against it. */
  let last = '';
  let timer = 0;
  let wait = JOIN_MS; // of the join on its way

  const input = h('input', {
    'aria-label': 'Room code, 6 characters',
    autocapitalize: 'characters',
    autocomplete: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'go'
  });
  const cells = slots.map(() => h('span', { class: 'w' }));
  const wells = h('span', { class: 'wells', 'aria-hidden': 'true' }, ...cells.slice(0, 3), h('span', { class: 'dash' }), ...cells.slice(3));
  const form = h('form', { class: 'cf' }, input, wells);
  // Without the async clipboard (an insecure page) the field's own paste menu still works.
  const canPaste = typeof navigator.clipboard?.readText === 'function';
  const pasteBtn = h('button', { class: 'ib', type: 'button', 'aria-label': 'Paste code', onclick: () => void fromClipboard() }, icon('paste'));
  const el = h('div', { class: 'cfrow' }, form, canPaste ? pasteBtn : null);

  const full = () => slots.every(Boolean);
  const code = () => `${slots.slice(0, 3).join('')}-${slots.slice(3).join('')}`;
  const nextEmpty = (from: number) => {
    const after = slots.indexOf('', from);
    return after >= 0 ? after : full() ? LEN : slots.indexOf('');
  };

  function paint(): void {
    cells.forEach((c, i) => c.classList.toggle('at', i === at));
    last = slots.join('');
    if (input.value !== last) input.value = last;
  }

  function setSlot(i: number, ch: string, delay = 0): void {
    slots[i] = ch;
    const tile = ch ? h('span', { class: 'lt' }, ch) : null;
    cells[i].replaceChildren(...(tile ? [tile] : []));
    if (!tile) return;
    tile.style.setProperty('--i', String(delay));
    once(tile, 'deal', 400 + delay * DEAL_MS, 'codeDeal');
  }

  /** Stops a join on its way; returns whether there was one. */
  function hold(): boolean {
    const was = timer !== 0;
    clearTimeout(timer);
    timer = 0;
    return was;
  }
  /** Joins after `ms`, unless the code is touched again or the screen is left first. */
  function joinIn(ms: number): void {
    hold();
    wait = ms;
    timer = window.setTimeout(() => {
      timer = 0;
      if (full() && !el.closest('[hidden], .out')) o.join(code());
    }, ms);
  }

  function refuse(): void {
    once(wells, 'shake', 400, 'tShake');
    fx('invalid');
  }
  function fail(): void {
    o.onError('Check the code');
    refuse();
  }

  function put(ch: string): void {
    if (!CHAR.test(ch)) o.onError(`No ${ch} in codes`);
    if (!CHAR.test(ch) || at === LEN) return refuse();
    const fixing = full();
    setSlot(at, ch);
    at = nextEmpty(at + 1);
    if (full()) joinIn(fixing ? FIX_MS : JOIN_MS);
  }
  function erase(): void {
    // Backspace takes the marked tile, else the one before the marked well.
    let i = at;
    while (i >= 0 && !slots[i]) i--;
    if (i < 0) return;
    setSlot(i, '');
    at = i;
  }

  /** More than one character at once. Text that is no code changes nothing. */
  function paste(raw: string): void {
    const kind = o.accepts(raw);
    if (kind !== 'room' && kind !== 'offer') return fail();
    const chars = [...clean(raw)];
    if (chars.length !== LEN) return o.join(raw.trim()); // a link or an offer code
    chars.forEach((ch, i) => setSlot(i, ch, i));
    at = LEN;
    joinIn(LEN * DEAL_MS + JOIN_MS);
  }
  async function fromClipboard(): Promise<void> {
    let raw: string;
    try {
      raw = await navigator.clipboard.readText();
    } catch {
      return; // the paste permission was refused
    }
    hold();
    o.onError('');
    paste(raw);
    paint();
  }

  function empty(): void {
    slots.forEach((_, i) => setSlot(i, ''));
    at = 0;
  }
  function typed(now: string): void {
    if (now === '') return empty();
    if (last.startsWith(now)) {
      for (let n = last.length - now.length; n > 0; n--) erase();
      return;
    }
    // The caret stays at the end, so new text is appended; anything else (typing over a selection, autofill) starts over.
    const appended = now.startsWith(last);
    const added = appended ? now.slice(last.length) : now;
    const chars = [...clean(added)];
    // A keyboard's own paste button arrives here too.
    if (added.length > 1 && !(chars.length <= LEN && chars.every((ch) => CHAR.test(ch)))) return paste(added);
    if (!appended) empty();
    chars.forEach(put);
  }

  input.addEventListener('input', () => {
    const joining = hold();
    o.onError('');
    typed(input.value);
    paint();
    // One key too many (a space, a doubled letter) changed nothing: the full code still joins.
    if (joining && !timer && full() && at === LEN) joinIn(wait);
  });
  input.addEventListener('paste', (e) => {
    const raw = e.clipboardData?.getData('text');
    if (raw === undefined) return;
    e.preventDefault();
    hold();
    o.onError('');
    paste(raw);
    paint();
  });
  input.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!step || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    at = Math.min(Math.max(at + step, 0), LEN);
    if (at < LEN) hold();
    paint();
  });
  // A tap marks the tile under it for replacement; anywhere else it goes on with the first empty well.
  input.addEventListener('click', (e) => {
    const i = cells.findIndex((c) => {
      const r = c.getBoundingClientRect();
      return e.clientX >= r.left && e.clientX <= r.right;
    });
    at = i >= 0 && slots[i] ? i : nextEmpty(0);
    if (at < LEN) hold(); // there is something left to correct
    input.setSelectionRange(input.value.length, input.value.length);
    paint();
  });
  // The iOS keyboard pans the visual viewport; put the fixed screen back where it belongs.
  input.addEventListener('blur', () => window.scrollTo(0, 0));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    hold();
    if (full()) o.join(code());
    else fail();
  });
  paint();

  return {
    el,
    input,
    reset(value = '') {
      hold();
      const chars = clean(value);
      slots.forEach((_, i) => setSlot(i, chars[i] ?? '', i));
      at = nextEmpty(0);
      paint();
    },
    focus: () => input.focus({ preventScroll: true })
  };
}
