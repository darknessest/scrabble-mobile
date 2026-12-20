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

## In the app (`src/dict/dictionary.ts`)

- Source: `${VITE_DICT_BASE}/{key}.json.gz`. By default this is
  `https://raw.githubusercontent.com/${VITE_GITHUB_REPO || 'darknessest/scrabble-mobile'}/assets/dicts`. The Pages
  build sets `VITE_GITHUB_REPO` from `GITHUB_REPOSITORY`. `npm run dev` downloads the three files into `.dev-assets/dicts`
  once and serves them at `/dev-dicts`.
- Download: streamed through `DecompressionStream('gzip')`, with progress reported in compressed bytes. Word, plural,
  base and forms are flattened to uppercase, and only words of 2–15 letters from the alphabet are kept (EN `A–Z`; RU the
  33 letters `А–Я` plus `Ё`, with Ё distinct from Е).
- Storage: IndexedDB `scrabble-pwa`, store `dicts`. `{key}` holds one newline-joined string and `{key}:meta` holds
  `{ format: 2, words, savedAt }`. The metadata is written last and is the only thing `dictStatus()` reads. A different
  `format` counts as missing, so a format change forces a fresh download. A failed or partial download is never stored,
  and there are no fallback word lists.
- Upgrade from the previous app (IndexedDB version 3): its downloaded dictionaries (`en`, `ru`, `ru-strict` entry
  arrays) are parked as `legacy:{key}` and converted to this format on first read, so a first run offline keeps them.
  Its plain-text fallback lists are dropped. If carrying them breaks the upgrade, the database opens without them.
- Memory: one `Set` per language at most. Concurrent `ensureDict` calls share one load. The endgame worker reads the
  same IndexedDB entry through `loadWordArray`.

Load time from the stored form, measured in Node on an Apple Silicon Mac with the currently published files (median of
9 runs):

| Key         | Old: `JSON.parse` + Set | New: `split('\n')` + Set |
| ----------- | ----------------------- | ------------------------ |
| `en`        | 78 ms                   | 42 ms                    |
| `ru`        | 200 ms                  | 91 ms                    |
| `ru-strict` | 30 ms                   | 16 ms                    |

## Licences

SOWPODS: public domain. OpenRussian: CC BY-SA. Credit both wherever the dictionaries are redistributed.
