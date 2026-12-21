import { NAME_MAX } from '../app/types';
import type { AppActions, AppState, DictKey, ShownRules } from '../app/types';
import type { EndReason, PlayerId } from '../core/types';
import { dictKeyFor } from '../dict/dictionary';
import { attr, h, icon, list, setIcon, show, text } from './dom';
import type { UiEvent } from './events';
import { mmss, nameOf, num, points, seats } from './format';
import { fx } from './fx';
import { countTo, once, reduced } from './motion';
import { createRules } from './rules';

export interface OverlayView {
  el: HTMLElement;
  update(s: AppState, ev?: UiEvent[]): void;
}

const END_REASON: Record<EndReason, string> = {
  out_of_tiles: 'Out of tiles',
  scoreless_turns: 'Scoreless turns',
  no_moves: 'No moves left'
};

function stage(label: string, role: 'dialog' | 'alertdialog', ...children: Node[]) {
  const section = h('section', { class: 'stage', role, 'aria-modal': 'true', 'aria-label': label }, ...children);
  return { el: h('div', { class: 'ov', hidden: true }, h('div', { class: 'scrim heavy' }), section), section };
}

const initial = (name: string) => (name.trim()[0] ?? '?').toUpperCase();

/** The session dictionary on this device, and its key (the host judges every word with it). */
function sessionDict(s: AppState): { key: DictKey; dict: AppState['dicts'][DictKey] } | null {
  const set = s.session?.settings;
  if (!set) return null;
  const key = dictKeyFor(set.language, set.ruVariant);
  return { key, dict: s.dicts[key] };
}

/**
 * Two-player pre-game gate: avatars and the countdown ring, the rules line (the host edits it until the countdown starts, the
 * guest reads it), Ready, then a status line. Both players tap Ready, then a 3-2-1 countdown from clock.startsAt.
 */
