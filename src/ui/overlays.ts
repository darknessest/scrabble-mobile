import { NAME_MAX } from '../app/types';
import type { AppActions, AppState, DictKey, ShownRules } from '../app/types';
import type { EndReason, GameView, HistoryEntry, PlayerId } from '../core/types';
import { dictKeyFor } from '../dict/dictionary';
import { attr, enter, focusOn, h, icon, leaving, list, setIcon, show, text } from './dom';
import { linkOver, mmss, nameOf, num, points, relink, seats } from './format';
import { fx } from './fx';
import { createArming, freshKey, REPLACE, unfinished } from './home';
import type { IconName } from './icons';
import type { UiApp } from './index';
import { animate, countTo, EASE_OUT, once, reduced } from './motion';
import { createRules } from './rules';

export interface OverlayView {
  el: HTMLElement;
  update(s: AppState): void;
  /** On screen and not on its way out. */
  isOpen(): boolean;
}

const END_REASON: Record<EndReason, string> = {
  out_of_tiles: 'Out of tiles',
  scoreless_turns: 'Scoreless turns',
  no_moves: 'No moves left'
};

/** The exit (the scrim's 260 ms in sheets.css) and some slack; then the stage is hidden. */
const EXIT_MS = 300;

function stage(label: string, back: HTMLElement, ...children: Node[]) {
  const section = h('section', { class: 'stage', role: 'dialog', 'aria-modal': 'true', 'aria-label': label, tabindex: -1 }, ...children);
  const el = h('div', { class: 'ov stg', hidden: true }, h('div', { class: 'scrim heavy' }), section, back);
  const exit = leaving(el, EXIT_MS);
  let open = false;
  /** Shows the stage, or lets it leave; returns true on the render that opens it. `first`: its focus after a key press. */
  const toggle = (next: boolean, first?: HTMLButtonElement): boolean => {
    if (next === open) return false;
    open = next;
    if (!next) {
      exit.start();
      return false;
    }
    exit.cancel();
    show(el, true);
    enter(section, first && !first.disabled ? first : null);
    return true;
  };
  /** Disables a button in it; the focus it had goes to the stage instead of nowhere. */
  const disable = (btn: HTMLButtonElement, off: boolean) => {
    if (off && document.activeElement === btn) focusOn(section);
    btn.disabled = off;
    btn.classList.toggle('off', off);
  };
  return { el, section, toggle, disable, isOpen: () => open };
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

/** The session dictionary on this device, and its key (the host judges every word with it). */
function sessionDict(s: AppState): { key: DictKey; dict: AppState['dicts'][DictKey] } | null {
  const set = s.session?.settings;
  if (!set) return null;
  const key = dictKeyFor(set.language, set.ruVariant);
  return { key, dict: s.dicts[key] };
}

/** The ring's two halves draw and empty in these times (ms); in between the countdown drives them. */
const DRAW_MS = 300;
const EMPTY_MS = 160;
/** The countdown as the store runs it (ms). Its drain starts once the second Ready has drawn its half. */
const COUNTDOWN_MS = 3000;

/**
 * The countdown ring: two half circles, each clipped to its side and turned behind it (180°) or into view (0). Mine draws from the
 * top down the left, theirs down the right; the countdown then drains the ring clockwise, the right half first.
 */
function createRing() {
  const half = (side: 'l' | 'r', hidden: number) => {
    const arc = h('span', { class: 'arc' });
    let angle = hidden;
    let on = false;
    let anim: Animation | null = null;
    const set = (deg: number) => {
      angle = deg;
      arc.style.rotate = `${deg}deg`;
    };
    set(hidden);
    return {
      el: h('span', { class: `half ${side}` }, arc),
      /** The countdown owns the angle. */
      drain(deg: number) {
        on = true;
        // The second Ready's half finishes drawing first; the drain starts from full.
        if (deg > 0) anim?.cancel();
        set(deg);
      },
      /** Draws the half in or empties it, from where it is now. `still`: no motion (the gate has just opened). */
      turn(next: boolean, still: boolean) {
        if (next === on) return;
        on = next;
        anim?.cancel();
        // Empty is the same picture at 180 and -180: a half always leaves clockwise and draws from the top.
        const from = next ? hidden : angle;
        const to = next ? 0 : angle > 0 ? 180 : hidden;
        set(to);
        if (!still && !reduced()) {
          anim = animate(arc, [{ rotate: `${from}deg` }, { rotate: `${to}deg` }], { duration: next ? DRAW_MS : EMPTY_MS, easing: EASE_OUT });
        }
      }
    };
  };
  const mine = half('l', 180);
  const theirs = half('r', -180);
  return {
    halves: [mine, theirs],
    nodes: [mine.el, theirs.el],
    /** `left`: ms to the start. */
    drain(left: number) {
      const done = reduced() ? Math.floor((COUNTDOWN_MS - left) / 1000) / 3 : 1 - left / (COUNTDOWN_MS - DRAW_MS);
      const turned = 360 * Math.min(1, Math.max(0, done));
      theirs.drain(Math.min(180, turned));
      mine.drain(Math.max(0, turned - 180));
    }
  };
}

/**
 * Two-player pre-game gate: avatars and the ring, the rules line (the host edits it until the countdown starts, the guest reads
 * it), Ready, then a status line. Each Ready draws half of the ring, which drains over the 3-2-1 to clock.startsAt.
 */
export function createReady(app: UiApp, say: (line: string) => void): OverlayView & { tick(s: AppState, now: number): number } {
  const a = app.actions;
  const seat = (nameEl: HTMLElement, ...extra: Node[]) => {
    const ava = h('span', { class: 'ava', 'aria-hidden': 'true' });
    const mark = h('span', { class: 'ok', role: 'img', 'aria-label': 'Ready' }, icon('check', 'ico sm'));
    return { el: h('div', { class: 'gp' }, ava, nameEl, mark, ...extra), ava, mark };
  };
  // My own name edits in place (a guest who came from a link is no longer stuck as "Guest").
  const myName = h('input', {
    class: 'nm',
    'aria-label': 'Your name',
    maxlength: NAME_MAX,
    autocomplete: 'nickname',
    autocapitalize: 'words',
    spellcheck: 'false',
    enterkeyhint: 'done'
  });
  myName.addEventListener('input', () => a.setPrefs({ name: myName.value }));
  myName.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') myName.blur();
  });
  // The iOS keyboard pans the visual viewport; put the fixed gate back where it belongs.
  myName.addEventListener('blur', () => window.scrollTo(0, 0));
  // Without a name the field asks for one: its own placeholder, so the pencil can sit beside the words.
  const nameField = h('span', { class: 'nmw' }, myName, h('span', { class: 'ph', 'aria-hidden': 'true' }, 'Your name', icon('pencil')));
  const theirName = h('span', { class: 'nm' });
  // Beside the friend's empty seat: back to the QR and the code.
  const invite = h('button', { class: 'ib inv', 'aria-label': 'Show invite', onclick: () => a.showInvite() }, icon('host'));
  const p0 = seat(nameField);
  const p1 = seat(theirName, invite);

  const digit = h('span', { class: 'dg' });
  const ringArcs = createRing();
  const ring = h('div', { class: 'ring', 'aria-live': 'polite' }, ...ringArcs.nodes, digit);
  const rules = createRules({ layout: 'session', tone: 'felt', onChange: (patch) => a.setSessionSettings(patch) });
  const status = h('div', { class: 'sub', role: 'status' });
  const readyIcon = icon('check');
  const readyLabel = h('span', {}, 'Ready');
  // What the big button does instead of Ready: go home once the friend has left, make a new link, or fetch the host's dictionary.
  let instead: (() => void) | null = null;
  // The session rev and rules the rules line last showed: Ready consents to those rules, not to a state not yet on screen.
  let shownRules: ShownRules | undefined;
  // A guest's unfinished game with another friend would be replaced at Go, so its Ready asks first. (A host was asked on Home.)
  const arming = createArming(() => view.update(app.getState()), say);
  const loses = (s: AppState) => s.role === 'client' && unfinished(s, 'friend');
  const onReady = () => (instead ? instead() : arming.tap(readyBtn, loses(app.getState()) ? REPLACE : null, () => a.ready(shownRules)));
  const readyBtn = h('button', { class: 'play', onclick: onReady }, readyIcon, readyLabel);
  freshKey(readyBtn);
  const leave = h('button', { class: 'ib flat back', 'aria-label': 'Leave', onclick: () => a.leave() }, icon('back'));
  const { el, toggle, disable, isOpen } = stage('Get ready', leave, h('div', { class: 'gate' }, p0.el, ring, p1.el), rules.el, readyBtn, status);
  el.classList.add('ready');

  let shownDigit = 0;
  // Ready flags as last shown, per seat, for the check-mark pop (null: not shown yet in this session).
  let shownFor: string | null = null;
  const shownReady: Record<PlayerId, boolean> = {};

  /** Draws the countdown; returns when to draw it next (0: with every frame; Infinity: it stands still). */
  function tick(s: AppState, now: number): number {
    const at = s.clock.startsAt;
    const counting = at !== null && at > now;
    const n = counting ? Math.ceil((at - now) / 1000) : 0;
    if (n !== shownDigit) {
      if (n > 0) {
        text(digit, String(n));
        once(digit, 'settle', 500);
        fx('count', { n });
      } else if (shownDigit > 0 && at !== null) {
        go(); // zero reached (a throttled frame may skip the 1)
      }
      shownDigit = n;
    }
    if (!n) text(digit, '');
    if (!counting) return Infinity;
    ringArcs.drain(at - now);
    return 0;
  }

  /**
   * Go: the last digit swells and fades. It is a copy above the gate, whose own content leaves sooner: at once on the host, on the
   * guest when the host's first state arrives.
   */
  function go(): void {
    fx('go');
    if (reduced()) return;
    const box = ring.getBoundingClientRect();
    const last = h('span', { class: 'dg gone', 'aria-hidden': 'true' }, digit.textContent || '1');
    last.style.left = `${box.left + box.width / 2}px`;
    last.style.top = `${box.top + box.height / 2}px`;
    text(digit, '');
    el.append(last);
    window.setTimeout(() => last.remove(), EXIT_MS);
  }

  const view: ReturnType<typeof createReady> = {
    el,
    tick,
    isOpen,
    update(s) {
      const session = s.session;
      const visible = s.screen === 'game' && s.role !== 'solo' && !!session && !session.started;
      if (!visible || !session) {
        // The host's ticker can start the game before a frame saw the countdown reach zero.
        if (shownDigit > 0 && session?.started) go();
        toggle(false);
        shownDigit = 0;
        shownFor = null;
        return;
      }
      const opening = !isOpen();

      const fresh = shownFor !== session.id;
      shownFor = session.id;
      seats(s).forEach((id, i) => {
        const p = i === 0 ? p0 : p1;
        const on = !!session.ready[id];
        show(p.mark, on);
        if (on && !fresh && !shownReady[id]) once(p.mark, 'pop', 500);
        shownReady[id] = on;
        ringArcs.halves[i].turn(on, fresh || opening);
      });
      const mine = nameOf(s, s.me);
      text(p0.ava, initial(s.prefs.name.trim() || mine));
      if (document.activeElement !== myName && myName.value !== s.prefs.name) myName.value = s.prefs.name;
      nameField.classList.toggle('empty', myName.value === '');
      const theirs = nameOf(s, s.opponent);
      text(p1.ava, initial(theirs));
      text(theirName, theirs);

      const host = s.role === 'host';
      const d = sessionDict(s);
      const dictState = d?.dict.state ?? 'unknown';
      // The guest's own download shows too (its Ready never waits for it); a failed one is not the guest's problem.
      rules.update(session.settings, {
        edit: host,
        locked: s.clock.startsAt !== null,
        dict: d && (host || dictState === 'downloading') ? d.dict : undefined,
        key: session.id
      });
      shownRules = { rev: session.rev, settings: session.settings };

      const connected = s.link.status === 'connected';
      p1.el.classList.toggle('away', !connected);
      // On the same Wi-Fi the code went with its link: the big button makes a new one.
      show(invite, host && !connected && s.pair.method === 'relay');
      const ready = !!(s.me && session.ready[s.me]);
      // The link has given up (my seat was taken from another device, the connection failed): say why, and offer a new one.
      const broken = !connected && !s.gone && linkOver(s);
      let face: { icon: IconName; label: string; run: () => void } | null = null;
      // The friend left for good: nothing to be ready for, so the button goes home. (The host is back at the invite by then.)
      if (s.gone) face = { icon: 'back', label: 'Home', run: () => a.leave() };
      else if (broken) face = { ...relink(s), run: () => a.reconnect() };
      // The host judges every word: its Ready waits for the session dictionary, and retries a failed download.
      else if (host && !ready && dictState === 'error' && d) face = { icon: 'again', label: 'Retry', run: () => a.downloadDict(d.key) };
      instead = face?.run ?? null;
      disable(readyBtn, !face && (ready || !connected || (host && dictState !== 'ready')));
      setIcon(readyIcon, face?.icon ?? 'check');
      const asking = !face && !ready && arming.is(readyBtn);
      readyBtn.classList.toggle('armed', asking);
      text(readyLabel, face?.label ?? (asking ? 'New game?' : 'Ready'));
      attr(readyBtn, 'aria-label', asking ? REPLACE : null);
      const waits = !connected || (ready && !(s.opponent && session.ready[s.opponent]));
      const now = s.gone ? `${theirs} left` : broken ? (s.link.detail ?? 'Not connected') : waits ? `Waiting for ${theirs}…` : '';
      if (status.textContent !== now) {
        text(status, now);
        once(status, 'in', 400, 'fade');
      }
      tick(s, Date.now());
      toggle(true, readyBtn);
    }
  };
  return view;
}

