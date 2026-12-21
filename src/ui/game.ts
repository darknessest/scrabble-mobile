import type { AppActions, AppState, ShownRules } from '../app/types';
import type { PlayerId } from '../core/types';
import { createBoard, type FlightHooks, type Launch } from './board';
import { attr, h, icon, list, setIcon, show, text } from './dom';
import { enableDrag } from './drag';
import type { UiEvent } from './events';
import { createFlights } from './flight';
import { entryKey, entryNodes, mmss, nameOf, num, points, scoreRows, seats } from './format';
import { fx } from './fx';
import type { IconName } from './icons';
import { countTo, once } from './motion';
import { createRack } from './rack';

/** Plaque score count-up (ms); the bump after it is CSS (scBump). */
const COUNT_MS = 380;
/**
 * A plaque waiting for score flights counts up anyway after this long (ms). Each flight lands well before (the slowest, a
 * seven-tile word of the opponent's, about 1.2 s; flight.ts also has its own fallbacks): this only guards against a lost one.
 */
const HOLD_MAX = 3000;
/** An armed Pass waits this long for the confirming tap, and ignores taps sooner than ARM_GUARD after arming. */
const ARM_MS = 3000;
const ARM_GUARD = 350;
/** The low-time tick plays at this many seconds left and below, on my own turn. */
const LOW_S = 10;

/** Names whose score a plaque shows: the game and the player. */
const seatKey = (session: string, id: PlayerId) => `${session}:${id}`;

/**
 * Owns a plaque's score text. A change counts up from the number on screen (a new target mid-count retargets from there) and
 * ends with a small bump; screen readers get the final value at once through a visually hidden copy. While score flights are
 * on their way to it, the number waits: it counts up as each one lands (the last to the latest value, then `onRelease`).
 */
function scoreTicker(sc: HTMLElement, onRelease: () => void) {
  const digits = h('span', { 'aria-hidden': 'true' });
  const spoken = h('span', { class: 'vh' });
  sc.append(digits, spoken);
  let key = '';
  /** The latest value (spoken at once), and the one the number on screen shows or is counting to. */
  let target = 0;
  let goal = 0;
  /** Flights on their way here, and the guard that counts up anyway if one is lost. */
  let aloft = 0;
  let guard = 0;
  let stop: (() => void) | null = null;

  function snap(value: number): void {
    stop?.();
    stop = null;
    goal = value;
    text(digits, num(value));
  }
  function count(to: number): void {
    // What the count shows right now, which may be on its way from the last change; num() writes a real minus sign.
    const from = Number(digits.textContent.replace('−', '-'));
    if (digits.textContent === '' || !Number.isFinite(from)) return snap(to);
    stop?.();
    goal = to;
    stop = countTo(digits, from, to, COUNT_MS, () => {
      stop = null;
      once(sc, 'bump', 400, 'scBump');
    });
  }
  function release(): void {
    clearTimeout(guard);
    aloft = 0;
    if (goal !== target) count(target);
    onRelease();
  }

  return {
    /** The number's element: what a score flight aims at. */
    el: digits,
    /** A score flight is still on its way here. */
    waiting: () => aloft > 0,
    /**
     * `seat` names whose score this is (session and player); a different seat shows its value at once. `flights`: how many
     * score flights this render started toward it (the count waits for their landing).
     */
    set(value: number, seat: string, flights = 0): void {
      text(spoken, num(value));
      if (seat !== key) {
        clearTimeout(guard);
        aloft = 0;
        key = seat;
        target = value;
        return snap(value);
      }
      target = value;
      if (flights > 0) {
        aloft += flights;
        clearTimeout(guard);
        guard = window.setTimeout(release, HOLD_MAX);
      }
      if (aloft === 0 && value !== goal) count(value);
    },
    /** A flight for `seat` landed with `score`: count up by it, or to the latest value once none is left in the air. */
    land(seat: string, score: number): void {
      if (seat !== key || aloft === 0) return;
      aloft -= 1;
      if (aloft === 0) release();
      else count(goal + score);
    }
  };
}

