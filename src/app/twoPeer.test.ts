// Two devices playing over a link: host app ↔ wire (JSON) ↔ client app, both driven through their public actions.
// Locks the host-authority contract: the host sets the house rules before Ready (a Ready given for older rules does not
// count), the client never receives the host's tiles, the host scores and rejects moves, a word the guest plans while waiting
// survives the host's turn, two rounds of scoreless turns end the game with the same result on both screens, the rematch
// starts with the other player, and leaving on purpose reaches the friend.
import { expect, test } from 'vitest';
import type { AppDeps, Dictionary, Link } from './deps';
import { errorText } from './errors';
import { createApp, type App } from './store';
import type { LinkStatus } from './types';
import type { WireMessage } from '../net/protocol';

// Entries copied from the published EN dictionary (assets branch, dicts/en.json.gz).
const EN_WORDS = ['COWED', 'COW', 'CODE', 'NODE'];

/** Lets every in-flight message and its replies land (each hop is one macrotask). */
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** mulberry32: a fixed seed deals the host C A O W D E N. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One manual clock for both devices, so the ready countdown can be stepped through. */
function manualClock() {
  let now = 1_000_000;
  let seq = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    api: {
      now: () => now,
      setTimeout: (fn: () => void, ms: number) => (timers.set(++seq, { at: now + ms, fn }), seq),
      clearTimeout: (id: number) => void timers.delete(id),
      frame: (fn: () => void) => fn(),
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = end;
    },
  };
}

/** A relay room in memory: messages cross as JSON, asynchronously, like the real data channel. */
function memoryRelay() {
  const ends: Partial<Record<'host' | 'client', ReturnType<typeof end>>> = {};
  const wire: { from: 'host' | 'client'; msg: WireMessage }[] = [];
  function end(role: 'host' | 'client') {
    const onMsg: ((m: WireMessage) => void)[] = [];
    const onStat: ((s: LinkStatus, d: string | null) => void)[] = [];
    const self = {
      status: 'connecting' as LinkStatus,
      send(msg: WireMessage) {
        const text = JSON.stringify(msg);
        wire.push({ from: role, msg: JSON.parse(text) });
        const peer = ends[role === 'host' ? 'client' : 'host'];
        setTimeout(() => peer?.onMsg.forEach((fn) => fn(JSON.parse(text))), 0);
      },
      onMessage: (fn: (m: WireMessage) => void) => void onMsg.push(fn),
      onStatus: (fn: (s: LinkStatus, d: string | null) => void) => void onStat.push(fn),
      close() {},
      onMsg,
      setStatus(s: LinkStatus) {
        self.status = s;
        onStat.forEach((fn) => fn(s, null));
      },
    };
    return self;
  }
  const relay = (_room: string, role: 'host' | 'client'): Link => {
    const e = (ends[role] = end(role));
    if (ends.host && ends.client) setTimeout(() => (ends.host!.setStatus('connected'), ends.client!.setStatus('connected')), 0);
    return e;
  };
  return { relay, wire, ends };
}

function device(clock: ReturnType<typeof manualClock>, relay: ReturnType<typeof memoryRelay>, seed: number): App {
  const dict: Dictionary = new Set(EN_WORDS);
  const deps: AppDeps = {
    version: 'test',
    dict: { status: async () => ({ en: { ready: true, words: dict.size }, ru: { ready: false }, 'ru-strict': { ready: false } }), ensure: async () => dict },
    storage: { save: async (s) => s, load: async () => ({ solo: null, friend: null, invite: null }), clear: async () => {} },
    net: {
      relay: relay.relay,
      manualHost: () => Promise.reject(new Error('unused')),
      manualClient: () => Promise.reject(new Error('unused')),
      newRoomCode: () => 'K7Q-XM2',
      normalizeRoomCode: (s) => (/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(s) ? s : null),
      codeType: () => null,
      joinUrl: (r) => `https://example.test/#room=${r}`,
      roomFromLocation: () => null,
    },
    checkStuck: async () => 'moves',
    sw: { register() {}, applyUpdate() {} },
    clock: clock.api,
    random: seeded(seed),
    prefs: { getItem: () => null, setItem() {} },
    env: { online: () => true, onOnlineChange() {}, onHide() {}, onShow() {}, launch: null, copy: async () => {}, showRoom() {} },
  };
  return createApp(deps);
}