export function createReady(a: AppActions): OverlayView & { tick(s: AppState, now: number): boolean } {
  const seat = (nameEl: HTMLElement) => {
    const ava = h('span', { class: 'ava', 'aria-hidden': 'true' });
    const mark = h('span', { class: 'ok', role: 'img', 'aria-label': 'Ready' }, icon('check', 'ico sm'));
    return { el: h('div', { class: 'gp' }, ava, nameEl, mark), ava, mark };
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
  const theirName = h('span', { class: 'nm' });
  const p0 = seat(myName);
  const p1 = seat(theirName);

  const digit = h('span', { class: 'dg' });
  const ring = h('div', { class: 'ring', 'aria-live': 'polite' }, digit);
  const rules = createRules({ layout: 'session', tone: 'felt', onChange: (patch) => a.setSessionSettings(patch) });
  const status = h('div', { class: 'sub' });
  const readyIcon = icon('check');
  const readyLabel = h('span', {}, 'Ready');
  // Set while the host's dictionary download failed: the button retries it instead.
  let retry: DictKey | null = null;
  // The session rev and rules the rules line last showed: Ready consents to those rules, not to a state not yet on screen.
  let shownRules: ShownRules | undefined;
  const readyBtn = h('button', { class: 'play', onclick: () => (retry ? a.downloadDict(retry) : a.ready(shownRules)) }, readyIcon, readyLabel);
  const leave = h('button', { class: 'ib flat back', 'aria-label': 'Leave', onclick: () => a.leave() }, icon('back'));
  const { el } = stage('Get ready', 'dialog', h('div', { class: 'gate' }, p0.el, ring, p1.el), rules.el, readyBtn, status);
  el.append(leave);

  let shownDigit = 0;
  // Ready flags as last shown, per seat, for the check-mark pop (null: not shown yet in this session).
  let shownFor: string | null = null;
  const shownReady: Record<PlayerId, boolean> = {};

  function tick(s: AppState, now: number): boolean {
    const at = s.clock.startsAt;
    const counting = at !== null && at > now;
    const n = counting ? Math.ceil((at - now) / 1000) : 0;
    if (n !== shownDigit) {
      if (n > 0) {
        text(digit, String(n));
        once(digit, 'settle', 500);
        fx('count', { n });
      } else if (shownDigit > 0 && at !== null) {
        // Zero reached (a throttled frame may skip the 1).
        fx('go');
      }
      shownDigit = n;
    }
    if (!n) text(digit, '');
    ring.classList.toggle('go', counting);
    return counting;
  }

  return {
    el,
    tick,
    update(s) {
      const session = s.session;
      const visible = s.screen === 'game' && s.role !== 'solo' && !!session && !session.started;
      show(el, visible);
      if (!visible || !session) {
        // The host's ticker can start the game before a frame saw the countdown reach zero.
        if (shownDigit > 0 && session?.started) fx('go');
        shownDigit = 0;
        shownFor = null;
        return;
      }

      const fresh = shownFor !== session.id;
      shownFor = session.id;
      seats(s).forEach((id, i) => {
        const p = i === 0 ? p0 : p1;
        const on = !!session.ready[id];
        show(p.mark, on);
        if (on && !fresh && !shownReady[id]) once(p.mark, 'pop', 500);
        shownReady[id] = on;
      });
      const mine = nameOf(s, s.me);
      text(p0.ava, initial(s.prefs.name.trim() || mine));
      if (document.activeElement !== myName && myName.value !== s.prefs.name) myName.value = s.prefs.name;
      attr(myName, 'placeholder', s.role === 'host' ? 'Host' : 'Guest');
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
      const ready = !!(s.me && session.ready[s.me]);
      // The host judges every word: its Ready waits for the session dictionary, and retries a failed download.
      retry = host && !ready && dictState === 'error' && d ? d.key : null;
      const off = retry ? false : ready || !connected || (host && dictState !== 'ready');
      readyBtn.disabled = off;
      readyBtn.classList.toggle('off', off);
      setIcon(readyIcon, retry ? 'again' : 'check');
      text(readyLabel, retry ? 'Retry' : 'Ready');
      text(status, !connected ? 'Connecting…' : ready && !(s.opponent && session.ready[s.opponent]) ? `Waiting for ${theirs}…` : '');
      tick(s, Date.now());
    }
  };
}

/** Scrim over a running two-player game while the link is down. */
export function createReconnect(a: AppActions): OverlayView {
  const spin = h('div', { class: 'spin' });
  const lost = icon('unlink', 'ico big');
  const title = h('div', { class: 'big-t' });
  const who = h('div', { class: 'sub' });
  const { el, section } = stage(
    'Reconnecting',
    'alertdialog',
    spin,
    lost,
    h('div', {}, title, who),
    h(
      'div',
      { class: 'acts' },
      h('button', { class: 'ghostbtn', onclick: () => a.reconnect() }, icon('again'), 'Retry'),
      h('button', { class: 'ghostbtn', onclick: () => a.leave() }, icon('door'), 'Leave')
    )
  );

  return {
    el,
    update(s) {
      const st = s.link.status;
      const visible =
        s.screen === 'game' && s.role !== 'solo' && !!s.session?.started && !s.view?.ended && st !== 'connected' && st !== 'idle';
      show(el, visible);
      if (!visible) return;
      const down = st === 'failed' || st === 'closed';
      show(spin, !down);
      show(lost, down);
      text(title, down ? 'Connection lost' : 'Reconnecting…');
      text(who, nameOf(s, s.opponent));
      attr(section, 'aria-label', `${down ? 'Connection lost' : 'Reconnecting'}: ${nameOf(s, s.opponent)}`);
    }
  };
}

interface ScoreTick {
  el: Element;
  from: number;
  to: number;
  adj: HTMLElement | null;
}

/**
 * Game over: crown, winner, final scores (ticking from the pre-adjustment totals), a few stats, the rules for the next game
 * (the host or the solo player edits them, the guest reads them), Rematch / Play again and View board.
 */
export function createGameOver(a: AppActions): OverlayView & {
  /**
   * What a Rematch from outside the stage may agree to: the session's current rules, once the rules line here has shown them.
   * Undefined when it has not, or when they changed since: then only the stage can ask.
   */
  rematchRules(s: AppState): ShownRules | undefined;
} {
  const crown = h('span', { class: 'crownw' }, icon('crown', 'ico crown'));
  const winner = h('div', { class: 'winner' });
  const reason = h('div', { class: 'sub' });
  const finals = h('div', { class: 'finals' });
  const stats = h('ul', { class: 'stats' });
  const rules = createRules({ layout: 'session', tone: 'felt', onChange: (patch) => a.setSessionSettings(patch) });
  const rematchLabel = h('span', {}, 'Rematch');
  // Set while the authority's dictionary for the next game failed to download: the button retries it instead.
  let retry: DictKey | null = null;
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
  const rematch = h('button', { class: 'play', onclick: () => (retry ? a.downloadDict(retry) : a.rematch(shownRules)) }, icon('again'), rematchLabel);
  const { el, section } = stage(
    'Game over',
    'dialog',
    crown,
    winner,
    reason,
    finals,
    stats,
    rules.el,
    h(
      'div',
      { class: 'acts' },
      rematch,
      h('button', { class: 'ghostbtn', onclick: () => a.dismissOver() }, icon('eye'), 'Board')
    )
  );
  let wasOpen = false;
  let celebrated = '';
  let scoreTicks: ScoreTick[] = [];
  let stops: (() => void)[] = [];
  let ticking = false;

  function stopTicks() {
    for (const stop of stops) stop();
    // A count cut short (the stage closed, the scores rebuilt) shows the final numbers, not where it stopped.
    if (ticking) for (const t of scoreTicks) t.el.textContent = num(t.to);
    stops = [];
    ticking = false;
  }

  /** Each score shows its pre-adjustment total for a beat, then counts to the final one while its adjustment fades in. */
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

  return {
    el,
    rematchRules,
    update(s) {
      // Rules changed while the stage was closed are not the ones that were shown, even if they change back.
      if (!rematchRules(s)) shownRules = undefined;
      const v = s.view;
      const end = v?.ended;
      const visible = !!end && s.ui.sheet === 'over';
      show(el, visible);
      if (!visible || !v || !end) {
        if (wasOpen) stopTicks();
        wasOpen = false;
        return;
      }
      const opening = !wasOpen;
      wasOpen = true;
      const cols = seats(s);
      const solo = cols.length === 1;
      const draw = end.winners.length > 1;
      const final = (id: PlayerId) => end.finalScores[id] ?? 0;
      show(crown, !draw);
      text(reason, END_REASON[end.reason]);
      attr(section, 'aria-label', `Game over. ${cols.map((id) => `${nameOf(s, id)} ${num(final(id))}`).join(', ')}`);

      list(finals, JSON.stringify([end, cols, cols.map((id) => nameOf(s, id))]), () => {
        stopTicks();
        scoreTicks = solo ? [{ el: winner, from: final(cols[0]) - (end.adjustments[cols[0]] ?? 0), to: final(cols[0]), adj: null }] : [];
        if (solo) return [];
        return cols.map((id) => {
          const adj = end.adjustments[id] ?? 0;
          const score = h('b', {}, num(final(id)));
          const note = adj ? h('small', {}, num(adj, true)) : null;
          scoreTicks.push({ el: score, from: final(id) - adj, to: final(id), adj: note });
          return h('div', { class: `fp${end.winners.includes(id) && !draw ? ' win' : ''}` }, h('span', {}, nameOf(s, id)), score, note);
        });
      });
      if (!ticking) text(winner, solo ? num(final(cols[0])) : draw ? 'Draw' : nameOf(s, end.winners[0] ?? null));

      const moves = v.history.flatMap((e) => (e.type === 'move' ? [e] : []));
      const best = moves.reduce<(typeof moves)[number] | null>((m, e) => (!m || e.score > m.score ? e : m), null);
      const bingos = moves.filter((e) => e.bingo).length;
      const first = v.history[0];
      const lastEntry = v.history.at(-1);
      const duration = first && lastEntry ? lastEntry.at - first.at : 0;
      list(stats, `${v.sessionId}:${v.history.length}`, () =>
        [
          best
            ? h('li', { 'aria-label': `Best word ${best.words[0]}, ${points(best.score)}` }, icon('star'), h('b', {}, best.words[0] ?? ''), num(best.score))
            : null,
          bingos ? h('li', { 'aria-label': `${bingos} bingo${bingos === 1 ? '' : 's'}` }, bingos === 1 ? 'Bingo' : 'Bingos', h('b', {}, String(bingos))) : null,
          duration > 0 ? h('li', { 'aria-label': `Game time ${mmss(duration)}` }, icon('timer'), mmss(duration)) : null,
          h('li', { 'aria-label': `${v.history.length} turns` }, icon('list'), String(v.history.length))
        ].filter((n): n is HTMLLIElement => n !== null)
      );

      const session = s.session;
      const authority = s.role === 'solo' || s.role === 'host';
      const d = sessionDict(s);
      const dictState = d?.dict.state ?? 'unknown';
      show(rules.el, !!session);
      if (session) {
        rules.update(session.settings, { edit: authority, dict: d && (authority || dictState === 'downloading') ? d.dict : undefined, key: session.id });
      }
      shownRules = session ? { rev: session.rev, settings: session.settings } : undefined;
      shownFor = session?.id ?? '';

      const mine = !!(s.me && session?.rematch[s.me]);
      const theirs = !!(s.opponent && session?.rematch[s.opponent]);
      // A changed tile set needs its dictionary before the next game (the authority judges every word).
      retry = authority && !mine && dictState === 'error' && d ? d.key : null;
      const fetching = authority && !mine && dictState === 'downloading';
      rematch.disabled = mine || fetching;
      rematch.classList.toggle('off', mine || fetching);
      text(rematchLabel, mine ? `Waiting for ${nameOf(s, s.opponent)}…` : retry ? 'Retry' : solo ? 'Play again' : 'Rematch');
      rematch.classList.toggle('nudge', theirs && !mine && !retry && !fetching);
      if (opening) rematch.focus();
      // The crown and the count play once per game, not again when the stage is reopened from the board.
      if (opening && celebrated !== v.sessionId) {
        celebrated = v.sessionId;
        if (!draw) once(crown, 'drop', 600);
        tickScores();
      }
    }
  };
}
