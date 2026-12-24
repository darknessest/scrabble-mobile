import type { AppActions, AppState, DictKey, Theme } from '../app/types';
import type { Language } from '../core/types';
import { alphabet } from '../core/tiles';
import { attr, byKey, enter, focused, focusOn, h, icon, leaving, list, show, text } from './dom';
import { entryNodes, mmss, nameOf, nextSecond, num, scoreRows, seats, tallied, unseen } from './format';
import { canVibrate, fx, primeAudio } from './fx';
import type { IconName } from './icons';
import { animate, EASE_OUT, once, reduced, watchReduced } from './motion';
import { createRules } from './rules';

const DICTS: [DictKey, string][] = [
  ['en', 'EN'],
  ['ru', 'RU'],
  ['ru-strict', 'RU strict']
];

const THEMES: [Theme, string][] = [
  ['auto', 'Auto'],
  ['light', 'Light'],
  ['dark', 'Dark']
];

export interface SheetView {
  el: HTMLElement;
  update(s: AppState): void;
}

/** The exit (220 ms in sheets.css) and a frame of slack; then the sheet is hidden. */
const EXIT_MS = 240;
/** Swipe down: dismiss past this share of the sheet's height, or on a downward flick faster than FLICK px/ms. */
const DISMISS_AT = 0.3;
const FLICK = 0.5;
const SPRING_MS = 220;
/** Landscape shows a side sheet (the media query in flow.css); it slides out right and has no swipe-down. */
const side = typeof matchMedia === 'function' ? matchMedia('(min-aspect-ratio: 21/20)') : null;

/** `row` is the header: it stays at the top while the rest scrolls, and gets the close button. */
function sheet(label: string, onClose: () => void, row: HTMLElement, ...body: (Node | null)[]) {
  const closeBtn = h('button', { class: 'ib dark', 'aria-label': 'Close', onclick: onClose }, icon('x'));
  row.append(closeBtn);
  const head = h('div', { class: 'shead' }, h('div', { class: 'grab' }), row);
  const section = h('section', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: -1 }, head, ...body);
  const scrim = h('button', { class: 'scrim', tabindex: -1, 'aria-label': 'Close', onclick: onClose });
  const el = h('div', { class: 'ov', hidden: true }, scrim, section);
  const exit = leaving(el, EXIT_MS);
  let opener: Element | null = null;
  let open = false;

  // A line under the header once something has gone beneath it.
  section.addEventListener('scroll', () => head.classList.toggle('under', section.scrollTop > 0), { passive: true });

  /** How far off its place the sheet is right now (px), whatever has it there: a slide, a drag, an exit. */
  const offset = () => {
    const [a, b] = [section.getBoundingClientRect(), el.getBoundingClientRect()];
    return Math.max(0, side?.matches ? a.right - b.right : a.bottom - b.bottom);
  };
  const moveTo = (px: number) => (section.style.translate = !px ? '' : side?.matches ? `${px}px 0` : `0 ${px}px`);

  /**
   * Shows or hides the sheet; returns true on the render that opens it. Closing slides it away (input passes through meanwhile)
   * and gives focus back to the opener at once; reopening mid-exit slides it back from where it is.
   */
  const toggle = (next: boolean, first: HTMLElement | null = closeBtn): boolean => {
    if (next === open) return false;
    open = next;
    if (next) {
      const from = exit.running() ? [`${offset()}px`, getComputedStyle(scrim).opacity] : null;
      exit.cancel();
      // Drops any drag offset left from a swipe the sheet closed under.
      moveTo(0);
      scrim.style.opacity = '';
      for (const [node, value] of [[section, from?.[0]], [scrim, from?.[1]]] as const) {
        if (value) node.style.setProperty('--from', value);
        else node.style.removeProperty('--from');
      }
      if (!el.contains(document.activeElement)) opener = focused();
      show(el, true);
      section.scrollTop = 0;
      once(section, 'in', 600);
      enter(section, first);
      return true;
    }
    if (opener instanceof HTMLElement && (el.contains(document.activeElement) || document.activeElement === document.body)) {
      focusOn(opener);
    }
    // The exit goes on from wherever the entrance (or the finger) had it.
    moveTo(offset());
    scrim.style.opacity = getComputedStyle(scrim).opacity;
    section.classList.remove('in');
    exit.start();
    return false;
  };

  swipeToDismiss(section, scrim, onClose, () => open, offset);
  return { el, section, closeBtn, toggle, isOpen: () => open };
}

