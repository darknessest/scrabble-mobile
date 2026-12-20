import type { Language, Tile } from './types';

export interface TileSpec {
  /** '' for the blank. */
  letter: string;
  count: number;
  value: number;
}

function specs(table: string): TileSpec[] {
  return table.split(' ').map((entry) => {
    const [letter, count, value] = entry.split(':');
    return { letter: letter === '_' ? '' : letter, count: Number(count), value: Number(value) };
  });
}

// letter:count:value, '_' is the blank.
export const TILE_SETS: Record<Language, TileSpec[]> = {
  en: specs(
    'A:9:1 B:2:3 C:2:3 D:4:2 E:12:1 F:2:4 G:3:2 H:2:4 I:9:1 J:1:8 K:1:5 L:4:1 M:2:3 N:6:1 O:8:1 P:2:3 Q:1:10 R:6:1 ' +
      'S:4:1 T:6:1 U:4:1 V:2:4 W:2:4 X:1:8 Y:2:4 Z:1:10 _:2:0'
  ),
  ru: specs(
    'А:8:1 Б:2:3 В:4:1 Г:2:3 Д:4:2 Е:8:1 Ё:1:3 Ж:1:5 З:2:5 И:5:1 Й:1:4 К:4:2 Л:4:2 М:3:2 Н:5:1 О:10:1 П:4:2 Р:5:1 ' +
      'С:5:1 Т:5:1 У:4:2 Ф:1:10 Х:1:5 Ц:1:5 Ч:1:5 Ш:1:8 Щ:1:10 Ъ:1:10 Ы:2:4 Ь:2:3 Э:1:8 Ю:1:8 Я:2:3 _:2:0'
  )
};

const ALPHABETS: Record<Language, string[]> = {
  en: TILE_SETS.en.filter((s) => s.letter).map((s) => s.letter),
  ru: TILE_SETS.ru.filter((s) => s.letter).map((s) => s.letter)
};

/** Playable letters in tile-set order. Shared array: do not mutate. */
export function alphabet(language: Language): string[] {
  return ALPHABETS[language];
}

/** Fisher-Yates, in place. */
export function shuffle<T>(items: T[], rng: () => number = Math.random): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export function createBag(language: Language, rng: () => number = Math.random): Tile[] {
  const tiles: Tile[] = [];
  for (const { letter, count, value } of TILE_SETS[language]) {
    for (let i = 0; i < count; i += 1) {
      tiles.push(letter ? { id: '', letter, value } : { id: '', letter: '', value: 0, blank: true });
    }
  }
  shuffle(tiles, rng);
  // Ids are assigned after shuffling so an id says nothing about its letter.
  tiles.forEach((tile, i) => (tile.id = `t${i}`));
  return tiles;
}
