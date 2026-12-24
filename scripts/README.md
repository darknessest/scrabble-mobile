# Scripts

## Dictionaries

```bash
npm run dicts:download            # SOWPODS + OpenRussian CSVs -> scripts/data/raw/
npm run dicts:parse               # -> public/dicts/{en,ru,ru-strict}.json
node scripts/parse-dicts.js DIR   # same, written to DIR
```

What the parser keeps and how the app uses the result: see [DICTIONARIES.md](../DICTIONARIES.md).
Background on Russian Scrabble word rules: [RUSSIAN_SCRABBLE_RESEARCH.md](RUSSIAN_SCRABBLE_RESEARCH.md).

## App icon and launch images

Everything in `public/icons/` and `public/splash/` is drawn from [icon.svg](icon.svg): the felt (`#table`) and the tile
(`#tile`). There is no build step and no dependency. To redraw them, in a scratch folder:

1. Take a screenshot of the SVG at each size with any browser (Playwright's Chromium works; `deviceScaleFactor` is the density).

   | File | CSS px @ density | Change to the SVG |
   | --- | --- | --- |
   | `icons/icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | 192, 512, 180 @1 | none |
   | `icons/maskable-512.png` | 512 @1 | `#tile` scaled to 0.82 about the centre |
   | `icons/favicon-32.png` | 32 @1 | `#tile` scaled to 1.35 about the centre |
   | `splash/splash-WxH.png` (device pixels) | the sizes in `index.html` | flat `#1e4d3b` instead of `#table`; `#tile` centred, its face 96 CSS px wide |
   | `splash/splash-1398x2034.png` (iPhone Duo) | 466x678 @3 | flat `#1e4d3b` only |

2. Reduce them to palette PNGs without dithering, for example with Pillow:
   `im.convert('RGB').quantize(160, kmeans=4, dither=0).save(path, optimize=True)`; 16 colours for the launch images.
   Limits: `icon-192` 12 kB, 512s 60 kB, launch images 12 kB. The icons must stay opaque.

iOS reads the icon and the launch image only while the app is added to the Home Screen: an installed copy keeps the old ones
until it is added again. A new iPhone screen size needs its own link in `index.html` and its own image. The Duo uses the
466x678 image open as well, stretched to the open screen, so it carries no tile.