interface ScoreTick {
  el: Element;
  from: number;
  to: number;
  adj: HTMLElement | null;
}

type Move = Extract<HistoryEntry, { type: 'move' }>;

/** A player's best-scoring move; null when they never scored a word. */
function bestMove(v: GameView, id: PlayerId): Move | null {
  let best: Move | null = null;
  for (const e of v.history) if (e.type === 'move' && e.player === id && (!best || e.score > best.score)) best = e;
  return best;
}

/** A star, the word and its points (gold when it took all seven tiles). */
function bestWord(v: GameView, id: PlayerId): HTMLElement | null {
  const m = bestMove(v, id);
  if (!m) return null;
  return h(
    'span',
    { class: `bw${m.bingo ? ' bingo' : ''}`, role: 'img', 'aria-label': `Best word ${m.words[0]}, ${points(m.score)}` },
    icon('star', 'ico sm'),
    h('b', {}, m.words[0] ?? ''),
    h('span', {}, num(m.score))
  );
}

/**
 * Game over: who won, the final scores (ticking from the pre-adjustment totals) with each player's best word, the series, the
 * rules for the next game (the host or the solo player edits them, the guest reads them), Rematch / Play again, Board and the
 * way home. Solo celebrates a new best score, and otherwise says which one still stands.
 */
