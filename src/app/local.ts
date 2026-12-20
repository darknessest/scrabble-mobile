// Pure helpers for the local (uncommitted) interaction state.

import type { DraftTile, Placement, Tile } from '../core/types';
import type { LocalPlacement } from './types';

/** Keeps the user's order for tiles still on the rack and appends new tiles in rack order. */
export function reconcileOrder(order: string[], rack: Tile[]): string[] {
  const onRack = new Set(rack.map((t) => t.id));
  const kept = order.filter((id) => onRack.has(id));
  const known = new Set(kept);
  return [...kept, ...rack.filter((t) => !known.has(t.id)).map((t) => t.id)];
}

export function moveItem(order: string[], id: string, toIndex: number): string[] {
  if (!order.includes(id)) return order;
  const rest = order.filter((x) => x !== id);
  const at = Math.max(0, Math.min(rest.length, Math.round(toIndex)));
  return [...rest.slice(0, at), id, ...rest.slice(at)];
}

export function toPlacement(p: LocalPlacement): Placement {
  return p.blank ? { x: p.x, y: p.y, tileId: p.tileId, letter: p.letter } : { x: p.x, y: p.y, tileId: p.tileId };
}

export function toDraft(p: LocalPlacement): DraftTile {
  return p.blank ? { x: p.x, y: p.y, letter: p.letter, value: p.value, blank: true } : { x: p.x, y: p.y, letter: p.letter, value: p.value };
}

/** Drafts come from the peer and are display-only, but still must not break the board view. */
export function sanitizeDraft(raw: unknown): DraftTile[] {
  if (!Array.isArray(raw)) return [];
  const cell = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) < 15;
  return raw
    .filter((t): t is DraftTile => !!t && cell(t.x) && cell(t.y) && typeof t.letter === 'string' && t.letter.length <= 2 && Number.isFinite(t.value))
    .slice(0, 7)
    .map((t) => (t.blank ? { x: t.x, y: t.y, letter: t.letter, value: t.value, blank: true } : { x: t.x, y: t.y, letter: t.letter, value: t.value }));
}
