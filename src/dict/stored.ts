// The word lists as IndexedDB keeps them ('dicts' store: `${key}:3` = StoredDict, `${key}:3:meta` = DictMeta). The format is part of
// the key, so versions of the app side by side do not overwrite each other's.

import type { Trie } from '../core/trie';
import type { Language, RuVariant } from '../core/types';
import type { DictKey } from '../app/types';
import { idbGet } from '../storage/db';

/** Bumped whenever the graph or the alphabets (core/tiles.ts, whose order its bits follow) change. */
const FORMAT = 3;
export const graphKey = (key: DictKey) => `${key}:${FORMAT}`;
export const metaKey = (listKey: string) => `${listKey}:meta`;
/** Version 2 kept the words as one text under the plain `${key}`; prepare.ts converts it. */
export const TEXT_FORMAT = 2;
export const LANGUAGE: Record<DictKey, Language> = { en: 'en', ru: 'ru', 'ru-strict': 'ru' };

export interface DictMeta {
  /** Only with a text. */
  format?: number;
  words: number;
  savedAt: number;
}

export interface StoredDict {
  words: number;
  trie: Trie;
}

export function dictKeyFor(language: Language, ruVariant: RuVariant): DictKey {
  if (language === 'en') return 'en';
  return ruVariant === 'strict' ? 'ru-strict' : 'ru';
}

/** The stored list; null when there is none in today's form. */
export async function loadDict(key: DictKey): Promise<StoredDict | null> {
  return (await idbGet<StoredDict>('dicts', graphKey(key))) ?? null;
}
