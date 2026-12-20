import type { GameState, GameView, PlayerId } from '../core/types';
import type { SessionInfo } from '../net/protocol';
import type { Role } from '../app/types';
import { idbDelete, idbGet, idbPut, LEGACY_SESSION_KEY } from './db';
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

const KEY = 'snapshot';

export async function saveSnapshot(snapshot: Snapshot): Promise<void> {
  await idbPut('kv', KEY, snapshot);
}

export async function loadSnapshot(): Promise<Snapshot | null> {
  const current = await idbGet<Snapshot>('kv', KEY);
  if (current?.schema === 4) return current;

  const legacy = await idbGet<unknown>('kv', LEGACY_SESSION_KEY);
  if (legacy === undefined) return null;
  const migrated = migrateLegacySession(legacy);
  if (migrated) await saveSnapshot(migrated);
  await idbDelete('kv', LEGACY_SESSION_KEY);
  return migrated;
}

export async function clearSnapshot(): Promise<void> {
  await Promise.all([idbDelete('kv', KEY), idbDelete('kv', LEGACY_SESSION_KEY)]);
}
