// A word list as a graph in typed arrays: looked up by rules.evaluate, walked by movegen.

import { BOARD_SIZE } from './board';

/**
 * Compact trie; node 0 is the root. A node's children are the consecutive nodes starting at `firstChild`, one per set bit of its
 * child mask, in bit order. Letter index b < 32 is bit b of `lo`, the rest are bit b - 32 of `hi` (Russian has 33 letters). Equal
 * runs of children are stored once, however many nodes they belong to: words share their endings as well as their beginnings.
 */
export interface Trie {
  firstChild: Int32Array;
  lo: Int32Array;
  hi: Int32Array;
  terminal: Uint8Array;
}

interface Node {
  /** Its letter's index. */
  letter: number;
  lo: number;
  hi: number;
  terminal: number;
  children: Node[];
  firstChild: number;
}

const newNode = (letter: number): Node => ({ letter, lo: 0, hi: 0, terminal: 0, children: [], firstChild: 0 });

/** Builds the trie from words of 2..15 letters; words with letters outside `alphabet` are skipped. */
export function buildTrie(words: Iterable<string>, alphabet: readonly string[]): Trie {
  const code = new Int8Array(0x10000).fill(-1);
  alphabet.forEach((letter, i) => (code[letter.charCodeAt(0)] = i));
  const list: string[] = [];
  outer: for (const word of words) {
    if (word.length < 2 || word.length > BOARD_SIZE) continue;
    for (let i = 0; i < word.length; i += 1) if (code[word.charCodeAt(i)] < 0) continue outer;
    list.push(word);
  }
  // Any total order works: words sharing a prefix end up side by side, so a node is finished once the prefix changes.
  list.sort();

  const root = newNode(-1);
  // The finished nodes. The root comes first, though it is finished last.
  const firstChild = [0];
  const lo = [0];
  const hi = [0];
  const terminal = [0];
  const runs = new Map<number, number[]>(); // hash of a run of children -> where such runs start

  /** Stores the children of a finished node, unless an equal run is there already. */
  const finish = (node: Node) => {
    const { children } = node;
    if (children.length === 0) return;
    children.sort((a, b) => a.letter - b.letter);
    let hash = 0;
    for (const c of children) {
      if (c.letter < 32) node.lo |= 1 << c.letter;
      else node.hi |= 1 << (c.letter - 32);
      hash = Math.imul(hash ^ c.lo, 0x5bd1e995);
      hash = Math.imul(hash ^ (hash >>> 15) ^ c.hi ^ c.firstChild, 0x5bd1e995);
      hash = (hash ^ (hash >>> 13)) + c.terminal;
    }
    const known = runs.get(hash);
    const same = known?.find((at) =>
      children.every((c, i) => c.lo === lo[at + i] && c.hi === hi[at + i] && c.firstChild === firstChild[at + i] && c.terminal === terminal[at + i])
    );
    node.firstChild = same ?? lo.length;
    if (same !== undefined) return;
    if (known) known.push(lo.length);
    else runs.set(hash, [lo.length]);
    for (const c of children) {
      firstChild.push(c.firstChild);
      lo.push(c.lo);
      hi.push(c.hi);
      terminal.push(c.terminal);
    }
  };

  const path = [root]; // the nodes of the word before
  let before = '';
  for (const word of list) {
    let depth = 0;
    while (depth < before.length && word.charCodeAt(depth) === before.charCodeAt(depth)) depth += 1;
    while (path.length > depth + 1) finish(path.pop()!);
    for (; depth < word.length; depth += 1) {
      const node = newNode(code[word.charCodeAt(depth)]);
      path[depth].children.push(node);
      path.push(node);
    }
    path[depth].terminal = 1;
    before = word;
  }
  while (path.length > 0) finish(path.pop()!);
  [firstChild[0], lo[0], hi[0]] = [root.firstChild, root.lo, root.hi];
  return { firstChild: Int32Array.from(firstChild), lo: Int32Array.from(lo), hi: Int32Array.from(hi), terminal: Uint8Array.from(terminal) };
}

/** Whether `word` is in the trie, which was built with the same `alphabet`. */
export function hasWord(trie: Trie, word: string, alphabet: readonly string[]): boolean {
  let node = 0;
  for (let i = 0; i < word.length && node >= 0; i += 1) node = step(trie, node, alphabet.indexOf(word[i]));
  return node >= 0 && trie.terminal[node] === 1;
}

/** The child of `node` for letter `b`, or -1. */
export function step(trie: Trie, node: number, b: number): number {
  if (b < 0) return -1;
  const present = b < 32 ? (trie.lo[node] >>> b) & 1 : (trie.hi[node] >>> (b - 32)) & 1;
  return present ? childOf(trie.lo, trie.hi, trie.firstChild, node, b) : -1;
}

/** The child of `node` for letter `b`, which must be present: its rank among the node's child bits. */
export function childOf(lo: Int32Array, hi: Int32Array, firstChild: Int32Array, node: number, b: number): number {
  return (
    firstChild[node] +
    (b < 32 ? popcount(lo[node] & ~(-1 << b)) : popcount(lo[node]) + popcount(hi[node] & ~(-1 << (b - 32))))
  );
}

function popcount(v: number): number {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
