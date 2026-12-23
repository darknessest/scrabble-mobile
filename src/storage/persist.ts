import type { GameState, GameView, PlayerId } from '../core/types';
import type { SessionInfo } from '../net/protocol';
import type { LocalPlacement, Role } from '../app/types';
import { idbAtomic, idbDelete, LEGACY_SESSION_KEY, request } from './db';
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
  turnMsLeft: number | null;
  /** My tiles laid down but not played yet, and the order of my rack. Missing in saves of earlier versions. */
  placements?: LocalPlacement[];
  rackOrder?: string[];
  /** The page that wrote it, and when that page began or took up the session: one game can be open in several tabs or windows. */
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

/**
 * Whether `stored` stays when this page would save `snap` in its place: another page is further in the same game, or has taken up a
 * game of this kind after this page did (a tab left open on an older move must not undo the newer ones as it closes); or it is the
 * whole game, kept by the host, and `snap` only its guest's copy in the same browser.
 */
function outranks(stored: Snapshot, snap: Snapshot): boolean {
  const same = stored.session.id === snap.session.id;
  if (same && stored.game && !snap.game) return true;
  if (stored.page === snap.page) return false;
  if (same && stored.session.rev !== snap.session.rev) return stored.session.rev > snap.session.rev;
  return (stored.since ?? 0) > (snap.since ?? 0);
}

/**
 * Files the snapshot under its slot and resolves with what the slot holds then. `giveWay`: a newer save there stays (see outranks).
 * Without it the snapshot is written in any case, and without reading first, so that it still lands when the page is closing.
 */
export async function saveSnapshot(snapshot: Snapshot, giveWay = false): Promise<Snapshot | null> {
  const slot = slotOf(snapshot);
  if (!slot) return null;
  return idbAtomic('kv', async (kv) => {
    if (giveWay) {
      const [stored, friend] = await Promise.all([slotKey(slot), slotKey('friend')].map((key) => request<unknown>(kv.get(key)).then(usable)));
      if (stored && outranks(stored, snapshot)) return stored;
      // The game of this invite has started in another tab.
      if (slot === 'invite' && friend?.session.id === snapshot.session.id) return null;
    }
    kv.put(snapshot, slotKey(slot));
    if (slot === 'friend' && snapshot.role === 'host') kv.delete(slotKey('invite'));
    kv.transaction.commit?.(); // now, without a trip back to this page: it may be closing
    return snapshot;
  });
}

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
      // written before the original goes, and an interruption leaves both as they were. A newer save in the slot wins (a tab
      // still on the last version can write the old key again).
      const move = (snap: Snapshot | null, from: string) => {
        const slot = snap && slotOf(snap);
        if (slot && (found[slot]?.savedAt ?? -1) < snap.savedAt) {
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

export async function clearSnapshot(slot: SavedSlot): Promise<void> {
  await idbDelete('kv', slotKey(slot));
}