/**
 * Drag the header down to dismiss: the sheet follows the finger (upward pull rubber-banded), the scrim fades with it; on release
 * it closes past DISMISS_AT of its height or on a flick, otherwise it springs back.
 */
function swipeToDismiss(section: HTMLElement, scrim: HTMLElement, onClose: () => void, isOpen: () => boolean, offset: () => number): void {
  let swallowClick = false;
  let spring: Animation[] = [];

  section.addEventListener(
    'click',
    (e) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true
  );
  section.addEventListener('keydown', () => (swallowClick = false));

  section.addEventListener('pointerdown', (down) => {
    swallowClick = false;
    if (!down.isPrimary || down.button !== 0 || side?.matches || !isOpen()) return;
    if (!(down.target instanceof Element && down.target.closest('.shead'))) return;

    const height = section.offsetHeight || 1;
    let dragging = false;
    /** Where the sheet was when the drag took it over (it may still be sliding in). */
    let base = 0;
    let dy = 0;
    // Recent samples for the release velocity.
    let samples: { y: number; t: number }[] = [{ y: down.clientY, t: down.timeStamp }];

    const detach = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };

    const move = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      // Closed some other way under the finger (Back, a new turn): the exit owns the sheet now, and a hidden sheet must not
      // keep a drag offset for its next opening.
      if (!isOpen()) {
        detach();
        swallowClick = dragging;
        return;
      }
      const moved = e.clientY - down.clientY;
      if (!dragging) {
        if (Math.abs(moved) < 6) return;
        dragging = true;
        base = offset();
        section.classList.remove('in');
        for (const a of spring) a.cancel();
        spring = [];
        try {
          section.setPointerCapture(e.pointerId);
        } catch {
          // The pointer is already gone; the window listeners still see its end.
        }
      }
      const raw = base + moved;
      dy = raw < 0 ? raw * 0.2 : raw;
      section.style.translate = `0 ${dy}px`;
      scrim.style.opacity = String(Math.max(0, 1 - Math.max(0, dy) / height));
      samples.push({ y: e.clientY, t: e.timeStamp });
      samples = samples.filter((p) => e.timeStamp - p.t <= 100);
    };

    const end = (e: PointerEvent) => {
      if (e.pointerId !== down.pointerId) return;
      detach();
      if (!dragging) return;
      swallowClick = true;
      // The sheet closed some other way meanwhile: its exit animation takes it from here.
      if (!isOpen()) return;
      const first = samples[0];
      const dt = e.timeStamp - first.t;
      const speed = dt > 0 ? (e.clientY - first.y) / dt : 0;
      if (e.type === 'pointerup' && dy > 0 && (dy > height * DISMISS_AT || speed > FLICK)) {
        // The store closes the sheet on the next frame; the exit slides on from where the finger let go.
        onClose();
        window.setTimeout(() => {
          if (isOpen()) springBack();
        }, 300);
      } else springBack();
    };

    const springBack = () => {
      const from = section.style.translate;
      const fade = scrim.style.opacity;
      section.style.translate = '';
      scrim.style.opacity = '';
      if (reduced() || !from) return;
      const opts = { duration: SPRING_MS, easing: EASE_OUT };
      spring = [
        animate(section, [{ translate: from }, { translate: '0 0' }], opts),
        fade ? animate(scrim, [{ opacity: fade }, { opacity: '1' }], opts) : null
      ].filter((a): a is Animation => a !== null);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  });
}

let noteIds = 0;

/**
 * A Menu row with a native switch (<input type=checkbox switch>, so iOS 18+ gives its own haptic on the tap). `note`: a muted
 * line under the label, hidden until showHint, that then also describes the switch to screen readers (its name stays `label`).
 */
