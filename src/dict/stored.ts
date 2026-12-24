// The word lists as IndexedDB keeps them ('dicts' store: `${key}` = StoredDict, `${key}:meta` = DictMeta). Workers read them too.

import type { Trie } from '../core/trie';
import type { Language, RuVariant } from '../core/types';
import type { DictKey } from '../app/types';
import { idbGet } from '../storage/db';

/** Bumped whenever the graph or the alphabets (core/tiles.ts, whose order its bits follow) change. */
export const FORMAT = 3;
/** Version 2 kept the words as one text; prepare.ts converts it. */
export const TEXT_FORMAT = 2;
export const LANGUAGE: Record<DictKey, Language> = { en: 'en', ru: 'ru', 'ru-strict': 'ru' };

export interface DictMeta {
  format: number;
  words: number;
  savedAt: number;
}

export interface StoredDict {
  format: number;
  words: number;
  trie: Trie;
}

export function dictKeyFor(language: Language, ruVariant: RuVariant): DictKey {
  if (language === 'en') return 'en';
  return ruVariant === 'strict' ? 'ru-strict' : 'ru';
}

/** The stored list; null when there is none in today's form. The endgame worker reads it too. */
export async function loadDict(key: DictKey): Promise<StoredDict | null> {
  const stored = await idbGet<StoredDict | string>('dicts', key);
  return typeof stored === 'object' && stored.format === FORMAT ? stored : null;
}
