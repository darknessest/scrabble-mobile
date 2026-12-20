// Two devices playing over a link: host app ↔ wire (JSON) ↔ client app, both driven through their public actions.
// Locks the host-authority contract: the client never receives the host's tiles, the host scores and rejects moves,
// and two rounds of scoreless turns end the game with the same result on both screens.
import { expect, test } from 'vitest';
import type { AppDeps, Dictionary, Link } from './deps';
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
    storage: { save: async () => {}, load: async () => null, clear: async () => {} },
    net: {
      relay: relay.relay,
      manualHost: () => Promise.reject(new Error('unused')),
      manualClient: () => Promise.reject(new Error('unused')),
      newRoomCode: () => 'K7Q-XM2',
      normalizeRoomCode: (s) => (/^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(s) ? s : null),
      joinUrl: (r) => `https://example.test/#room=${r}`,
      roomFromLocation: () => null,
    },
    checkStuck: async () => 'moves',
    sw: { register() {}, applyUpdate() {} },
    clock: clock.api,
    random: seeded(seed),
    prefs: { getItem: () => null, setItem() {} },
    env: { online: () => true, onOnlineChange() {}, onHide() {}, copy: async () => {}, showRoom() {} },
  };
  return createApp(deps);
}

const rackIds = (app: App) => app.getState().view!.rack.map((t) => t.id);
const rackValue = (app: App) => app.getState().view!.rack.reduce((sum, t) => sum + t.value, 0);

test('host and client play a game over the link: redacted views, host-scored moves, forged moves rejected, scoreless end', async () => {
  const clock = manualClock();
  const relay = memoryRelay();
  const host = device(clock, relay, 8);
  const client = device(clock, relay, 99);

  host.actions.host('relay');
  client.actions.join('K7Q-XM2');
  await flush();
  expect(client.getState().screen).toBe('game');
  expect(host.getState().session!.names.client).toBe('Guest');

  host.actions.ready();
  client.actions.ready();
  await flush();
  clock.advance(3500);
  await flush();
  expect(host.getState().session!.started).toBe(true);
  expect(client.getState().session!.started).toBe(true);

  // Redaction: the client's view has its own rack only; nothing the host sent names a host tile.
  const hostTiles = rackIds(host);
  const cv = client.getState().view!;
  expect(cv.rack).toHaveLength(7);
  expect(cv.bagCount).toBe(86);
  expect(cv).not.toHaveProperty('racks');
  expect(cv).not.toHaveProperty('bag');
  const sentToClient = JSON.stringify(relay.wire.filter((w) => w.from === 'host'));
  for (const id of hostTiles) expect(sentToClient).not.toContain(JSON.stringify(id));

  // Host plays COWED across the start square at G8..K8: (3+1+4+1+2) × 2 = 22.
  const rack = host.getState().view!.rack;
  [...'COWED'].forEach((letter, i) => {
    const tile = rack.find((t) => t.letter === letter && !host.getState().local.placements.some((p) => p.tileId === t.id))!;
    host.actions.selectTile(tile.id);
    host.actions.place(tile.id, 6 + i, 7);
  });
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

  // Two rounds of scoreless turns (client, host, client, host) end the game.
  for (const app of [client, host, client, host]) {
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
});
