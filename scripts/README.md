# Dictionary scripts

```bash
npm run dicts:download            # SOWPODS + OpenRussian CSVs -> scripts/data/raw/
npm run dicts:parse               # -> public/dicts/{en,ru,ru-strict}.json
node scripts/parse-dicts.js DIR   # same, written to DIR
```

What the parser keeps and how the app uses the result: see [DICTIONARIES.md](../DICTIONARIES.md).
Background on Russian Scrabble word rules: [RUSSIAN_SCRABBLE_RESEARCH.md](RUSSIAN_SCRABBLE_RESEARCH.md).
