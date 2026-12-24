import type { GameState, GameView, HistoryEntry, PlayerId } from '../core/types';
import type { SessionInfo } from '../net/protocol';
import type { LocalPlacement, Role } from '../app/types';
import { idbAtomic, LEGACY_SESSION_KEY, request } from './db';
import { migrateLegacySession } from './legacy';

export interface Snapshot {
  schema: 4;
  savedAt: number;
  role: Role;
  me: PlayerId;
  session: SessionInfo;
  /** Full state, host and solo only. */
  game: GameState | null;
  /** Last received view, client only. */
  view: GameView | null;
  /** Relay room code, to re-join after a reload. */
  room: string | null;
  /** Host: how it was linked last; a game on the same Wi-Fi keeps the room it had. Missing in saves of earlier versions. */
  method?: 'relay' | 'manual';
  turnMsLeft: number | null;
  /** My tiles laid down but not played yet, and the order of my rack. Missing in saves of earlier versions. */
  placements?: LocalPlacement[];
  rackOrder?: string[];
  /** The page that wrote it, and when it last took up the session or saw a turn played: one game can be open in several tabs. */
  page?: string;
  since?: number;
}

/**
 * Where a session is kept: a solo game, a game with a friend that has started (host or client), and a host's invite nobody has
 * played on yet. They never replace each other, except that a host game that starts takes its invite's place.
 */
export type SavedSlot = 'solo' | 'friend' | 'invite';
export type SavedSlots = Record<SavedSlot, Snapshot | null>;

const slotKey = (slot: SavedSlot) => `snapshot:${slot}`;
/** The one key every kind of session shared before the slots. */
const OLD_KEY = 'snapshot';

/** null: a client whose game has not started has nothing to keep (its room is in the URL). */
export function slotOf({ role, session }: Pick<Snapshot, 'role' | 'session'>): SavedSlot | null {
  if (role === 'solo') return 'solo';
  if (session.started) return 'friend';
  return role === 'host' ? 'invite' : null;
}

const history = ({ game, view }: Snapshot) => (game ?? view)?.history ?? [];
/** The turns somebody took. One that ran out is none: a window left open passes its turns by itself. */
const turnsOf = (snap: Snapshot) => history(snap).filter(byHand);
export const byHand = (e: HistoryEntry | undefined): boolean => !!e && !(e.type === 'pass' && e.timeout);
/** How much further `a` is than `b`, two saves of the same game. */
const ahead = (a: Snapshot, b: Snapshot) => turnsOf(a).length - turnsOf(b).length || history(a).length - history(b).length;
/** When the last turn ended: two saves equally far with different ones have gone separate ways. */
const lastAt = (snap: Snapshot) => history(snap).at(-1)?.at;
/** When somebody last took a turn. */
export const playedAt = (snap: Snapshot) => turnsOf(snap).at(-1)?.at ?? 0;
/** A time still to come is from a clock that has been put back since: it counts as long ago, or nothing could follow it. */
const past = (at: number) => (at > Date.now() ? 1 : at);
/** When its page last took it up or saw a turn played. A save of an earlier version has only the turn to go by. */
const sinceOf = (snap: Snapshot) => past(snap.since ?? playedAt(snap));

/**
 * Whether `stored` stays when a page would save `snap` in its place. An unfinished solo game stays until a new hand has its first
 * turn. Otherwise a page replaces what it wrote itself, and what another page wrote unless that is newer: in the same game the one
 * that is further, or that was saved first when both have played this turn; of two games of a kind the one played on or taken up last.
 */
export function outranks(stored: Snapshot, snap: Snapshot): boolean {
  const same = stored.session.id === snap.session.id;
  const newHand = snap.role === 'solo' && !turnsOf(snap).length;
  if (!same && newHand && turnsOf(stored).length && !stored.game?.ended) return true;
  if (stored.page === snap.page) return false;
  if (same) {
    // The host's whole game, and its guest's copy in the same browser.
    if (!stored.game !== !snap.game) return !!stored.game;
    const further = ahead(stored, snap);
    if (further) return further > 0;
    if (lastAt(stored) !== lastAt(snap)) return true;
  }
  return sinceOf(stored) > sinceOf(snap);
}

/**
 * localStorage: the game of a page as it was left. The database may answer a closing page too late, this is written at once. The
 * next load files it like any other save. An invite needs none: nothing is played on it.
 */
const leftKey = (slot: SavedSlot) => `scrabble.left.${slot}`;
function leftIn(slot: SavedSlot): Snapshot | null {
  try {
    return usable(JSON.parse(localStorage.getItem(leftKey(slot)) ?? 'null'));
  } catch {
    return null;
  }
}
function setLeft(slot: SavedSlot, snapshot: Snapshot | null): void {
  try {
    if (snapshot) localStorage.setItem(leftKey(slot), JSON.stringify(snapshot));
    else localStorage.removeItem(leftKey(slot));
  } catch {
    // no storage: what the database holds has to do
  }
}

/** localStorage: this device has saved a game before, so there may be one now. */
const SAVED_KEY = 'scrabble.saved';
export function everSaved(): boolean {
  try {
    return localStorage.getItem(SAVED_KEY) !== null;
  } catch {
    return false;
  }
}
function noteSaved(): void {
  try {
    localStorage.setItem(SAVED_KEY, '1');
  } catch {
    // no storage: Home is drawn without waiting
  }
}

