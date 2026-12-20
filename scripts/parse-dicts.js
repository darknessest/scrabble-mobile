#!/usr/bin/env node

/**
 * Builds the dictionaries from the raw sources in scripts/data/raw (see download-dicts.js):
 *   en.json         SOWPODS
 *   ru.json         OpenRussian lemmas plus every inflected form
 *   ru-strict.json  OpenRussian lemmas; nouns also get their nominative plural
 *
 * Output: a JSON array of { word, pos?, plural?, forms? } entries, uppercase, 2-15 letters.
 * The app flattens word/plural/base/forms into one word list.
 *
 * Run with: node scripts/parse-dicts.js [outDir]   (default: public/dicts)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createReadStream } from 'fs';
import { createInterface } from 'readline';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const RAW_DIR = path.join(__dirname, 'data', 'raw');
const OUTPUT_DIR = path.resolve(process.argv[2] ?? path.join(__dirname, '..', 'public', 'dicts'));

fs.mkdirSync(OUTPUT_DIR, { recursive: true });

// SOWPODS is a Scrabble word list: every word in it is playable, so English needs no exclusions.
// OpenRussian is a general dictionary that also lists place names, countries and a few abbreviations as nouns.
// They are excluded as lemmas only, so inflected forms of ordinary words (ТОГО of ТОТ) stay.
// Personal names are not listed: most of them are also ordinary words (ЛЮБОВЬ, НАДЕЖДА, РОМАН).
const RU_EXCLUDED = new Set([
  'АВСТРАЛИЯ', 'АЗЕРБАЙДЖАН', 'АЛБАНИЯ', 'АЛЖИР', 'АНГОЛА', 'АРГЕНТИНА', 'АРМЕНИЯ', 'АСТРАХАНЬ', 'БАЛАШИХА',
  'БАРНАУЛ', 'БЕЛАРУСЬ', 'БЕЛГОРОД', 'БЕНИН', 'БОЛГАРИЯ', 'БОСНИЯ', 'БРАЗИЛИЯ', 'БРЯНСК', 'БУРКИНАФАСО', 'ВЕНГРИЯ',
  'ВЛАДИВОСТОК', 'ВЛАДИКАВКАЗ', 'ВОЛГОГРАД', 'ВОЛОГДА', 'ВОРОНЕЖ', 'ВОСКРЕСЕНСК', 'ГАБОН', 'ГАМБИЯ', 'ГАНА',
  'ГВИНЕЯ', 'ГВИНЕЯБИСАУ', 'ГЕРМАНИЯ', 'ГЕРЦЕГОВИНА', 'ГРЕЦИЯ', 'ГРУЗИЯ', 'ДАНИЯ', 'ДЕДОВСК', 'ДЖИБУТИ', 'ДМИТРОВ',
  'ЕГИПЕТ', 'ЕГОРЬЕВСК', 'ЕКАТЕРИНБУРГ', 'ЗАМБИЯ', 'ЗАРАЙСК', 'ИВАНОВО', 'ИЖЕВСК', 'ИНДИЯ', 'ИРКУТСК', 'ИСЛАНДИЯ',
  'ИСПАНИЯ', 'ИСТРА', 'ИТАЛИЯ', 'ЙОШКАРОЛА', 'КАБОВЕРДЕ', 'КАЗАНЬ', 'КАЗАХСТАН', 'КАЛИНИНГРАД', 'КАЛУГА', 'КАМЕРУН',
  'КАНАДА', 'КАШИРА', 'КЕМЕРОВО', 'КЕНИЯ', 'КИРГИЗИЯ', 'КИРОВ', 'КИТАЙ', 'КОЛОМНА', 'КОМОРЫ', 'КОРОЛЕВ', 'КОСТРОМА',
  'КОТДИВУАР', 'КРАСНОГОРСК', 'КРАСНОДАР', 'КРАСНОЯРСК', 'КУРСК', 'ЛАТВИЯ', 'ЛИБЕРИЯ', 'ЛИВИЯ', 'ЛИПЕЦК', 'ЛИТВА',
  'ЛОБНЯ', 'ЛУХОВИЦЫ', 'ЛЮБЕРЦЫ', 'МАВРИТАНИЯ', 'МАГНИТОГОРСК', 'МАДАГАСКАР', 'МАКЕДОНИЯ', 'МАЛАВИ', 'МАЛИ',
  'МАРОККО', 'МАХАЧКАЛА', 'МЕКСИКА', 'МОЗАМБИК', 'МОЛДОВА', 'МОСКВА', 'МУРМАНСК', 'МЫТИЩИ', 'НАБЕРЕЖНЫЕЧЕЛНЫ',
  'НАРОФОМИНСК', 'НИГЕР', 'НИГЕРИЯ', 'НИЖНЕВАРТОВСК', 'НИЖНИЙНОВГОРОД', 'НОВАЯЗЕЛАНДИЯ', 'НОВОКУЗНЕЦК',
  'НОВОРОССИЙСК', 'НОВОСИБИРСК', 'НОГИНСК', 'НОРВЕГИЯ', 'ОДИНЦОВО', 'ОМСК', 'ОРЕНБУРГ', 'ОРЕХОВОЗУЕВО', 'ПЕНЗА',
  'ПЕРМЬ', 'ПЕТРОЗАВОДСК', 'ПОДОЛЬСК', 'ПОЛЬША', 'ПОРТУГАЛИЯ', 'ПУШКИНО', 'РАМЕНСКОЕ', 'РЕСПУБЛИКАКОНГО', 'РОССИЯ',
  'РОСТОВНАДОНУ', 'РУМЫНИЯ', 'РЯЗАНЬ', 'САМАРА', 'САНКТПЕТЕРБУРГ', 'САРАНСК', 'САРАТОВ', 'СЕЙШЕЛЫ', 'СЕНЕГАЛ',
  'СЕРБИЯ', 'СЕРГИЕВПОСАД', 'СЕРЕБРЯНЫЕПРУДЫ', 'СЕРПУХОВ', 'СЛОВАКИЯ', 'СЛОВЕНИЯ', 'СМОЛЕНСК', 'СОЛНЕЧНОГОРСК',
  'СОМАЛИ', 'СОЧИ', 'СТАВРОПОЛЬ', 'СТЕРЛИТАМАК', 'СТУПИНО', 'СУДАН', 'СУРГУТ', 'СЬЕРРАЛЕОНЕ', 'ТАГАНРОГ',
  'ТАДЖИКИСТАН', 'ТВЕРЬ', 'ТОГО', 'ТОЛЬЯТТИ', 'ТОМСК', 'ТУЛА', 'ТУНИС', 'ТУРКМЕНИСТАН', 'ТУРЦИЯ', 'ТЮМЕНЬ',
  'УЗБЕКИСТАН', 'УКРАИНА', 'УЛАНУДЭ', 'УЛЬЯНОВСК', 'УФА', 'ФИНЛЯНДИЯ', 'ФРАНЦИЯ', 'ХАБАРОВСК', 'ХИМКИ', 'ХОРВАТИЯ',
  'ЧЕБОКСАРЫ', 'ЧЕЛЯБИНСК', 'ЧЕРЕПОВЕЦ', 'ЧЕРНОГОРИЯ', 'ЧЕХИЯ', 'ЧИТА', 'ШАТУРА', 'ШВЕЦИЯ', 'ЩЕЛКОВО',
  'ЭЛЕКТРОСТАЛЬ', 'ЭРИТРЕЯ', 'ЭСТОНИЯ', 'ЭФИОПИЯ', 'ЮЖНАЯАФРИКА', 'ЯПОНИЯ', 'ЯРОСЛАВЛЬ',
  'ВОЗ', 'ВТО', 'ЕС', 'МВФ', 'ООН', 'РФ', 'США',
]);

async function* lines(filePath) {
  yield* createInterface({ input: createReadStream(filePath, { encoding: 'utf8' }), crlfDelay: Infinity });
}

async function parseSowpods() {
  const filePath = path.join(RAW_DIR, 'sowpods.txt');
  if (!fs.existsSync(filePath)) throw new Error(`SOWPODS file not found: ${filePath}`);

  const dict = new Map();
  for await (const line of lines(filePath)) {
    const word = line.trim().toUpperCase();
    if (/^[A-Z]{2,15}$/.test(word)) dict.set(word, { word });
  }
  console.log(`✓ en: ${dict.size} words`);
  return dict;
}

// OpenRussian CSV columns (tab-separated, matched by header name) that hold inflected forms, per file.
const FORM_COLUMNS = {
  noun: /^(sg|pl)_(nom|gen|dat|acc|inst|prep)$/,
  verb: /^(imperative_(sg|pl)|past_(m|f|n|pl)|presfut_(sg|pl)[123])$/,
  adj: /^(decl_(m|f|n|pl)_(nom|gen|dat|acc|inst|prep)|short_(m|f|n|pl)|comparative|superlative)$/,
  other: null,
};

/**
 * A CSV cell holds one form or several alternatives ("то'й, то'ю"), with ' or U+0301 as stress marks.
 * Returns the valid uppercase words in it.
 */
