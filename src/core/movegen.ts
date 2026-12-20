// "Does this rack have any legal move?" Same rules as rules.evaluate: the main word must be at least
// max(2, minWordLength) long, every cross word at least 2 (and in the dictionary), blanks are wildcards.
// One row search (Appel-Jacobson anchors + precomputed cross-check masks) runs on the board and on its transpose.

import { BOARD_SIZE, CENTER } from './board';
import type { Board, Rules, Tile } from './types';

const N = BOARD_SIZE;
const EMPTY = -1;
/** A board letter outside the alphabet: it continues no word. */
const UNKNOWN = -2;

/**
 * Compact trie in typed arrays; node 0 is the root. A node's children are the consecutive nodes starting at
 * `firstChild`, one per set bit of its child mask, in bit order. Letter index b < 32 is bit b of `lo`, the
 * rest are bit b - 32 of `hi` (Russian has 33 letters).
 */
export interface Trie {
  firstChild: Int32Array;
  lo: Int32Array;
  hi: Int32Array;
  terminal: Uint8Array;
}

/** Builds the trie from words of 2..15 letters; words with letters outside `alphabet` are skipped. */
export function buildTrie(words: Iterable<string>, alphabet: readonly string[]): Trie {
  const code = new Int8Array(0x10000).fill(EMPTY);
  alphabet.forEach((letter, i) => (code[letter.charCodeAt(0)] = i));

  const list: string[] = [];
  let letters = 0;
  outer: for (const word of words) {
    if (word.length < 2 || word.length > N) continue;
    for (let i = 0; i < word.length; i += 1) if (code[word.charCodeAt(i)] < 0) continue outer;
    list.push(word);
    letters += word.length;
  }
  // Any total order works: words sharing a prefix end up contiguous, so every node owns a range of the list.
  list.sort();

  const capacity = letters + 1;
  const firstChild = new Int32Array(capacity);
  const lo = new Int32Array(capacity);
  const hi = new Int32Array(capacity);
  const terminal = new Uint8Array(capacity);
  let size = 1;
  const stack = [0, 0, list.length, 0]; // node, from, to, depth
  while (stack.length > 0) {
    const depth = stack.pop()!;
    const to = stack.pop()!;
    let from = stack.pop()!;
    const node = stack.pop()!;
    while (from < to && list[from].length === depth) {
      terminal[node] = 1;
      from += 1;
    }
    let count = 0;
    for (let i = from; i < to; i = groupEnd(list, i, to, depth)) {
      const b = code[list[i].charCodeAt(depth)];
      if (b < 32) lo[node] |= 1 << b;
      else hi[node] |= 1 << (b - 32);
      count += 1;
    }
    firstChild[node] = size;
    size += count;
    for (let i = from, end = 0; i < to; i = end) {
      end = groupEnd(list, i, to, depth);
      stack.push(childOf(lo, hi, firstChild, node, code[list[i].charCodeAt(depth)]), i, end, depth + 1);
    }
  }
  return {
    firstChild: firstChild.slice(0, size),
    lo: lo.slice(0, size),
    hi: hi.slice(0, size),
    terminal: terminal.slice(0, size)
  };
}

export function hasAnyMove(board: Board, rack: Tile[], trie: Trie, alphabet: readonly string[], rules: Rules): boolean {
  if (rack.length === 0) return false;
  const index = new Map(alphabet.map((letter, i) => [letter, i]));
  const grid = new Int8Array(N * N);
  let empty = true;
  for (let y = 0; y < N; y += 1) {
    for (let x = 0; x < N; x += 1) {
      const tile = board[y][x];
      grid[y * N + x] = tile ? (index.get(tile.letter) ?? UNKNOWN) : EMPTY;
      if (tile) empty = false;
    }
  }
  const rackState: RackState = { counts: new Uint8Array(alphabet.length), blanks: 0, lo: 0, hi: 0, size: rack.length };
  for (const tile of rack) {
    const b = index.get(tile.letter);
    if (tile.blank) rackState.blanks += 1;
    else if (b !== undefined) {
      rackState.counts[b] += 1;
      if (b < 32) rackState.lo |= 1 << b;
      else rackState.hi |= 1 << (b - 32);
    }
  }
  const minLength = Math.max(2, rules.minWordLength);
  // An empty board is symmetric: the transposed search would repeat the same work.
  return searchRows(grid, empty, trie, rackState, minLength) || (!empty && searchRows(transpose(grid), false, trie, rackState, minLength));
}

interface RackState {
  counts: Uint8Array;
  blanks: number;
  /** Letters present on the rack at the start, as child-mask bits. */
  lo: number;
  hi: number;
  size: number;
}