/**
 * Files the snapshot under its slot, unless a newer save by another page is there (see outranks): it never writes without looking.
 * Resolves with what the slot holds then. `leaving`: the page may be closing.
 */
export async function saveSnapshot(snapshot: Snapshot, leaving = false): Promise<Snapshot | null> {
  const slot = slotOf(snapshot);
  if (!slot) return null;
  if (leaving && slot !== 'invite') {
    const left = leftIn(slot);
    if (!left || !outranks(left, snapshot)) setLeft(slot, snapshot);
  }
  const kept = await idbAtomic('kv', async (kv) => {
    const [stored, friend] = await Promise.all([slotKey(slot), slotKey('friend')].map((key) => request<unknown>(kv.get(key)).then(usable)));
    if (stored && outranks(stored, snapshot)) return stored;
    // The game of this invite has started in another tab.
    if (slot === 'invite' && friend?.session.id === snapshot.session.id) return null;
    kv.put(snapshot, slotKey(slot));
    return snapshot;
  });
  if (kept !== snapshot) return kept;
  noteSaved();
  // It landed, so what this page left behind before is out of date: it must not come back once the game is removed.
  const left = leftIn(slot);
  if (left && left.page === snapshot.page && left.savedAt <= snapshot.savedAt) setLeft(slot, null);
  if (slot === 'friend' && snapshot.game) dropInviteOf(snapshot).catch(() => undefined); // loading ignores it too
  return kept;
}

/** The invite of a game that has started is used up; one for another room, in another tab, stays. */
async function dropInviteOf(started: Snapshot): Promise<void> {
  await idbAtomic('kv', async (kv) => {
    const invite = usable(await request<unknown>(kv.get(slotKey('invite'))));
    if (invite && inviteOf(invite, started)) kv.delete(slotKey('invite'));
  });
}
/** Whether this invite is the one `started` began with. */
export const inviteOf = (invite: Snapshot, started: Snapshot | null): boolean =>
  !!started && (invite.session.id === started.session.id || (invite.room !== null && invite.room === started.room));

/** Resolves as soon as the slots are read. What is moved on the way commits after that, and may fail without a loss. */
export const loadSnapshots = () => new Promise<SavedSlots>((resolve, reject) => void readSlots(resolve).then(resolve, reject));

async function readSlots(known: (slots: SavedSlots) => void): Promise<SavedSlots> {
  let slots: SavedSlots | null = null;
  const left = (['solo', 'friend'] as const).map((slot) => ({ slot, snap: leftIn(slot) }));
  try {
    await idbAtomic('kv', async (kv) => {
      const [solo, friend, invite, old, legacy] = await Promise.all(
        [slotKey('solo'), slotKey('friend'), slotKey('invite'), OLD_KEY, LEGACY_SESSION_KEY].map((key) => request<unknown>(kv.get(key))),
      );
      const found: SavedSlots = { solo: usable(solo), friend: usable(friend), invite: usable(invite) };
      slots = found;
      const file = (slot: SavedSlot, snap: Snapshot) => {
        found[slot] = snap;
        kv.put(snap, slotKey(slot));
      };
      for (const { slot, snap } of left) {
        const held = found[slot];
        if (snap && (!held || (held.page === snap.page ? newer(snap, held) > 0 : !outranks(held, snap)))) file(slot, snap);
      }
      // A save from before the slots, and the previous app's record, move to their slot in this one transaction: the copy is
      // written before the original goes, and an interruption leaves both as they were. A tab still on the last version writes the
      // old key again whenever it is left. So the slot keeps a game that is further in the same session, and of two games the one
      // somebody has played on last.
      const move = (snap: Snapshot | null, from: string) => {
        const slot = snap && slotOf(snap);
        if (slot && (!found[slot] || newer(snap, found[slot]) > 0)) file(slot, snap);
        kv.delete(from);
      };
      const oldSnap = usable(old);
      if (oldSnap) move(oldSnap, OLD_KEY);
      if (legacy !== undefined) move(migrateLegacySession(legacy), LEGACY_SESSION_KEY);
      known(found);
    });
    for (const { slot, snap } of left) if (snap && leftIn(slot)?.savedAt === snap.savedAt) setLeft(slot, null);
  } catch (e) {
    if (!slots) throw e;
    // The move itself failed (a full disk): the originals are untouched, so the games can still be resumed from here.
    console.warn('[persist] saved games not moved to their slots yet', e);
  }
  return slots!;
}

/** Of two saves by one page, or one of which does not say which page wrote it: above zero when `a` is the newer one. */
function newer(a: Snapshot, b: Snapshot): number {
  const played = a.session.id === b.session.id ? Number(!!a.game) - Number(!!b.game) || ahead(a, b) : past(playedAt(a)) - past(playedAt(b));
  return played || a.savedAt - b.savedAt;
}

const usable = (record: unknown): Snapshot | null => ((record as Snapshot | undefined)?.schema === 4 ? (record as Snapshot) : null);

/** Empties a slot; with `session`, only while it holds that one: another tab may have saved its own there. */
export async function clearSnapshot(slot: SavedSlot, session?: string): Promise<void> {
  if (session === undefined || leftIn(slot)?.session.id === session) setLeft(slot, null);
  await idbAtomic('kv', async (kv) => {
    const stored = session === undefined ? null : usable(await request<unknown>(kv.get(slotKey(slot))));
    if (!stored || stored.session.id === session) kv.delete(slotKey(slot));
  });
}
