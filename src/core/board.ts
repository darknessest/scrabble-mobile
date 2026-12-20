import type { Board, Premium } from './types';

export const BOARD_SIZE = 15;
export const CENTER = 7;

// T = TW, D = DW, t = TL, d = DL, * = centre (a DW).
const LAYOUT = [
  'T..d...T...d..T',
  '.D...t...t...D.',
  '..D...d.d...D..',
  'd..D...d...D..d',
  '....D.....D....',
  '.t...t...t...t.',
  '..d...d.d...d..',
  'T..d...*...d..T',
  '..d...d.d...d..',
  '.t...t...t...t.',
  '....D.....D....',
  'd..D...d...D..d',
  '..D...d.d...D..',
  '.D...t...t...D.',
  'T..d...T...d..T'
];

const CODES: Record<string, Premium> = { T: 'TW', D: 'DW', t: 'TL', d: 'DL', '*': 'CENTER' };

/** Indexed [y][x]. */
export const PREMIUMS: (Premium | null)[][] = LAYOUT.map((row) => [...row].map((c) => CODES[c] ?? null));

export function emptyBoard(): Board {
  return Array.from({ length: BOARD_SIZE }, () => Array<null>(BOARD_SIZE).fill(null));
}
