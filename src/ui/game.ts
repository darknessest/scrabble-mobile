import type { AppActions, AppState } from '../app/types';
import type { PlayerId } from '../core/types';
import { createBoard } from './board';
import { attr, h, icon, list, setIcon, show, text } from './dom';
import { enableDrag } from './drag';
import type { UiEvent } from './events';
import { entryKey, entryNodes, mmss, nameOf, points, scoreRows, seats } from './format';
import type { IconName } from './icons';
import { createRack } from './rack';

function plaque(right: boolean) {
  const lost = icon('unlink', 'ico lost');
  const name = h('span');
  const el = h(
    'div',
    { class: `plq${right ? ' r' : ''}` },
    h('span', { class: 'nm' }, lost, name),
    h('span', { class: 'sc' }),
    h('span', { class: 'lw' })
  );
  return { el, lost, name, score: el.children[1], last: el.children[2] };
}

interface PlayMode {
  icon: IconName | null;
  label: string;
  aria: string;
  pts?: string;
  bad?: boolean;
  disabled?: boolean;
}

/** What the big dock button shows and does: results, waiting, exchange N, or Play with the live score. */
function playMode(s: AppState): PlayMode {
  const v = s.view;
  const l = s.local;
  const ev = l.evaluation;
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
    // A guest's word errors go to the host, whose dictionary decides.
    const ask = s.role === 'client' && (ev.error === 'invalid_word' || ev.error === 'no_dictionary');
    return { icon: 'alert', label: 'Play', aria: ask ? 'Not in your dictionary. Ask the host' : 'Move not valid. Show why', bad: true };
  }
  if (ev?.ok) return { icon: null, label: 'Play', pts: `+${ev.score}`, aria: `Play ${ev.words[0]?.word ?? ''} for ${points(ev.score)}` };
  return { icon: null, label: 'Play', aria: 'Play' };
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
}