const rackIds = (app: App) => app.getState().view!.rack.map((t) => t.id);
const rackValue = (app: App) => app.getState().view!.rack.reduce((sum, t) => sum + t.value, 0);
const toastTexts = (app: App) => app.getState().ui.toasts.map((t) => t.text);

/** Places `word` from the rack along row y, starting at column x. */
function placeWord(app: App, word: string, x: number, y: number) {
  const rack = app.getState().view!.rack;
  [...word].forEach((letter, i) => {
    const tile = rack.find((t) => t.letter === letter && !app.getState().local.placements.some((p) => p.tileId === t.id))!;
    app.actions.selectTile(tile.id);
    app.actions.place(tile.id, x + i, y);
  });
}

test('host and client play a game over the link: host-set rules, stale Ready ignored, redacted views, host-scored moves, forged moves rejected, a kept plan, scoreless end, rematch, goodbye', async () => {
  const clock = manualClock();
  const relay = memoryRelay();
  const host = device(clock, relay, 8);
  const client = device(clock, relay, 99);

  host.actions.host('relay');
  client.actions.join('K7Q-XM2');
  await flush();
  expect(client.getState().screen).toBe('game');
  expect(host.getState().session!.names.client).toBe('Guest');

  // Before Ready the host raises the minimum word length and shortens the timer. The guest's Ready crosses the change on
  // the wire, carrying the rev it was shown, so it does not count: the guest sees the new rules with Ready still open.
  host.actions.setSessionSettings({ minWordLength: 4, timer: { enabled: true, seconds: 120 } });
  client.actions.ready();
  await flush();
  expect(client.getState().session!.settings).toMatchObject({ minWordLength: 4, timer: { enabled: true, seconds: 120 } });
  expect(host.getState().session!.ready.client).toBe(false);
  expect(client.getState().session!.ready.client).toBe(false);

  host.actions.ready();
  client.actions.ready();
  await flush();
  clock.advance(3500);
  await flush();
  expect(host.getState().session!.started).toBe(true);
  expect(client.getState().session!.started).toBe(true);
  // The first turn runs on the new timer, and the rules are fixed once the game has started.
  expect(client.getState().clock.turnEndsAt! - clock.api.now()).toBe(120_000);
  const startedRev = host.getState().session!.rev;
  host.actions.setSessionSettings({ minWordLength: 2 });
  expect(host.getState().session!.rev).toBe(startedRev);

  // Redaction: the client's view has its own rack only; nothing the host sent names a host tile.
  const hostTiles = rackIds(host);
  const cv = client.getState().view!;
  expect(cv.rack).toHaveLength(7);
  expect(cv.bagCount).toBe(86);
  expect(cv).not.toHaveProperty('racks');
  expect(cv).not.toHaveProperty('bag');
  const sentToClient = JSON.stringify(relay.wire.filter((w) => w.from === 'host'));
  for (const id of hostTiles) expect(sentToClient).not.toContain(JSON.stringify(id));

  // COW is a word, but under the new minimum of 4 the host refuses it and nothing is played.
  placeWord(host, 'COW', 6, 7);
  expect(host.getState().local.evaluation).toMatchObject({ ok: false, error: 'too_short' });
  host.actions.play();
  await flush();
  expect(toastTexts(host)).toContain(errorText('too_short', 'COW'));
  expect(client.getState().view!.moveNumber).toBe(0);
  host.actions.recallAll();

  // Host plays COWED across the start square at G8..K8: (3+1+4+1+2) × 2 = 22.
  placeWord(host, 'COWED', 6, 7);
  expect(host.getState().local.evaluation).toMatchObject({ ok: true, score: 22 });
  host.actions.play();
  await flush();
  const afterMove = client.getState().view!;
  expect(afterMove.scores).toEqual({ host: 22, client: 0 });
  expect(afterMove.board[7].slice(6, 11).map((t) => t?.letter).join('')).toBe('COWED');
  expect(afterMove.currentPlayer).toBe('client');
  expect(afterMove.bagCount).toBe(81);

  // A forged client move using one of the host's tiles is refused by the host and changes nothing.
  const hostTile = rackIds(host)[0];
  relay.ends.client!.send({ t: 'intent', intent: { type: 'action', moveNumber: afterMove.moveNumber, action: { type: 'move', placements: [{ x: 11, y: 7, tileId: hostTile }] } } });
  await flush();
  expect(relay.wire.some((w) => w.from === 'host' && w.msg.t === 'reject')).toBe(true);
  expect(client.getState().ui.toasts.some((t) => t.tone === 'bad')).toBe(true);
  expect(host.getState().view!.moveNumber).toBe(afterMove.moveNumber);
  expect(host.getState().view!.board[7][11]).toBeNull();

  // A 3-letter word from the guest (down from the C of COWED) is refused by the host as too short, on the guest's screen too.
  const [down1, down2] = client.getState().view!.rack.filter((t) => !t.blank);
  const placements = [{ x: 6, y: 8, tileId: down1.id }, { x: 6, y: 9, tileId: down2.id }];
  relay.ends.client!.send({ t: 'intent', intent: { type: 'action', moveNumber: afterMove.moveNumber, action: { type: 'move', placements } } });
  await flush();
  expect(relay.wire.some((w) => w.from === 'host' && w.msg.t === 'reject' && w.msg.error === 'too_short')).toBe(true);
  expect(toastTexts(client)).toContain(errorText('too_short', `C${down1.letter}${down2.letter}`));
  expect(host.getState().view!.moveNumber).toBe(afterMove.moveNumber);

  // Two rounds of scoreless turns (client, host, client, host) end the game. While the host has the turn the guest plans
  // two tiles behind COWED: the plan stays through the host's turn and shows on the host's board once it is the guest's.
  client.actions.pass();
  await flush();
  const [plan1, plan2] = client.getState().view!.rack.filter((t) => !t.blank);
  client.actions.place(plan1.id, 11, 7);
  client.actions.place(plan2.id, 12, 7);
  expect(client.getState().local.evaluation).not.toBeNull();
  host.actions.pass();
  await flush();
  expect(client.getState().local.placements.map((p) => p.tileId)).toEqual([plan1.id, plan2.id]);
  clock.advance(200);
  await flush();
  expect(host.getState().remoteDraft?.map((t) => t.letter)).toEqual([plan1.letter, plan2.letter]);
  for (const app of [client, host]) {
    app.actions.pass();
    await flush();
  }
  const hostLeft = rackValue(host);
  const clientLeft = rackValue(client);
  const ended = client.getState().view!.ended!;
  expect(ended.reason).toBe('scoreless_turns');
  expect(ended.finalScores).toEqual({ host: 22 - hostLeft, client: -clientLeft });
  expect(ended.winners).toEqual(['host']);
  expect(host.getState().view!.ended).toEqual(ended);
  expect(client.getState().local.placements).toEqual([]);

  // The host started that game, so the rematch starts with the guest; the series count goes on.
  host.actions.rematch();
  client.actions.rematch();
  await flush();
  expect(client.getState().view).toMatchObject({ moveNumber: 0, ended: null, currentPlayer: 'client' });
  expect(client.getState().session!.wins).toEqual({ host: 1 });

  // The guest leaves on purpose: the host learns it at once and its clock stops.
  client.actions.leave();
  await flush();
  expect(host.getState().gone).toBe(true);
  expect(toastTexts(host)).toContain('Guest left');
  expect(host.getState().clock).toMatchObject({ turnEndsAt: null, heldMs: 120_000 });
});
