import type { GameState, GameView, PlayerId } from '../core/types';
import type { SessionInfo } from '../net/protocol';
import type { Role } from '../app/types';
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

export async function saveSnapshot(snapshot: Snapshot): Promise<void> {
  const slot = slotOf(snapshot);
  if (!slot) return;
  await idbAtomic('kv', async (kv) => {
    kv.put(snapshot, slotKey(slot));
    if (slot === 'friend' && snapshot.role === 'host') kv.delete(slotKey('invite'));
    kv.transaction.commit?.(); // now, without a trip back to this page: it may be closing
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