/** `onRelease`: the plaque's score flights have all landed (its last-turn line may change now). */
function plaque(right: boolean, onRelease: () => void) {
  const lost = icon('unlink', 'ico lost');
  const name = h('span');
  const score = h('span', { class: 'sc' });
  const el = h('div', { class: `plq${right ? ' r' : ''}` }, h('span', { class: 'nm' }, lost, name), score, h('span', { class: 'lw' }));
  return { el, lost, name, score, ticker: scoreTicker(score, onRelease), last: el.children[2] };
}

interface PlayMode {
  icon: IconName | null;
  label: string;
  aria: string;
  pts?: string;
  bad?: boolean;
  armed?: boolean;
  disabled?: boolean;
}

/** What the big dock button shows and does: confirm an armed Pass, results, waiting, exchange N, or Play with the live score. */
function playMode(s: AppState, armed: boolean): PlayMode {
  const v = s.view;
  const l = s.local;
  const ev = l.evaluation;
  if (armed && v) {
    // This pass would be the last scoreless turn the game allows.
    const ends = v.scorelessTurns + 1 >= 2 * v.players.length;
    return { icon: null, label: ends ? 'End game?' : 'Pass?', aria: ends ? 'Confirm pass. This ends the game' : 'Confirm pass', armed: true };
  }
  if (v?.ended) return { icon: 'crown', label: 'Results', aria: 'Show results' };
  const live = !!v && !!s.session?.started;
  if (v && live && v.currentPlayer !== s.me) {
    const who = nameOf(s, v.currentPlayer);
    return { icon: 'hour', label: who, aria: `Waiting for ${who}`, disabled: true };
  }
  if (l.awaitingHost) return { icon: 'hour', label: 'Play', aria: 'Sending move', disabled: true };
  if (l.exchange.active) {
    const n = l.exchange.tileIds.length;
    return { icon: null, label: 'Exchange', pts: String(n), aria: `Exchange ${n} tiles`, disabled: n === 0 };
  }
  if (!live || l.placements.length === 0) return { icon: null, label: 'Play', aria: 'Play', disabled: true };
  if (ev?.ok === false) {
    const ask = hostDecides(s);
    return { icon: 'alert', label: 'Play', aria: ask ? 'Not in your dictionary. Ask the host' : 'Move not valid. Show why', bad: true };
  }
  if (ev?.ok) return { icon: null, label: 'Play', pts: num(ev.score, true), aria: `Play ${ev.words[0]?.word ?? ''} for ${points(ev.score)}` };
  return { icon: null, label: 'Play', aria: 'Play' };
}

/** A guest's word errors go to the host, whose dictionary decides: Play sends them anyway. */
function hostDecides(s: AppState): boolean {
  const ev = s.local.evaluation;
  return s.role === 'client' && ev?.ok === false && (ev.error === 'invalid_word' || ev.error === 'no_dictionary');
}

/** My turn, with the game running and nothing in flight: Pass and Exchange can act. */
function canAct(s: AppState): boolean {
  const v = s.view;
  return !!v && !v.ended && !!s.session?.started && v.currentPlayer === s.me && !s.local.awaitingHost;
}

function iconButton(name: IconName, label: string, onclick: () => void, extra = '') {
  return h('button', { class: `ib${extra}`, 'aria-label': label, onclick }, icon(name));
}

export interface GameScreen {
  el: HTMLElement;
  /** Where toasts float: over the top of the board. */
  zone: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
  /** Visual clock refresh; returns whether another frame is wanted. */
  tick(s: AppState, now: number): boolean;
  /** Lands every score flight at once (the screen is going away); the plaques count up to their scores. */
  settle(): void;
  /** Escape with nothing over the game: undoes the innermost mode (exchange, a selected tile). */
  escape(): void;
  /** Moves focus to the board's current square (a stage or sheet that held it closed). */
  focusBoard(): void;
  /** Viewport y of the top of the names, also while the scoreboard is hidden behind the gate: the felt above it is free. */
  namesTop(): number;
}

export interface GameApp {
  getState(): AppState;
  actions: AppActions;
  /** What the dock's own Rematch may agree to; undefined when the results have to show the rules first (see createGameOver). */
  rematchRules(s: AppState): ShownRules | undefined;
}

