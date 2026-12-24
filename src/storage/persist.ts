import type { GameState, GameView, PlayerId } from '../core/types';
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
  /** The page that wrote it, and when it last took up the session or played a turn: one game can be open in several tabs or windows. */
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

const movesOf = ({ game, view }: Snapshot) => (game ?? view)?.moveNumber ?? 0;
const playedAt = ({ game, view }: Snapshot) => (game ?? view)?.history.at(-1)?.at ?? 0;

/**
 * Whether `stored` stays when this page would save `snap` in its place: another page is further in the same game, or has played on
 * a game of this kind after this page did (a tab left open on an older move must not undo the newer ones as it closes); or it is
 * the whole game, kept by the host, and `snap` only its guest's copy in the same browser; or it is an unfinished solo game and
 * `snap` a new hand nobody has played on yet.
 */
export function outranks(stored: Snapshot, snap: Snapshot): boolean {
  const same = stored.session.id === snap.session.id;
  if (same && stored.game && !snap.game) return true;
  if (stored.page === snap.page) return false;
  const further = movesOf(stored) - movesOf(snap);
  if (same && further) return further > 0;
  if (!same && snap.role === 'solo' && !movesOf(snap) && movesOf(stored) && !stored.game?.ended) return true;
  return (stored.since ?? 0) > (snap.since ?? 0);
}

/**
 * localStorage: the page that wrote a slot last, or is about to. It can be read at once, so the save of a page that is closing knows
 * without a read of the database, which would come too late, that nobody else has written there.
 */
const writerKey = (slot: SavedSlot) => `scrabble.writer.${slot}`;
function writer(slot: SavedSlot): string | null {
  try {
    return localStorage.getItem(writerKey(slot));
  } catch {
    return null;
  }
}
function noteWriter(slot: SavedSlot, page = ''): void {
  try {
    localStorage.setItem(writerKey(slot), page);
  } catch {
    // no storage: every such save reads first
  }
}

/** The slots this page's latest save was written to. A save still under way may give way in the end, so it does not count. */
const written = new Set<SavedSlot>();

/**
 * Files the snapshot under its slot and resolves with what the slot holds then. `giveWay`: a newer save there stays (see outranks).
 * Without it the snapshot is written in any case. It is written without reading first then, and where this page was the last to
 * write, so that it still lands when the page is closing.
 */
export async function saveSnapshot(snapshot: Snapshot, giveWay = false): Promise<Snapshot | null> {
  const slot = slotOf(snapshot);
  if (!slot) return null;
  const mine = slot !== 'invite' && written.has(slot) && writer(slot) === snapshot.page;
  if (!mine) written.delete(slot);
  noteWriter(slot, snapshot.page); // before the write: a page that closes in the meantime then looks at what is there
  const saving = idbAtomic('kv', async (kv) => {
    if (giveWay && !mine) {
      const [stored, friend] = await Promise.all([slotKey(slot), slotKey('friend')].map((key) => request<unknown>(kv.get(key)).then(usable)));
      if (stored && outranks(stored, snapshot)) {
        if (writer(slot) === snapshot.page) noteWriter(slot, stored.page);
        return stored;
      }
      // The game of this invite has started in another tab.
      if (slot === 'invite' && friend?.session.id === snapshot.session.id) return null;
    }
    kv.put(snapshot, slotKey(slot));
    written.add(slot);
    kv.transaction.commit?.(); // now, without a trip back to this page: it may be closing
    return snapshot;
  });
  // It did not land after all: the slot may hold another page's save.
  saving.then(
    () => {
      if (slot === 'friend' && snapshot.game) dropInviteOf(snapshot).catch(() => undefined); // loading ignores it too
    },
    () => {
      written.delete(slot);
      noteWriter(slot);
    },
  );
  return saving;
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

export async function loadSnapshots(): Promise<SavedSlots> {
  let slots: SavedSlots | null = null;
  try {
    await idbAtomic('kv', async (kv) => {
      const [solo, friend, invite, old, legacy] = await Promise.all(
        [slotKey('solo'), slotKey('friend'), slotKey('invite'), OLD_KEY, LEGACY_SESSION_KEY].map((key) => request<unknown>(kv.get(key))),
      );
      const found: SavedSlots = { solo: usable(solo), friend: usable(friend), invite: usable(invite) };
      slots = found;
      // A save from before the slots, and the previous app's record, move to their slot in this one transaction: the copy is
      // written before the original goes, and an interruption leaves both as they were. A tab still on the last version writes the
      // old key again whenever it is left. So the slot keeps a game that is further in the same session, and of two games the one
      // somebody has played on last.
      const move = (snap: Snapshot | null, from: string) => {
        const slot = snap && slotOf(snap);
        const held = slot && found[slot];
        const same = held?.session.id === snap?.session.id;
        const further = !held || !snap ? 0 : same ? Number(!!snap.game) - Number(!!held.game) || movesOf(snap) - movesOf(held) : playedAt(snap) - playedAt(held);
        if (slot && (!held || (further || snap.savedAt - held.savedAt) > 0)) {
          found[slot] = snap;
          kv.put(snap, slotKey(slot));
        }
        kv.delete(from);
      };
      const oldSnap = usable(old);
      if (oldSnap) move(oldSnap, OLD_KEY);
      if (legacy !== undefined) move(migrateLegacySession(legacy), LEGACY_SESSION_KEY);
    });
  } catch (e) {
    if (!slots) throw e;
    // The move itself failed (a full disk): the originals are untouched, so the games can still be resumed from here.
    console.warn('[persist] saved games not moved to their slots yet', e);
  }
  return slots!;
}

const usable = (record: unknown): Snapshot | null => ((record as Snapshot | undefined)?.schema === 4 ? (record as Snapshot) : null);

/** Empties a slot; with `session`, only while it holds that one: another tab may have saved its own there. */
export async function clearSnapshot(slot: SavedSlot, session?: string): Promise<void> {
  await idbAtomic('kv', async (kv) => {
    const stored = session === undefined ? null : usable(await request<unknown>(kv.get(slotKey(slot))));
    if (!stored || stored.session.id === session) kv.delete(slotKey(slot));
  });
}