export function createGameOver(a: AppActions): OverlayView & {
  /**
   * What a Rematch from outside the stage may agree to: the session's current rules, once the rules line here has shown them.
   * Undefined when it has not, or when they changed since: then only the stage can ask.
   */
  rematchRules(s: AppState): ShownRules | undefined;
} {
  const mark = icon('crown', 'ico crown');
  const crown = h('span', { class: 'crownw' }, mark);
  const winner = h('div', { class: 'winner' });
  const reason = h('div', { class: 'sub' });
  const finals = h('div', { class: 'finals' });
  const time = h('div', { class: 'sub time' });
  const rules = createRules({ layout: 'session', tone: 'felt', onChange: (patch) => a.setSessionSettings(patch) });
  const againIcon = icon('again');
  const againLabel = h('span', {}, 'Rematch');
  // What the big button does when it is not the rematch itself: fetch the next game's dictionary again, or look for the friend.
  let instead: (() => void) | null = null;
  // The session rev and rules the rules line last showed: Rematch consents to those rules, not to a state not yet on screen.
  let shownRules: ShownRules | undefined;
  let shownFor = '';
  function rematchRules(s: AppState): ShownRules | undefined {
    const session = s.session;
    if (!session || !s.view?.ended || !shownRules || shownFor !== session.id) return undefined;
    // Every commit raises the rev (the other player's own Rematch too): equal rules are what counts.
    if (JSON.stringify(shownRules.settings) !== JSON.stringify(session.settings)) return undefined;
    return { rev: session.rev, settings: session.settings };
  }
  const rematch = h('button', { class: 'play', onclick: () => (instead ? instead() : a.rematch(shownRules)) }, againIcon, againLabel);
  const home = h('button', { class: 'ib flat back', 'aria-label': 'Home', onclick: () => a.leave() }, icon('back'));
  const board = h('button', { class: 'ghostbtn', onclick: () => a.dismissOver() }, icon('eye'), 'Board');
  const { el, section, toggle, disable, isOpen } = stage('Game over', home, crown, winner, reason, finals, time, rules.el, h('div', { class: 'acts' }, rematch, board));
  el.classList.add('over');

  // The friend's marks beside their name: away, and the wish for a rematch.
  const lost = icon('unlink', 'ico sm lost');
  const wish = h('span', { class: 'ok', role: 'img', 'aria-label': 'Wants a rematch' }, icon('check', 'ico sm'));
  const marks = h('span', { class: 'mk' }, lost, wish);

  let celebrated = '';
  let scoreTicks: ScoreTick[] = [];
  let stops: (() => void)[] = [];
  let ticking = false;
  /** The record of the game shown (the rules line may already hold other rules for the next one). */
  let best: { game: string; score: number | null } = { game: '', score: null };

  function stopTicks() {
    for (const stop of stops) stop();
    // A count cut short (the stage closed, the scores rebuilt) shows the final numbers, not where it stopped.
    if (ticking) for (const t of scoreTicks) t.el.textContent = num(t.to);
    stops = [];
    ticking = false;
  }

  /** Each score shows where it starts for a beat, then counts to the final one while its adjustment fades in. */
  function tickScores() {
    stopTicks();
    const moving = scoreTicks.filter((t) => t.from !== t.to && t.el.isConnected);
    if (!moving.length || reduced()) return;
    ticking = true;
    for (const t of moving) {
      t.el.textContent = num(t.from);
      if (t.adj) once(t.adj, 'in', 1000);
    }
    let left = moving.length;
    const timer = window.setTimeout(() => {
      for (const t of moving) {
        stops.push(
          countTo(t.el, t.from, t.to, 400, () => {
            if (--left === 0) ticking = false;
          })
        );
      }
    }, 250);
    stops.push(() => clearTimeout(timer));
  }

  /** The big button in two-player: agree, wait, or what stands in the way (the friend left, the link is down). */
  function updateRematch(s: AppState): void {
    const session = s.session;
    const solo = s.role === 'solo';
    const authority = solo || s.role === 'host';
    const friend = nameOf(s, s.opponent);
    const away = !solo && (s.link.status !== 'connected' || s.gone);
    const mine = !!(s.me && session?.rematch[s.me]);
    const theirs = !!(s.opponent && session?.rematch[s.opponent]) && !away;
    // A changed tile set needs its dictionary before the next game (the authority judges every word).
    const d = authority && !mine ? sessionDict(s) : null;

    let face: { label: string; icon?: IconName; aria?: string; run?: () => void } | null = null;
    // Waiting looks as it does on the dock: the hourglass and the name.
    const waiting = { label: friend, icon: 'hour', aria: `Waiting for ${friend}` } as const;
    if (away) {
      // The name may be long, and the unlink mark stands beside it anyway.
      if (s.gone) face = { label: 'Left', icon: 'unlink', aria: `${friend} left` };
      else if (linkOver(s)) face = { ...relink(s), run: () => a.reconnect() };
      else face = s.link.status === 'waiting' ? waiting : { label: 'Reconnecting…' };
    } else if (d?.dict.state === 'error') face = { label: 'Retry', icon: 'again', run: () => a.downloadDict(d.key) };
    else if (mine) face = waiting;
    const off = (!!face && !face.run) || d?.dict.state === 'downloading';

    instead = face?.run ?? null;
    disable(rematch, off);
    rematch.classList.toggle('calling', theirs && !mine && !face && !off);
    show(againIcon, !face || !!face.icon);
    setIcon(againIcon, face?.icon ?? 'again');
    attr(rematch, 'aria-label', face?.aria ?? null);
    text(againLabel, face?.label ?? (solo ? 'Play again' : 'Rematch'));

    show(lost, away);
    if (theirs && wish.hidden && isOpen()) once(wish, 'pop', 500, 'okpop');
    show(wish, theirs);
  }

  return {
    el,
    isOpen,
    rematchRules,
    update(s) {
      // Rules changed while the stage was closed are not the ones that were shown, even if they change back.
      if (!rematchRules(s)) shownRules = undefined;
      const v = s.view;
      const end = v?.ended;
      if (!v || !end || s.ui.sheet !== 'over') {
        if (isOpen()) stopTicks();
        toggle(false);
        return;
      }
      const opening = !isOpen();
      const session = s.session;
      const cols = seats(s);
      const solo = cols.length === 1;
      const draw = end.winners.length > 1;
      const won = !solo && !draw && end.winners[0] === s.me;
      const final = (id: PlayerId) => end.finalScores[id] ?? 0;
      const record = solo ? s.newBest : null;
      if (session && best.game !== v.sessionId) {
        const key = `${dictKeyFor(session.settings.language, session.settings.ruVariant)}:${v.rules.minWordLength}`;
        best = { game: v.sessionId, score: solo ? (s.best[key] ?? null) : null };
      }
      const stands = solo && !record && end.reason !== 'scoreless_turns' ? best.score : null;

      // The crown is for whoever won, or for a new best; over a lost game it sits above the friend's score instead.
      show(crown, won || !!record || stands !== null);
      setIcon(mark, stands === null ? 'crown' : 'star');
      text(reason, record ? 'New best' : stands === null ? END_REASON[end.reason] : `Best ${num(stands)}`);
      const verdict = solo ? (record ? 'New best' : stands === null ? '' : `Best ${num(stands)}`) : draw ? 'Draw' : won ? 'You won' : `${nameOf(s, end.winners[0] ?? null)} won`;
      attr(
        section,
        'aria-label',
        `Game over. ${verdict && `${verdict}. `}${cols.map((id) => `${nameOf(s, id)} ${num(final(id))}`).join(', ')}`
      );

      const wins = cols.map((id) => session?.wins?.[id] ?? 0);
      list(finals, JSON.stringify([v.sessionId, end, cols.map((id) => nameOf(s, id)), wins]), () => {
        stopTicks();
        if (solo) {
          const to = final(cols[0]);
          scoreTicks = [{ el: winner, from: record ? (record.previous ?? 0) : to - (end.adjustments[cols[0]] ?? 0), to, adj: null }];
          const word = bestWord(v, cols[0]);
          return word ? [word] : [];
        }
        scoreTicks = [];
        const columns = cols.map((id, i) => {
          const adj = end.adjustments[id] ?? 0;
          const score = h('b', {}, num(final(id)));
          const note = adj ? h('small', {}, num(adj, true)) : null;
          scoreTicks.push({ el: score, from: final(id) - adj, to: final(id), adj: note });
          const top = !draw && end.winners.includes(id);
          return h(
            'div',
            { class: `fp${top ? ' win' : ''}`, style: `--c: ${i ? 3 : 1}` },
            top && !won ? icon('crown', 'ico crn') : null,
            h('span', { class: 'fn' }, h('span', {}, nameOf(s, id)), i ? marks : null),
            score,
            note,
            bestWord(v, id)
          );
        });
        const [mine, theirs] = wins;
        const series = wins.some(Boolean)
          ? h('span', { class: 'series', role: 'img', 'aria-label': `${mine} game${mine === 1 ? '' : 's'} to ${theirs}` }, `${mine} : ${theirs}`)
          : null;
        return [columns[0], ...(series ? [series] : []), columns[1]];
      });
      const headline = solo ? num(final(cols[0])) : draw ? 'Draw' : nameOf(s, end.winners[0] ?? null);
      if (!ticking) text(winner, headline);
      winner.classList.toggle('long', headline.length > 10);

      const [first, last] = [v.history[0], v.history.at(-1)];
      const duration = first && last ? last.at - first.at : 0;
      show(time, duration > 0);
      list(time, mmss(duration), () => [icon('timer', 'ico sm'), h('span', { class: 'vh' }, 'Game time '), h('span', {}, mmss(duration))]);

      const authority = s.role === 'solo' || s.role === 'host';
      const dict = sessionDict(s)?.dict;
      show(rules.el, !!session);
      if (session) {
        rules.update(session.settings, { edit: authority, dict: authority || dict?.state === 'downloading' ? dict : undefined, key: session.id });
      }
      shownRules = session ? { rev: session.rev, settings: session.settings } : undefined;
      shownFor = session?.id ?? '';

      updateRematch(s);
      toggle(true, rematch);
      // The crown and the count play once per game, not again when the stage is reopened from the board.
      if (opening && celebrated !== v.sessionId) {
        celebrated = v.sessionId;
        if (won || record) once(crown, 'drop', 600);
        tickScores();
      }
    }
  };
}
