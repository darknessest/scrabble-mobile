#!/usr/bin/env node

/**
 * Builds the dictionaries from the raw sources in scripts/data/raw (see download-dicts.js):
 *   en.json         SOWPODS
 *   ru.json         OpenRussian lemmas plus every inflected form
 *   ru-strict.json  OpenRussian lemmas; nouns also get their nominative plurals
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

const RU_WORD = /^[А-ЯЁ]{2,15}$/;

/** A CSV cell holds one form or several alternatives ("то'й, то'ю"), with ' or U+0301 as stress marks. */
function cellParts(cell) {
  if (!cell) return [];
  return cell.split(/[,;]/).map((part) => part.replace(/'|\u0301/g, '').trim().toUpperCase());
}

/** The playable uppercase words in a cell. */
function cellWords(cell) {
  return cellParts(cell).filter((w) => RU_WORD.test(w));
}

/**
 * Full: the lemma plus every form column of its file. Strict: the lemma, and for nouns every nominative plural.
 * Hyphenated or multi-word entries are skipped: they cannot be played. Each word is checked on its own, so a lemma
 * longer than 15 letters still contributes the forms that fit (АБСОЛЮТИЗИРУЕТ of АБСОЛЮТИЗИРОВАТЬ).
 */
async function parseRussianFile(file, pos, strict) {
  const filePath = path.join(RAW_DIR, `ru-${file}.csv`);
  if (!fs.existsSync(filePath)) throw new Error(`OpenRussian file not found: ${filePath}`);

  // Keyed by lemma; `words` holds the playable plurals and forms other than the lemma, in column order.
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
    const lemma = cellParts(cells[0]);
    if (lemma.length !== 1 || !/^[А-ЯЁ]+$/.test(lemma[0]) || RU_EXCLUDED.has(lemma[0])) continue;
    const [word] = lemma;

    const entry = dict.get(word) ?? { lemma: word, pos: [pos], plurals: new Set(), forms: new Set() };
    if (pos === 'noun') for (const w of cellWords(cells[header.indexOf('pl_nom')])) if (w !== word) entry.plurals.add(w);
    if (!strict && FORM_COLUMNS[pos]) {
      header.forEach((name, i) => {
        if (FORM_COLUMNS[pos].test(name)) for (const w of cellWords(cells[i])) if (w !== word) entry.forms.add(w);
      });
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
      for (const w of entry.plurals) existing.plurals.add(w);
      for (const w of entry.forms) existing.forms.add(w);
    }
  }
  const dict = new Map();
  for (const e of merged.values()) {
    const entry = toEntry(e);
    if (entry) dict.set(e.lemma, entry);
  }
  console.log(`✓ ${strict ? 'ru-strict' : 'ru'}: ${dict.size} entries`);
  return dict;
}

/**
 * { word, pos, plural?, forms? }: `plural` is the first nominative plural, `forms` everything else. A lemma that does not
 * fit the board is replaced as `word` by its first playable plural or form; a lemma with no playable word is dropped.
 */
function toEntry({ lemma, pos, plurals, forms }) {
  const rest = [...new Set([...plurals, ...forms])];
  const word = RU_WORD.test(lemma) ? lemma : rest.shift();
  if (!word) return null;
  const entry = { word, pos };
  if (word === lemma && plurals.size > 0) entry.plural = rest.shift();
  if (rest.length > 0) entry.forms = rest;
  return entry;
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