function switchRow(name: IconName, label: string, onToggle: (on: boolean, input: HTMLInputElement) => void, note?: string) {
  const input = h('input', { type: 'checkbox', switch: true, role: 'switch', class: 'swi' });
  // Where the browser draws switches itself (Safari 17.4+), keep its control and only tint it.
  if ('switch' in input) input.classList.add('native');
  input.addEventListener('click', () => onToggle(input.checked, input));
  const hint = note ? h('small', { class: 'swn', id: `swn${++noteIds}`, hidden: true }, note) : null;
  if (hint) attr(input, 'aria-label', label);
  const row = h('label', { class: 'line swl' }, icon(name), h('span', {}, label, hint), input);
  /** The note describes the switch only while it shows: a hidden element would still be read out when referenced. */
  const showHint = (on: boolean) => {
    if (!hint) return;
    show(hint, on);
    attr(input, 'aria-describedby', on ? hint.id : null);
  };
  return { row, input, showHint };
}

/** The Menu's theme row: three radio buttons drawn as one segment, the chosen one a tile. */
function themeRow(onPick: (theme: Theme) => void) {
  const pick = (value: Theme) => {
    // Safari shows no focus ring on a radio button that the arrow keys went to.
    group.classList.toggle('keyed', byKey());
    onPick(value);
  };
  const inputs = THEMES.map(([value]) => h('input', { type: 'radio', name: 'theme', value, onchange: () => pick(value) }));
  const group = h('span', { class: 'thm' }, ...THEMES.map(([, label], i) => h('label', {}, inputs[i], label)));
  const row = h('div', { class: 'line', role: 'radiogroup', 'aria-label': 'Theme' }, icon('moon'), h('span', { 'aria-hidden': 'true' }, 'Theme'), group);
  return { row, set: (theme: Theme) => inputs.forEach((el) => (el.checked = el.value === theme)) };
}

/** The Menu's head: trouble with the connection first, then whose turn it is (mine, or the friend's name). */
function headline(s: AppState): { text: string; dot: string; clock?: boolean } {
  if (s.screen !== 'game') return s.diag.online ? { text: 'Online', dot: 'ok' } : { text: 'Offline', dot: '' };
  if (s.role === 'solo') return { text: 'Solo game', dot: '' };
  const who = nameOf(s, s.opponent);
  if (s.gone) return { text: `${who} left`, dot: '' };
  switch (s.link.status) {
    case 'connected': {
      const mine = !!s.view && !s.view.ended && !!s.session?.started && s.view.currentPlayer === s.me;
      return mine ? { text: 'Your turn', dot: 'warn', clock: true } : { text: who, dot: 'ok' };
    }
    case 'waiting':
      return { text: `Waiting for ${who}…`, dot: 'warn pulse' };
    case 'connecting':
    case 'reconnecting':
      return { text: `Reconnecting to ${who}…`, dot: 'warn pulse' };
    default:
      return { text: 'Not connected', dot: 'bad' };
  }
}

