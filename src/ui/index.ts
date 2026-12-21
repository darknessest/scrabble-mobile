import './style.css';
import './tiles.css';
import './lobby.css';
import './chrome.css';
import type { AppActions, AppState } from '../app/types';
import { diffEvents } from './events';
import { handle as fxHandle, setFx } from './fx';
import { createGame } from './game';
import { createHome, createJoin } from './home';
import { installIcons } from './icons';
import { createGameOver, createReady, createReconnect } from './overlays';
import { createPair } from './pair';
import { createScanner } from './scanner';
import { createBlankPicker, createMenu, createUnseen } from './sheets';
import { createToasts } from './toasts';

export interface UiApp {
  getState(): AppState;
  actions: AppActions;
  subscribe(fn: (s: AppState) => void): () => void;
}

/** Renders AppState into `root` and turns user input into AppActions. */
export function mountUi(root: HTMLElement, app: UiApp): void {
  installIcons();
  const a = app.actions;
  let joinOpen = false;

  const scanner = createScanner();
  const home = createHome(app, () => {
    joinOpen = true;
    render(app.getState());
  });
  const join = createJoin(a, scanner, () => {
    joinOpen = false;
    render(app.getState());
  });
  const pair = createPair(app, scanner);
  const game = createGame(app);
  const toasts = createToasts((id) => a.dismissToast(id));
  const menu = createMenu(a);
  const blank = createBlankPicker(a);
  const unseen = createUnseen(a);
  const ready = createReady(a);
  const reconnect = createReconnect(a);
  const over = createGameOver(a);
  const screens = { home, join, pair, game };

  root.replaceChildren(home.el, join.el, pair.el, game.el, ready.el, reconnect.el, over.el, menu.el, blank.el, unseen.el, scanner.el);
  for (const s of Object.values(screens)) s.el.hidden = true;

  let raf = 0;
  function frame(): void {
    const s = app.getState();
    const now = Date.now();
    // Countdowns only run while their element is on screen.
    const more = [!game.el.hidden && game.tick(s, now), !ready.el.hidden && ready.tick(s, now)].some(Boolean);
    raf = more ? requestAnimationFrame(frame) : 0;
  }

  let prev: AppState | null = null;
  function render(s: AppState): void {
    // What happened since the last render, for sound, haptics and the animating views.
    const ev = s === prev ? [] : diffEvents(prev, s);
    prev = s;
    setFx(s.prefs);
    fxHandle(ev, s);

    if (s.screen !== 'home') joinOpen = false;
    const current = s.screen === 'home' && joinOpen ? 'join' : s.screen;
    for (const [name, view] of Object.entries(screens)) {
      const visible = name === current;
      if (view.el.hidden === visible) view.el.hidden = !visible;
      if (!visible) continue;
      if (view === game) game.update(s, ev);
      else view.update(s);
    }
    // Toasts float over the top of the board in a game, at the top of the screen elsewhere.
    const host = current === 'game' ? game.zone : root;
    if (toasts.el.parentElement !== host) host.append(toasts.el);
    toasts.el.classList.toggle('top', host === root);
    toasts.update(s);

    ready.update(s, ev);
    reconnect.update(s);
    over.update(s, ev);
    menu.update(s);
    blank.update(s);
    unseen.update(s);

    if (!raf) raf = requestAnimationFrame(frame);
  }

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const s = app.getState();
    if (scanner.isOpen()) scanner.close();
    else if (s.ui.sheet === 'blank') a.chooseBlank(null);
    else if (s.ui.sheet === 'menu' || s.ui.sheet === 'bag') a.closeSheet();
    else if (s.ui.sheet === 'over') a.dismissOver();
    else if (s.local.exchange.active) a.toggleExchange();
    else if (s.local.selected) a.selectTile(null);
  });

  app.subscribe(render);
  render(app.getState());
}