export function createGame(app: GameApp): GameScreen {
  const a = app.actions;

  // ---- scoreboard ----
  const bagCount = h('span');
  const bag = h('button', { class: 'bag', onclick: () => a.openSheet('bag') }, icon('bag'), bagCount);
  const me = plaque(false, () => lastLine(app.getState(), 0));
  const opp = plaque(true, () => lastLine(app.getState(), 1));
  const plaques = [me, opp];
  /** The plaque showing `id`'s score (seats: me first, then the opponent). */
  const plaqueOf = (id: PlayerId) => plaques[seats(app.getState()).indexOf(id)] ?? null;
  const clock = h('span', { class: 'clk' });
  const mid = h('div', { class: 'mid' }, h('div', { class: 'tm' }, h('span', { class: 'car l' }), clock, h('span', { class: 'car r' })));
  const menuBtn = iconButton('menu', 'Menu', () => a.openSheet('menu'), ' flat');
  const hud = h('header', { class: 'hud' }, bag, me.el, mid, opp.el, menuBtn);

  // ---- side score sheet (landscape) ----
  const histList = h('ol');
  const hist = h('div', { class: 'hist', 'aria-label': 'Moves' }, histList);

  // ---- board + rack ----
  // Score flights: the board launches the chips, flies them in this layer (a child of the screen, which is never transformed)
  // and reports each landing; the plaque holds its count-up until then.
  const flights = createFlights();
  const flight: FlightHooks = {
    flights,
    target: (id) => {
      const p = plaqueOf(id);
      return p && !p.el.hidden ? p.ticker.el : null;
    },
    // Every plaque is told and only the one holding that seat counts: Leave clears the seats before its flights are settled.
    landed: (f) => plaques.forEach((p) => p.ticker.land(seatKey(f.session, f.player), f.score))
  };
  const board = createBoard((x, y) => {
    const s = app.getState();
    const before = s.local.placements;
    const pending = before.find((p) => p.x === x && p.y === y);
    if (pending) {
      // The recalled tile glides from its cell back into its rack slot.
      const rect = board.tileRects(s).get(pending.tileId);
      if (rect) rack.glideFrom(new Map([[pending.tileId, rect]]));
      a.recallAt(x, y);
      if (app.getState().local.placements !== before) fx('rack');
    } else if (s.local.selected && !s.view?.board[y][x]) {
      // a.place is synchronous: a changed placement list means it was accepted (a blank opens its letter sheet instead).
      a.place(s.local.selected, x, y);
      if (app.getState().local.placements !== before) fx('place');
    }
  }, flight);
  const rack = createRack((id) => {
    const s = app.getState();
    if (s.local.exchange.active) a.toggleExchangeTile(id);
    else a.selectTile(s.local.selected === id ? null : id);
  });

  // ---- dock: [exchange][pass] [play] [recall][shuffle], or [play][⋯] when squat ----
  const swap = iconButton('swap', 'Exchange tiles', () => (interact(), a.toggleExchange()), ' sec');
  const pass = iconButton('pass', 'Pass turn', () => onPass(), ' sec');
  const recall = iconButton('recall', 'Recall tiles', () => recallAll(), ' sec');
  const shuffle = iconButton('shuffle', 'Shuffle rack', () => shuffleRack(), ' sec');
  const playIcon = icon('alert');
  const playLabel = h('span');
  const playPts = h('span', { class: 'pts' });
  const play = h('button', { class: 'play', onclick: onPlay }, playIcon, playLabel, playPts);

  const popItem = (name: IconName, label: string, run: () => void) =>
    h('button', { onclick: () => (setMore(false), run()) }, icon(name), h('span', {}, label));
  const pRecall = popItem('recall', 'Recall', () => recallAll());
  const pShuffle = popItem('shuffle', 'Shuffle', () => shuffleRack());
  const pSwap = popItem('swap', 'Exchange', () => (interact(), a.toggleExchange()));
  const pPass = popItem('pass', 'Pass', () => onPass());
  const pop = h('div', { class: 'pop', hidden: true }, pRecall, pShuffle, pSwap, pPass);
  const moreBtn = iconButton('dots', 'More actions', () => setMore(pop.hidden));
  attr(moreBtn, 'aria-expanded', 'false');
  const more = h('div', { class: 'more' }, moreBtn, pop);
  const dock = h('div', { class: 'dock' }, swap, pass, play, recall, shuffle, more);

  function setMore(open: boolean): void {
    pop.hidden = !open;
    attr(moreBtn, 'aria-expanded', String(open));
  }
  document.addEventListener('pointerdown', (e) => {
    if (!pop.hidden && e.target instanceof Node && !more.contains(e.target)) setMore(false);
  });

  const el = h('main', { class: 'screen game', 'aria-label': 'Game' }, hud, hist, board.zone, rack.el, dock, flights.layer);

  // ---- Pass confirms on the big button ----
  /** An armed Pass: when it was armed, its 3 s timer, and the turn it belongs to. */
  let armed: { at: number; timer: number; turn: string } | null = null;
  const turnKey = (s: AppState) => `${s.view?.sessionId ?? ''}:${s.view?.moveNumber ?? -1}`;

  function arm(): void {
    const s = app.getState();
    if (!canAct(s) || s.local.exchange.active) return;
    disarm();
    armed = { at: performance.now(), timer: window.setTimeout(() => (disarm(), refresh()), ARM_MS), turn: turnKey(s) };
    refresh();
  }
  function disarm(): boolean {
    if (!armed) return false;
    clearTimeout(armed.timer);
    armed = null;
    return true;
  }
  function refresh(): void {
    updateDock(app.getState());
  }
  /** Any board or rack interaction drops an armed Pass. */
  function interact(): void {
    if (disarm()) refresh();
  }
  function onPass(): void {
    if (armed) confirmPass();
    else arm();
  }
  function confirmPass(): void {
    // A double tap on Pass must not pass by accident.
    if (!armed || performance.now() - armed.at < ARM_GUARD) return;
    disarm();
    a.pass();
    refresh();
  }
  // Taps anywhere but Play, Pass and the ⋯ menu (whose Pass also confirms) disarm; so does a key on the board or rack.
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!armed || !(e.target instanceof Node)) return;
      if (play.contains(e.target) || pass.contains(e.target) || more.contains(e.target)) return;
      interact();
    },
    true
  );
  for (const surface of [board.zone, rack.el]) surface.addEventListener('keydown', () => interact(), true);
  // A held Enter repeats the button's click: only a fresh key press may arm or confirm a Pass.
  for (const b of [play, pass, pPass]) {
    b.addEventListener('keydown', (e) => {
      if (e.repeat && e.key === 'Enter') e.preventDefault();
    });
  }

  function onPlay(): void {
    const s = app.getState();
    if (armed) return confirmPass();
    if (s.view?.ended) return a.openSheet('over');
    if (s.local.exchange.active) return a.confirmExchange();
    if (s.local.evaluation?.ok === false && s.local.placements.length && !hostDecides(s)) {
      fx('invalid');
      board.shake();
    }
    a.play();
  }

  function recallAll(): void {
    interact();
    const s = app.getState();
    const before = s.local.placements;
    if (!before.length) return;
    rack.glideFrom(board.tileRects(s));
    a.recallAll();
    if (app.getState().local.placements !== before) fx('recall', { n: before.length });
  }

  function shuffleRack(): void {
    interact();
    a.shuffle();
    fx('shuffle');
  }

  enableDrag(el, [board.zone, rack.el], {
    pick(target) {
      const s = app.getState();
      if (s.local.exchange.active) return null;
      const slot = target.closest<HTMLButtonElement>('.rt');
      if (slot && rack.el.contains(slot)) return slot.dataset.id && !slot.disabled ? { kind: 'rack', tileId: slot.dataset.id, el: slot } : null;
      const cell = board.cellAt(target);
      if (!cell || !s.local.placements.some((p) => p.x === cell.x && p.y === cell.y)) return null;
      return { kind: 'board', x: cell.x, y: cell.y, el: cell.btn.querySelector<HTMLElement>('.tile') ?? cell.btn };
    },
    hit(cx, cy, src) {
      const under = document.elementFromPoint(cx, cy);
      if (under && rack.el.contains(under)) return { kind: 'rack', index: rack.indexAt(cx), el: rack.el };
      const cell = board.cellAt(under);
      if (!cell) return null;
      const s = app.getState();
      const self = src.kind === 'board' && src.x === cell.x && src.y === cell.y;
      const taken = s.view?.board[cell.y][cell.x] || s.local.placements.some((p) => p.x === cell.x && p.y === cell.y);
      return self || taken ? null : { kind: 'cell', x: cell.x, y: cell.y, el: cell.btn };
    },
    lift() {
      fx('pick');
    },
    drop(src, t) {
      const before = app.getState().local.placements;
      if (src.kind === 'rack') {
        if (t.kind === 'cell') a.place(src.tileId, t.x, t.y);
        else a.reorderRack(src.tileId, t.index);
      } else if (t.kind === 'cell') a.movePlacement(src.x, src.y, t.x, t.y);
      else a.recallAt(src.x, src.y);
      // A reorder always lands; a board tile counts only when the store took it back (or took the placement).
      const changed = app.getState().local.placements !== before;
      if (t.kind === 'rack') {
        if (src.kind === 'rack' || changed) fx('rack');
      } else if (changed) fx('place');
    }
  });

  /** A small pass / exchange / timeout icon rises from that player's plaque (the only sign of it where .lw is hidden). */
  function float(score: HTMLElement, name: IconName): void {
    const f = icon(name, 'ico fl');
    score.append(f);
    let timer = 0;
    const done = (e?: Event) => {
      if (e && e.target !== f) return;
      f.removeEventListener('animationend', done);
      clearTimeout(timer);
      f.remove();
    };
    f.addEventListener('animationend', done);
    timer = window.setTimeout(done, 1200);
  }

  function updateHud(s: AppState, ev: UiEvent[], launched: Launch[]): void {
    const v = s.view;
    const started = s.session?.started ?? false;
    const n = v?.bagCount ?? 0;
    text(bagCount, String(v?.bagCount ?? ''));
    attr(bag, 'aria-label', `${n} tiles in bag. Show unseen tiles`);
    bag.disabled = !v;
    const linked = s.role === 'solo' || s.link.status === 'connected';
    const seatsNow = seats(s);
    plaques.forEach((p, i) => {
      const id: PlayerId | undefined = seatsNow[i];
      show(p.el, !!id);
      if (!id) return;
      text(p.name, nameOf(s, id));
      const flying = launched.filter((f) => f.player === id).length;
      p.ticker.set(v?.scores[id] ?? 0, seatKey(v?.sessionId ?? '', id), flying);
      const on = !!v && started && !v.ended && v.currentPlayer === id;
      // The underline draws from the outer edge when the turn arrives (a one-shot, so a re-shown screen does not replay it).
      if (on && !p.el.classList.contains('on')) once(p.el, 'draw', 500, 'plqDraw');
      p.el.classList.toggle('on', on);
      show(p.lost, i === 1 && !linked);
      // The last-turn line changes with the score: once its chip has landed, when one is flying here.
      if (!p.ticker.waiting()) lastLine(s, i);
    });
    for (const e of ev) {
      if (e.t !== 'pass' && e.t !== 'exchange') continue;
      const i = seatsNow.indexOf(e.player);
      if (i >= 0) float(plaques[i].score, e.t === 'exchange' ? 'swap' : e.timeout ? 'timer' : 'pass');
    }
    const turn = !v || v.ended || !started ? -1 : v.currentPlayer === s.me ? 0 : 1;
    mid.dataset.turn = String(turn);
    menuBtn.classList.toggle('upd', s.diag.updateReady);
    attr(menuBtn, 'aria-label', s.diag.updateReady ? 'Menu, update available' : 'Menu');
  }

  /** The plaque's last-turn line under the score (seat i: 0 me, 1 the opponent). */
  function lastLine(s: AppState, i: number): void {
    const id = seats(s)[i];
    if (!id) return;
    const lastTurn = s.view?.history.filter((e) => e.player === id).at(-1) ?? null;
    list(plaques[i].last, entryKey(lastTurn), () => entryNodes(lastTurn));
  }

  function updateHist(s: AppState): void {
    const v = s.view;
    const cols = seats(s);
    const rows = v ? scoreRows(v.history, cols) : [];
    list(histList, `${cols.join()}:${v?.history.length ?? 0}:${v?.sessionId ?? ''}`, () =>
      rows.map((r) => h('li', {}, ...r.map((e) => h('span', {}, ...entryNodes(e)))))
    );
  }

  function updateDock(s: AppState): void {
    const v = s.view;
    const l = s.local;
    const ex = l.exchange.active;
    const act = canAct(s);
    // A turn change, an exchange or anything that stops me acting drops an armed Pass.
    if (armed && (!act || ex || armed.turn !== turnKey(s))) disarm();

    const mode = playMode(s, !!armed);
    attr(play, 'class', `play${mode.bad ? ' bad' : ''}${mode.armed ? ' armed' : ''}`);
    play.disabled = !!mode.disabled;
    attr(play, 'aria-label', mode.aria);
    show(playIcon, mode.icon !== null);
    if (mode.icon) setIcon(playIcon, mode.icon);
    text(playLabel, mode.label);
    text(playPts, mode.pts ?? '');
    show(playPts, !!mode.pts);

    // Exchange with a short bag stays tappable (the store's toast says why) but looks off; off-turn it is truly disabled.
    const short = !ex && act && (v?.bagCount ?? 0) < 7;
    swap.disabled = !(ex || act);
    attr(swap, 'aria-disabled', short ? 'true' : null);
    swap.classList.toggle('dim', short);
    setIcon(swap.firstElementChild as SVGSVGElement, ex ? 'x' : 'swap');
    attr(swap, 'aria-label', ex ? 'Cancel exchange' : 'Exchange tiles');
    pass.disabled = !act || ex;
    pass.classList.toggle('on', !!armed);
    attr(pass, 'aria-label', armed ? 'Confirm pass' : 'Pass turn');
    recall.disabled = ex || l.placements.length === 0;
    shuffle.disabled = ex || (v?.rack.length ?? 0) < 2;
    pRecall.disabled = recall.disabled;
    pShuffle.disabled = shuffle.disabled;
    pSwap.disabled = swap.disabled;
    attr(pSwap, 'aria-disabled', short ? 'true' : null);
    pSwap.classList.toggle('dim', short);
    text(pSwap.lastChild as Node, ex ? 'Cancel exchange' : 'Exchange');
    pPass.disabled = pass.disabled;
    // Squat: the ⋯ menu's Pass is the second Pass button, so it shows the armed state too.
    pPass.classList.toggle('on', !!armed);
    attr(pPass, 'aria-label', armed ? 'Confirm pass' : null);
  }

  /** The last-ten-seconds second that already ticked (0 when none). */
  let lowAt = 0;

  function tick(s: AppState, now: number): boolean {
    const v = s.view;
    const timer = s.session?.settings.timer;
    const ends = s.clock.turnEndsAt;
    const running = ends !== null && !!v && !v.ended;
    const left = running ? ends - now : 0;
    // A paused clock (e.g. before the start) shows the full turn length.
    text(clock, running ? mmss(left) : timer?.enabled && v && !v.ended ? mmss(timer.seconds * 1000) : '');
    mid.classList.toggle('low', running && left <= 15_000);
    attr(mid, 'aria-label', running ? `${mmss(left)} left` : null);
    // The clock ticks once per second over the last ten seconds of my own turn.
    const sec = Math.ceil(left / 1000);
    const mine = running && left > 0 && !!s.session?.started && v?.currentPlayer === s.me;
    if (mine && sec <= LOW_S) {
      if (sec !== lowAt) {
        lowAt = sec;
        fx('low');
      }
    } else lowAt = 0;
    return running && left > 0;
  }

  return {
    el,
    zone: board.zone,
    tick,
    settle: () => flights.settle(),
    escape() {
      const l = app.getState().local;
      if (l.exchange.active) a.toggleExchange();
      else if (l.selected) a.selectTile(null);
    },
    focusBoard: () => board.focusSquare(),
    namesTop: () => me.el.getBoundingClientRect().top,
    update(s, ev = []) {
      // The board first: the plaques need to know which of them a chip is flying to before they count up.
      const launched = board.update(s, ev);
      updateHud(s, ev, launched);
      // A sheet over the game lands every chip still on its way (the plaques behind it count up to their scores).
      if (s.ui.sheet !== null) flights.settle();
      updateHist(s);
      rack.update(s, ev);
      // The host turned my move down (the guest's case; fx.handle plays the sound).
      if (ev.some((e) => e.t === 'reject')) board.shake();
      updateDock(s);
      tick(s, Date.now());
    }
  };
}