function wordsCount(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

export function createMenu(a: AppActions): SheetView & { tick(s: AppState, now: number): number } {
  const headDot = h('span', { class: 'dot' });
  const headText = h('span');
  const clock = h('span', { class: 'hclk' });
  const head = h('div', { class: 'srow' }, h('span', { class: 'conn' }, headDot, headText), clock);
  // A new version waits: the first thing in the Menu. (Advanced has the same button beside the version.)
  const updateRow = h('button', { class: 'line upd', onclick: () => a.applyUpdate() }, icon('again'), h('span', {}, 'Update'), h('span', { class: 'dot warn' }));
  const padHead = h('tr');
  const padBody = h('tbody');
  const pad = h('table', { class: 'pad', 'aria-label': 'Score sheet' }, h('thead', {}, padHead), padBody);
  const rules = createRules({ layout: 'session', tone: 'paper', onChange: () => {} });
  // Sound on: unlock audio inside this very click (iOS needs the gesture) and play the preview.
  const sound = switchRow('speaker', 'Sound', (on) => {
    a.setPrefs({ sound: on });
    if (on) primeAudio();
  });
  const vibration = canVibrate ? switchRow('vibrate', 'Vibration', (on) => a.setPrefs({ haptics: on })) : null;
  // Under reduced motion the chip never flies: the switch shows off and locked, with the reason, and the stored choice waits.
  const flight = switchRow('flight', 'Score flight', (on) => a.setPrefs({ scoreFlight: on }), 'Off with reduced motion');
  let flightPref = true;
  const syncFlight = () => {
    const still = reduced();
    const on = flightPref && !still;
    flight.input.disabled = still;
    if (flight.input.checked !== on) flight.input.checked = on;
    flight.row.classList.toggle('off', still);
    flight.showHint(still);
  };
  const theme = themeRow((pick) => a.setPrefs({ theme: pick }));
  // The setting can change while the Menu is open (no render follows it).
  watchReduced(syncFlight);
  const leave = h('button', { class: 'line danger', onclick: () => a.leave() }, icon('door'), 'Leave game');

  const dictRow = h('dd');
  const connRow = h('dd');
  const logs = h('pre', { class: 'logs' });
  const version = h('span', { class: 'mono' });
  const update = h('button', { class: 'mini gold', onclick: () => a.applyUpdate() }, icon('again', 'ico sm'), 'Update');
  const kv = (label: string, dd: HTMLElement) => h('div', {}, h('dt', {}, label), dd);
  const adv = h(
    'details',
    { class: 'adv' },
    h('summary', {}, icon('gear'), 'Advanced', icon('chev', 'ico chev')),
    h(
      'dl',
      { class: 'kv' },
      kv('Dictionaries', dictRow),
      kv('Connection', connRow),
      kv('Log', h('dd', {}, logs)),
      kv('Version', h('dd', {}, version, update))
    )
  );

  const { el, toggle, isOpen } = sheet(
    'Menu',
    () => a.closeSheet(),
    head,
    updateRow,
    pad,
    rules.el,
    sound.row,
    vibration?.row ?? null,
    flight.row,
    theme.row,
    leave,
    adv
  );

  function updateDicts(s: AppState): void {
    const key = DICTS.map(([k]) => `${s.dicts[k].state}${s.dicts[k].words ?? ''}${Math.round((s.dicts[k].progress ?? 0) * 100)}`).join();
    list(dictRow, key, () =>
      DICTS.map(([k, label]) => {
        const d = s.dicts[k];
        if (d.state === 'ready') return h('span', { class: 'okc' }, `${label} ✓${d.words ? ` ${wordsCount(d.words)}` : ''}`);
        if (d.state === 'downloading') return h('span', {}, `${label} ${Math.round((d.progress ?? 0) * 100)}%`);
        return h(
          'button',
          { class: `mini${d.state === 'error' ? ' bad' : ''}`, onclick: () => a.downloadDict(k) },
          icon(d.state === 'error' ? 'again' : 'download', 'ico sm'),
          label
        );
      })
    );
  }

  function updateConnection(s: AppState): void {
    const p = s.pair;
    const role = s.role === 'host' ? 'Host' : s.role === 'client' ? 'Guest' : s.role === 'solo' ? 'Solo' : '—';
    const parts = [role];
    if (s.role === 'host' || s.role === 'client') parts.push(p.method === 'relay' ? 'room code' : 'same Wi-Fi', s.link.status);
    if (!s.diag.online) parts.push('offline');
    const key = [parts.join(), s.link.detail, p.room, p.offerCode, p.answerCode, s.screen].join('|');
    list(connRow, key, () => {
      const nodes: Node[] = [h('span', {}, parts.join(' · '))];
      if (p.room) nodes.push(h('span', { class: 'mono' }, p.room));
      if (s.link.detail) nodes.push(h('span', { class: 'muted' }, s.link.detail));
      if (p.offerCode && s.role === 'host') nodes.push(h('button', { class: 'mini', onclick: () => a.copy(p.offerCode ?? '') }, icon('copy', 'ico sm'), 'Offer code'));
      if (p.answerCode) nodes.push(h('button', { class: 'mini', onclick: () => a.copy(p.answerCode ?? '') }, icon('copy', 'ico sm'), 'Reply code'));
      if (s.screen === 'game' && s.role !== 'solo') nodes.push(h('button', { class: 'mini', onclick: () => a.reconnect() }, icon('again', 'ico sm'), 'Resync'));
      return nodes;
    });
  }

  function updatePad(s: AppState): void {
    const v = s.view;
    const cols = seats(s);
    // The series, beside the name of whoever has won a game of it.
    const wins = cols.map((id) => s.session?.wins?.[id] ?? 0);
    list(padHead, JSON.stringify([cols.map((id) => [nameOf(s, id), v?.scores[id]]), wins]), () => [
      h('th', { class: 'n', scope: 'col' }, h('span', { class: 'vh' }, 'Turn')),
      ...cols.map((id, i) =>
        h(
          'th',
          { scope: 'col' },
          h(
            'span',
            { class: 'pn' },
            h('span', {}, nameOf(s, id)),
            wins[i] ? h('span', { class: 'won', role: 'img', 'aria-label': `${wins[i]} won` }, icon('crown', 'ico sm'), String(wins[i])) : null,
            h('b', {}, num(v?.scores[id] ?? 0))
          )
        )
      )
    ]);
    const rows = v ? scoreRows(v.history, cols) : [];
    const latest = v?.history.at(-1) ?? null;
    // The leftover tiles come last, once they are in the totals above.
    const adj = v?.ended && tallied(v) ? cols.map((id) => v.ended?.adjustments[id] ?? 0) : [];
    list(padBody, `${v?.sessionId}:${v?.history.length ?? 0}:${cols.length}:${adj.join()}`, () => [
      ...rows.map((r, i) =>
        h(
          'tr',
          {},
          h('td', { class: 'n' }, String(i + 1)),
          ...r.map((e) => h('td', { class: e && e === latest ? 'now' : '' }, ...entryNodes(e)))
        )
      ),
      ...(adj.some(Boolean)
        ? [
            h(
              'tr',
              { class: 'adj' },
              h('th', { class: 'n', scope: 'row' }, h('span', { class: 'vh' }, 'Tiles left')),
              ...adj.map((n) => h('td', {}, icon('rack', 'ico sm'), h('span', {}, num(n, true))))
            )
          ]
        : [])
    ]);
  }

  /** The head's clock: my turn's, running or held. Returns when it changes next (ms; Infinity: it stands still). */
  function tick(s: AppState, now: number): number {
    if (!isOpen()) return Infinity;
    const { turnEndsAt, heldMs } = s.clock;
    const left = headline(s).clock ? (turnEndsAt === null ? heldMs : Math.max(0, turnEndsAt - now)) : null;
    text(clock, left === null ? '' : mmss(left));
    return left && turnEndsAt !== null ? nextSecond(left) : Infinity;
  }

  return {
    el,
    tick,
    update(s) {
      const opening = toggle(s.ui.sheet === 'menu');
      if (!isOpen()) return;
      const inGame = s.screen === 'game' && !!s.view;
      if (opening) adv.open = false;
      const top = headline(s);
      attr(headDot, 'class', `dot ${top.dot}`);
      text(headText, top.text);
      tick(s, Date.now());

      const set = s.session?.settings;
      show(updateRow, s.diag.updateReady);
      show(pad, inGame);
      show(rules.el, inGame && !!set);
      show(leave, s.screen !== 'home');
      if (inGame) updatePad(s);
      if (inGame && set) rules.update(set, { edit: false });
      if (sound.input.checked !== s.prefs.sound) sound.input.checked = s.prefs.sound;
      if (vibration && vibration.input.checked !== s.prefs.haptics) vibration.input.checked = s.prefs.haptics;
      flightPref = s.prefs.scoreFlight;
      syncFlight();
      theme.set(s.prefs.theme);

      updateDicts(s);
      updateConnection(s);
      text(logs, s.diag.log.join('\n'));
      text(version, s.diag.version);
      show(update, s.diag.updateReady);
    }
  };
}

/** Unseen tiles: the tile set minus the board minus my rack, opened from the bag counter (ui.sheet 'bag'). */
export function createUnseen(a: AppActions): SheetView {
  const head = h('span', { class: 'conn' });
  const row = h('div', { class: 'srow' }, head);
  const grid = h('ul', { class: 'unseen', 'aria-label': 'Unseen tiles' });
  const { el, toggle, isOpen } = sheet('Unseen tiles', () => a.closeSheet(), row, grid);

  return {
    el,
    update(s) {
      toggle(s.ui.sheet === 'bag');
      if (!isOpen()) return;
      const v = s.view;
      const tiles = v ? unseen(v) : [];
      const opp = s.opponent && v ? (v.rackCounts[s.opponent] ?? 0) : null;
      const bag = `${v?.bagCount ?? 0} in bag`;
      text(head, opp === null ? bag : `${bag} · ${opp} with ${nameOf(s, s.opponent)}`);
      list(grid, `${v?.language}:${tiles.map((t) => t.count).join()}`, () =>
        tiles.map((t) =>
          h(
            'li',
            { class: `lt${t.letter ? '' : ' bl'}${t.count ? '' : ' none'}` },
            h('span', { 'aria-hidden': 'true' }, t.letter || '?'),
            h('i', { 'aria-hidden': 'true' }, String(t.count)),
            h('span', { class: 'vh' }, `${t.letter || 'Blank'}, ${t.count} left`)
          )
        )
      );
    }
  };
}

/** Tiles of the word shown in the picker's header; a longer one shows the part around the blank. */
const WORD_MAX = 9;

/**
 * The letters of the word the blank would stand in: the longer of the row and the column through its square, mine on the board
 * and the committed ones. `at`: the blank's own place in it.
 */
function wordAround(s: AppState): { letters: string[]; at: number } {
  const cell = s.ui.blankFor;
  const v = s.view;
  if (!cell || !v) return { letters: ['?'], at: 0 };
  const letter = (x: number, y: number) => s.local.placements.find((p) => p.x === x && p.y === y)?.letter ?? v.board[y]?.[x]?.letter;
  const run = (dx: number, dy: number) => {
    const from = (step: 1 | -1) => {
      const out: string[] = [];
      for (let i: number = step; ; i += step) {
        const l = letter(cell.x + i * dx, cell.y + i * dy);
        if (!l) return out;
        out.push(l);
      }
    };
    const before = from(-1).reverse();
    return { letters: [...before, '?', ...from(1)], at: before.length };
  };
  const [across, down] = [run(1, 0), run(0, 1)];
  const { letters, at } = down.letters.length > across.letters.length ? down : across;
  const from = Math.max(0, Math.min(at - (WORD_MAX >> 1), letters.length - WORD_MAX));
  return { letters: letters.slice(from, from + WORD_MAX), at: at - from };
}

export function createBlankPicker(a: AppActions): SheetView {
  const letters = h('div', { class: 'letters' });
  letters.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('.lt') : null;
    if (!b?.dataset.l) return;
    fx('place');
    a.chooseBlank(b.dataset.l);
  });
  const word = h('span', { class: 'bt', 'aria-hidden': 'true' });
  const { el, section, closeBtn, toggle } = sheet('Choose a letter for the blank tile', () => a.chooseBlank(null), h('div', { class: 'srow' }, word), letters);
  attr(closeBtn, 'aria-label', 'Cancel');
  el.classList.add('light');
  let lang: Language | null = null;

  return {
    el,
    update(s) {
      const open = s.ui.sheet === 'blank';
      const language = s.view?.language ?? s.prefs.language;
      if (open && language !== lang) {
        lang = language;
        letters.replaceChildren(...alphabet(language).map((l) => h('button', { class: 'lt', 'data-l': l }, l)));
      }
      if (open) {
        const w = wordAround(s);
        list(word, `${w.at}:${w.letters.join('')}`, () => w.letters.map((l, i) => h('span', { class: `lt${i === w.at ? ' blank' : ''}` }, l)));
        const spelled = w.letters.map((l, i) => (i === w.at ? 'blank' : l)).join(' ');
        attr(section, 'aria-label', `Choose a letter for the blank tile${w.letters.length > 1 ? `: ${spelled}` : ''}`);
      }
      toggle(open, letters.firstElementChild as HTMLElement | null);
    }
  };
}