/** Is there a legal move whose main word runs left to right along one row of `grid`? */
function searchRows(grid: Int8Array, empty: boolean, trie: Trie, rack: RackState, minLength: number): boolean {
  const cross = crossMasks(grid, trie);
  const anchor = new Uint8Array(N * N);
  if (empty) anchor[CENTER * N + CENTER] = 1;
  else {
    for (let i = 0; i < N * N; i += 1) {
      const x = i % N;
      anchor[i] = Number(
        grid[i] === EMPTY &&
          ((i >= N && grid[i - N] !== EMPTY) ||
            (i < N * (N - 1) && grid[i + N] !== EMPTY) ||
            (x > 0 && grid[i - 1] !== EMPTY) ||
            (x < N - 1 && grid[i + 1] !== EMPTY))
      );
    }
  }
  const { counts } = rack;

  // Walks the word from `x` on, placing rack tiles on empty cells; the word starts at `start` and must cover the anchor.
  const extend = (row: number, x: number, node: number, start: number, anchorX: number, blanks: number): boolean => {
    if (x < N && grid[row + x] !== EMPTY) {
      const next = step(trie, node, grid[row + x]);
      return next >= 0 && extend(row, x + 1, next, start, anchorX, blanks);
    }
    if (x > anchorX && trie.terminal[node] === 1 && x - start >= minLength) return true;
    if (x === N) return false;
    let lo = trie.lo[node] & cross.lo[row + x];
    let hi = trie.hi[node] & cross.hi[row + x];
    if (blanks === 0) {
      lo &= rack.lo;
      hi &= rack.hi;
    }
    for (let word = 0; word < 2; word += 1) {
      let mask = word === 0 ? lo : hi;
      while (mask !== 0) {
        const bit = mask & -mask;
        mask ^= bit;
        const b = (word << 5) + 31 - Math.clz32(bit);
        const next = childOf(trie.lo, trie.hi, trie.firstChild, node, b);
        // Spending a real tile is never worse than spending a blank on the same letter.
        if (counts[b] > 0) {
          counts[b] -= 1;
          const found = extend(row, x + 1, next, start, anchorX, blanks);
          counts[b] += 1;
          if (found) return true;
        } else if (blanks > 0 && extend(row, x + 1, next, start, anchorX, blanks - 1)) return true;
      }
    }
    return false;
  };

  for (let y = 0; y < N; y += 1) {
    const row = y * N;
    for (let x = 0; x < N; x += 1) {
      if (!anchor[row + x]) continue;
      if (x > 0 && grid[row + x - 1] !== EMPTY) {
        // Tiles directly left of the anchor are part of the word.
        let start = x - 1;
        while (start > 0 && grid[row + start - 1] !== EMPTY) start -= 1;
        if (extend(row, start, 0, start, x, rack.blanks)) return true;
        continue;
      }
      // Otherwise the word may start on free non-anchor cells to the left, at most rack size - 1 of them
      // (a left part ending at another anchor is found from that anchor).
      for (let start = x; ; start -= 1) {
        if (extend(row, start, 0, start, x, rack.blanks)) return true;
        if (start === 0 || x - start >= rack.size - 1 || anchor[row + start - 1]) break;
      }
    }
  }
  return false;
}

/** For each empty cell, the letters whose vertical cross word is valid (all letters when it has no vertical neighbour). */
function crossMasks(grid: Int8Array, trie: Trie): { lo: Int32Array; hi: Int32Array } {
  const lo = new Int32Array(N * N).fill(-1);
  const hi = new Int32Array(N * N).fill(-1);
  for (let i = 0; i < N * N; i += 1) {
    if (grid[i] !== EMPTY) continue;
    const above = i >= N && grid[i - N] !== EMPTY;
    const below = i < N * (N - 1) && grid[i + N] !== EMPTY;
    if (!above && !below) continue;
    let top = i;
    while (top >= N && grid[top - N] !== EMPTY) top -= N;
    let node = 0;
    for (let j = top; j < i && node >= 0; j += N) node = step(trie, node, grid[j]);
    let maskLo = 0;
    let maskHi = 0;
    if (node >= 0) {
      for (let word = 0; word < 2; word += 1) {
        let mask = word === 0 ? trie.lo[node] : trie.hi[node];
        while (mask !== 0) {
          const bit = mask & -mask;
          mask ^= bit;
          const b = (word << 5) + 31 - Math.clz32(bit);
          let end = childOf(trie.lo, trie.hi, trie.firstChild, node, b);
          for (let j = i + N; j < N * N && grid[j] !== EMPTY && end >= 0; j += N) end = step(trie, end, grid[j]);
          if (end >= 0 && trie.terminal[end] === 1) {
            if (word === 0) maskLo |= bit;
            else maskHi |= bit;
          }
        }
      }
    }
    lo[i] = maskLo;
    hi[i] = maskHi;
  }
  return { lo, hi };
}

function transpose(grid: Int8Array): Int8Array {
  const out = new Int8Array(N * N);
  for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) out[x * N + y] = grid[y * N + x];
  return out;
}

/** The child of `node` for letter `b`, or -1. */
function step(trie: Trie, node: number, b: number): number {
  if (b < 0) return -1;
  const present = b < 32 ? (trie.lo[node] >>> b) & 1 : (trie.hi[node] >>> (b - 32)) & 1;
  return present ? childOf(trie.lo, trie.hi, trie.firstChild, node, b) : -1;
}

/** The child of `node` for letter `b`, which must be present: its rank among the node's child bits. */
function childOf(lo: Int32Array, hi: Int32Array, firstChild: Int32Array, node: number, b: number): number {
  return (
    firstChild[node] +
    (b < 32 ? popcount(lo[node] & ~(-1 << b)) : popcount(lo[node]) + popcount(hi[node] & ~(-1 << (b - 32))))
  );
}

function groupEnd(list: string[], from: number, to: number, depth: number): number {
  const c = list[from].charCodeAt(depth);
  let end = from + 1;
  while (end < to && list[end].charCodeAt(depth) === c) end += 1;
  return end;
}

function popcount(v: number): number {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