function cellWords(cell) {
  if (!cell) return [];
  return cell
    .split(/[,;]/)
    .map((part) => part.replace(/'|\u0301/g, '').trim().toUpperCase())
    .filter((w) => /^[А-ЯЁ]{2,15}$/.test(w));
}

/**
 * Full: the lemma plus every form column of its file. Strict: the lemma, and for nouns the nominative plural.
 * Hyphenated or multi-word entries are skipped: they cannot be played.
 */
async function parseRussianFile(file, pos, strict) {
  const filePath = path.join(RAW_DIR, `ru-${file}.csv`);
  if (!fs.existsSync(filePath)) throw new Error(`OpenRussian file not found: ${filePath}`);

  const dict = new Map();
  let header = null;
  for await (const line of lines(filePath)) {
    const cells = line.split('\t');
    if (!header) {
      header = cells.map((name) => name.trim());
      if (header[0] !== 'bare' || (pos === 'noun' && !header.includes('pl_nom'))) {
        throw new Error(`${filePath}: unexpected header ${header.join(',')}`);
      }
      continue;
    }
    const lemma = cellWords(cells[0]);
    if (lemma.length !== 1 || RU_EXCLUDED.has(lemma[0])) continue;
    const [word] = lemma;

    const entry = dict.get(word) ?? { word, pos: [pos] };
    const plural = pos === 'noun' ? cellWords(cells[header.indexOf('pl_nom')]).find((w) => w !== word) : undefined;
    if (plural && !entry.plural) entry.plural = plural;
    if (!strict && FORM_COLUMNS[pos]) {
      const forms = new Set(entry.forms);
      header.forEach((name, i) => {
        if (FORM_COLUMNS[pos].test(name)) for (const w of cellWords(cells[i])) if (w !== word) forms.add(w);
      });
      if (forms.size > 0) entry.forms = [...forms];
    }
    dict.set(word, entry);
  }
  return dict;
}

async function parseRussian(strict) {
  const merged = new Map();
  for (const [file, pos] of [['nouns', 'noun'], ['verbs', 'verb'], ['adjectives', 'adj'], ['others', 'other']]) {
    for (const [word, entry] of await parseRussianFile(file, pos, strict)) {
      const existing = merged.get(word);
      if (!existing) {
        merged.set(word, entry);
        continue;
      }
      existing.pos = [...new Set([...existing.pos, ...entry.pos])];
      existing.plural ??= entry.plural;
      if (entry.forms) existing.forms = [...new Set([...(existing.forms ?? []), ...entry.forms])];
    }
  }
  console.log(`✓ ${strict ? 'ru-strict' : 'ru'}: ${merged.size} lemmas`);
  return merged;
}

function save(name, dict) {
  const json = JSON.stringify([...dict.values()]);
  const outputPath = path.join(OUTPUT_DIR, `${name}.json`);
  fs.writeFileSync(outputPath, json, 'utf8');
  console.log(`  saved ${outputPath} (${(Buffer.byteLength(json) / 1024).toFixed(0)} KB)`);
}

try {
  save('en', await parseSowpods());
  save('ru', await parseRussian(false));
  save('ru-strict', await parseRussian(true));
} catch (error) {
  console.error(error);
  process.exit(1);
}
