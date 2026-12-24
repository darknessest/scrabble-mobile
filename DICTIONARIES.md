# Dictionaries

Three word lists, picked per game: `en` (SOWPODS), `ru` (OpenRussian, every inflected form) and `ru-strict`
(OpenRussian lemmas, plus every nominative plural of nouns). Each game uses exactly one of them; `ru` never falls back to
`ru-strict` or the other way round.

| Key         | Source                                     | Words   | JSON     | `.json.gz` |
| ----------- | ------------------------------------------ | ------- | -------- | ---------- |
| `en`        | SOWPODS (public domain)                    | 267,752 | 5.65 MB  | 0.75 MB    |
| `ru`        | OpenRussian (CC BY-SA), lemmas + all forms | 541,664 | 14.02 MB | 1.92 MB    |
| `ru-strict` | OpenRussian, lemmas + noun plurals         | 77,086  | 3.14 MB  | 0.39 MB    |

Sizes are from `scripts/parse-dicts.js` run on the December 2025 raw data. Word counts are after the app's filtering
(below). The files published on `assets` before this parser change hold 405,691 (`ru`) and 77,847 (`ru-strict`)
words; the next workflow run on `main` replaces them.

## Pipeline

```
scripts/download-dicts.js  ->  scripts/data/raw/ (sowpods.txt, ru-*.csv; gitignored)
scripts/parse-dicts.js     ->  public/dicts/{en,ru,ru-strict}.json (gitignored)
.github/workflows/dictionaries.yml: gzip -9, push to the `assets` branch
```

The workflow runs weekly, on manual dispatch, and on pushes to `main` that touch the scripts. It never runs from a
feature branch push, because it publishes to the shared `assets` branch.

- **English**: every SOWPODS word of 2–15 letters. SOWPODS is a Scrabble list, so nothing else is filtered.
- **Russian**: the OpenRussian CSVs are read by header name. Cells with alternatives (`то'й, то'ю`) are split, stress
  marks are removed, and hyphenated or multi-word entries are skipped. Lemmas that are place names, countries or
  abbreviations (`RU_EXCLUDED`) are dropped. Personal names are not excluded, because most are also ordinary words
  (ЛЮБОВЬ, НАДЕЖДА, РОМАН). Full forms come from `sg_*`/`pl_*` (nouns), `imperative_*`/`past_*`/`presfut_*` (verbs),
  and `decl_*`/`short_*`/`comparative`/`superlative` (adjectives). Every word is checked for length on its own, so a lemma
  longer than 15 letters still contributes the forms that fit (АБСОЛЮТИЗИРУЕТ of АБСОЛЮТИЗИРОВАТЬ); such an entry uses its
  first playable form as `word`. Strict keeps every alternative nominative plural (СЕКТОРА and СЕКТОРЫ).

The output is a JSON array of `{ word, pos?, plural?, forms? }` entries, the format earlier app versions also read.

## In the app (`src/dict`)

- Source: `${VITE_DICT_BASE}/{key}.json.gz`. By default this is
  `https://raw.githubusercontent.com/${VITE_GITHUB_REPO || 'darknessest/scrabble-mobile'}/assets/dicts`. The Pages
  build sets `VITE_GITHUB_REPO` from `GITHUB_REPOSITORY`. `npm run dev` downloads the three files into `.dev-assets/dicts`
  once and serves them at `/dev-dicts`.
- Download (`prepare.ts`, in a worker of its own): streamed through `DecompressionStream('gzip')`, with progress reported in
  compressed bytes. Word, plural, base and forms are flattened to uppercase, and only words of 2–15 letters from the alphabet
  are kept (EN `A–Z`; RU the 33 letters `А–Я` plus `Ё`, with Ё distinct from Е). The words then become a graph
  (`core/trie.ts`): typed arrays in which words share their beginnings and their endings.
- Storage (`stored.ts`): IndexedDB `scrabble-pwa`, store `dicts`. `{key}:3` holds `{ words, trie }` and `{key}:3:meta` holds
  `{ words, savedAt }`, the only thing `dictStatus()` reads. Both are written in one transaction. A failed or partial
  download is never stored, and there are no fallback word lists. The graph's bits follow the order of the tile sets in
  `core/tiles.ts`: a change there needs a new format number (the 3), and with it a new key.
- Upgrades: format 2 kept the words as one newline-joined string under the plain `{key}`; it is converted when the list is first
  needed, without a download. The text stays beside the graph for a week, for windows of the version before that are still open and
  for a release that is taken back; an older version opened after that downloads its own copy. On a full device the graph cannot be
  stored: it is then made again at every start. The dictionaries of the previous app (IndexedDB version 3) are converted in the
  same way; the database upgrade parks them as `legacy:{key}`, without the plain-text fallback lists.
- Memory: the graph itself is what `has()` walks, so a list costs its arrays and nothing on the JavaScript heap. The endgame
  worker gets a copy from the page when the bag is empty.

Starting a solo game with the list already on the device, in Chromium slowed down four times (about a mid-range phone):

| Key  | Set of strings (format 2)                      | Graph (format 3)            |
| ---- | ---------------------------------------------- | --------------------------- |
| `en` | 790 ms, 618 ms of it in one task; 11 MB heap   | 210 ms; 2.1 MB of arrays    |
| `ru` | 1,890 ms, 1,621 ms of it in one task; 27 MB    | 180 ms; 1.5 MB of arrays    |

## Licences

SOWPODS: public domain. OpenRussian: CC BY-SA. Credit both wherever the dictionaries are redistributed.