export function createGame(app: { getState(): AppState; actions: AppActions }): GameScreen {
  const a = app.actions;

  // ---- scoreboard ----
  const bagCount = h('span');
  const bag = h('div', { class: 'bag' }, icon('bag'), bagCount);
  const me = plaque(false);
  const opp = plaque(true);
  const clock = h('span', { class: 'clk' });
  const mid = h('div', { class: 'mid' }, h('div', { class: 'tm' }, h('span', { class: 'car l' }), clock, h('span', { class: 'car r' })));
  const menuBtn = iconButton('menu', 'Menu', () => a.openSheet('menu'), ' flat');
  const hud = h('header', { class: 'hud' }, bag, me.el, mid, opp.el, menuBtn);

  // ---- side score sheet (landscape) ----
  const histList = h('ol');
  const hist = h('div', { class: 'hist', 'aria-label': 'Moves' }, histList);

  // ---- board + rack ----
  const board = createBoard((x, y) => {
    const s = app.getState();
    if (s.local.placements.some((p) => p.x === x && p.y === y)) a.recallAt(x, y);
    else if (s.local.selected && !s.view?.board[y][x]) a.place(s.local.selected, x, y);
  });
  const rack = createRack((id) => {
    const s = app.getState();
    if (s.local.exchange.active) a.toggleExchangeTile(id);
    else a.selectTile(s.local.selected === id ? null : id);
  });

  // ---- dock: [exchange][pass] [play] [recall][shuffle], or [play][⋯] when squat ----
  const swap = iconButton('swap', 'Exchange tiles', () => a.toggleExchange(), ' sec');
  const pass = iconButton('pass', 'Pass turn', () => a.pass(), ' sec');
  const recall = iconButton('recall', 'Recall tiles', () => a.recallAll(), ' sec');
  const shuffle = iconButton('shuffle', 'Shuffle rack', () => a.shuffle(), ' sec');
  const playIcon = icon('alert');
  const playLabel = h('span');
  const playPts = h('span', { class: 'pts' });
  const play = h('button', { class: 'play', onclick: onPlay }, playIcon, playLabel, playPts);

  const popItem = (name: IconName, label: string, run: () => void) =>
    h('button', { onclick: () => (setMore(false), run()) }, icon(name), h('span', {}, label));
  const pRecall = popItem('recall', 'Recall', () => a.recallAll());
  const pShuffle = popItem('shuffle', 'Shuffle', () => a.shuffle());
  const pSwap = popItem('swap', 'Exchange', () => a.toggleExchange());
  const pPass = popItem('pass', 'Pass', () => a.pass());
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

  const el = h('main', { class: 'screen game', 'aria-label': 'Game' }, hud, hist, board.zone, rack.el, dock);

  function onPlay(): void {
    const s = app.getState();
    if (s.view?.ended) a.openSheet('over');
    else if (s.local.exchange.active) a.confirmExchange();
    else a.play();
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
    drop(src, t) {
      if (src.kind === 'rack') {
        if (t.kind === 'cell') a.place(src.tileId, t.x, t.y);
        else a.reorderRack(src.tileId, t.index);
      } else if (t.kind === 'cell') a.movePlacement(src.x, src.y, t.x, t.y);
      else a.recallAt(src.x, src.y);
    }
  });

  function updateHud(s: AppState): void {
    const v = s.view;
    const started = s.session?.started ?? false;
    text(bagCount, String(v?.bagCount ?? ''));
    attr(bag, 'aria-label', `${v?.bagCount ?? 0} tiles in bag`);
    const linked = s.role === 'solo' || s.link.status === 'connected';
    const seatsNow = seats(s);
    [me, opp].forEach((p, i) => {
      const id: PlayerId | undefined = seatsNow[i];
      show(p.el, !!id);
      if (!id) return;
      text(p.name, nameOf(s, id));
      text(p.score, String(v?.scores[id] ?? 0));
      p.el.classList.toggle('on', !!v && started && !v.ended && v.currentPlayer === id);
      show(p.lost, i === 1 && !linked);
      const lastTurn = v?.history.filter((e) => e.player === id).at(-1) ?? null;
      list(p.last, entryKey(lastTurn), () => entryNodes(lastTurn));
    });
    const turn = !v || v.ended || !started ? -1 : v.currentPlayer === s.me ? 0 : 1;
    mid.dataset.turn = String(turn);
    menuBtn.classList.toggle('upd', s.diag.updateReady);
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
    const canAct = !!v && !v.ended && !!s.session?.started && v.currentPlayer === s.me && !l.awaitingHost;

    const mode = playMode(s);
    attr(play, 'class', `play${mode.bad ? ' bad' : ''}`);
    play.disabled = !!mode.disabled;
    attr(play, 'aria-label', mode.aria);
    show(playIcon, mode.icon !== null);
    if (mode.icon) setIcon(playIcon, mode.icon);
    text(playLabel, mode.label);
    text(playPts, mode.pts ?? '');
    show(playPts, !!mode.pts);

    swap.disabled = !(ex || (canAct && (v?.bagCount ?? 0) >= 7));
    setIcon(swap.firstElementChild as SVGSVGElement, ex ? 'x' : 'swap');
    attr(swap, 'aria-label', ex ? 'Cancel exchange' : 'Exchange tiles');
    pass.disabled = !canAct || ex;
    recall.disabled = ex || l.placements.length === 0;
    shuffle.disabled = ex || (v?.rack.length ?? 0) < 2;
    pRecall.disabled = recall.disabled;
    pShuffle.disabled = shuffle.disabled;
    pSwap.disabled = swap.disabled;
    text(pSwap.lastChild as Node, ex ? 'Cancel exchange' : 'Exchange');
    pPass.disabled = pass.disabled;
  }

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
    return running && left > 0;
  }

  return {
    el,
    zone: board.zone,
    tick,
    update(s, ev = []) {
      updateHud(s);
      updateHist(s);
      board.update(s, ev);
      rack.update(s, ev);
      updateDock(s);
      tick(s, Date.now());
    }
  };
}
