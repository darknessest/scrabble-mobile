// Everything the app layer needs from the outside world. main.ts wires the real modules; probes pass fakes.

import type { GameState, RuVariant, WordList } from '../core/types';
import type { WireMessage } from '../net/protocol';
import type { SavedSlot, SavedSlots, Snapshot } from '../storage/persist';
import type { DictKey, LinkStatus } from './types';

/** The part of net/peer's PeerLink the app uses. */
export interface Link {
  readonly status: LinkStatus;
  send(msg: WireMessage): void;
  onMessage(fn: (msg: WireMessage) => void): void;
  onStatus(fn: (status: LinkStatus, detail: string | null) => void): void;
  /** Relay host: whether another device may take the empty guest seat (yes until the game starts). Missing on other links. */
  seatOpen?(open: boolean): void;
  close(): void;
}

export type Dictionary = WordList & { size: number };

export interface AppDeps {
  version: string;
  dict: {
    status(): Promise<Record<DictKey, { ready: boolean; words?: number }>>;
    /** onProgress receives the download fraction, 0..1. */
    ensure(key: DictKey, onProgress: (progress: number) => void): Promise<Dictionary>;
  };
  storage: {
    /**
     * Files the snapshot under its own slot (see slotOf), unless a newer save by another page is there; the other slots stay as they
     * are. Resolves with what the slot holds then. `leaving`: the page may be closing, so it also has to be kept at once.
     */
    save(snapshot: Snapshot, leaving: boolean): Promise<Snapshot | null>;
    load(): Promise<SavedSlots>;
    /** Known without a read: whether there may be something to load. */
    everSaved?(): boolean;
    /** `session`: only while the slot holds that session. */
    clear(slot: SavedSlot, session?: string): Promise<void>;
  };
  /** `log` receives the link's diagnostic lines. */
  net: {
    /** null when no relay is configured (VITE_RELAY_URL unset). */
    relay: ((room: string, role: 'host' | 'client', log: (line: string) => void) => Link) | null;
    manualHost(log: (line: string) => void): Promise<Link & { offerCode: string; acceptAnswer(code: string): Promise<void> }>;
    manualClient(offerCode: string, log: (line: string) => void): Promise<Link & { answerCode: string }>;
    newRoomCode(): string;
    /** Accepts a typed room code or a join URL. */
    normalizeRoomCode(input: string): string | null;
    /** What a pairing code is; null when the text is not one. */
    codeType(text: string): 'offer' | 'answer' | null;
    joinUrl(room: string): string;
    roomFromLocation(): string | null;
  };
  checkStuck(state: GameState, ruVariant: RuVariant): Promise<'stuck' | 'moves' | 'unavailable'>;
  sw: { register(onUpdateReady: () => void): void; applyUpdate(): void };
  clock: {
    now(): number;
    setTimeout(fn: () => void, ms: number): number;
    clearTimeout(id: number): void;
    /** Runs fn before the next paint (requestAnimationFrame). */
    frame(fn: () => void): void;
  };
  random(): number;
  prefs: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  env: {
    online(): boolean;
    onOnlineChange(fn: (online: boolean) => void): void;
    /** pagehide, or visibilitychange to hidden. */
    onHide(fn: () => void): void;
    /** The page is in view again. */
    onShow(fn: () => void): void;
    /** The address was here before (a reload, or a tab the browser brought back): it is not a link somebody has just opened. */
    returning?: boolean;
    /** The home-screen shortcut this page was opened from. */
    launch: 'solo' | 'host' | null;
    copy(text: string): Promise<void>;
    /** Mirrors the client's relay room into the address bar, so a reload re-joins it; null clears it. */
    showRoom(room: string | null): void;
  };
}
