// Чтение скважин из выгрузки, сравнение номеров и поиск.
import { readXlsx } from './xlsx-read.js';
import { parseNumber } from './calc.js';

const isBlank = (value) => value === undefined || String(value).trim() === '';

// Заголовок «X»/«Y» могут набрать русскими буквами.
const headerKey = (value) => String(value ?? '').trim().toLowerCase().replaceAll('х', 'x').replaceAll('у', 'y');
const HEADERS = { number: headerKey('Скважина'), x: 'x', y: 'y' };
const HEADER_TITLES = { number: 'Скважина', x: 'X', y: 'Y' };

function findHeader(sheets) {
  let best = null;
  for (const sheet of sheets) {
    for (const row of sheet.rows.slice(0, 30)) {
      const keys = Array.from(row.cells, headerKey);
      const columns = {};
      for (const [field, key] of Object.entries(HEADERS)) {
        const at = keys.indexOf(key);
        if (at >= 0) columns[field] = at;
        if (at >= 0 && keys.indexOf(key, at + 1) >= 0) columns.repeated = HEADER_TITLES[field];
      }
      const found = Object.keys(HEADERS).filter((field) => field in columns).length;
      if (!best || found > best.found) best = { sheet, row, columns, found };
    }
  }
  return best;
}

/*
 * Выгрузка портит часть номеров: Excel принимает номер из трёх чисел через тире за дату (день-месяц-год),
 * из двух — за день и месяц или месяц и год, а у номера из одних цифр теряет ноль впереди.
 * Порядок «день-месяц-год» и правило для нулей проверены на полной выгрузке от 23.12.2026.
 */
const fromDate = ({ day, month, year, parts }) =>
  ({ dmy: [day, month, year % 100], dm: [day, month], my: [month, year % 100] })[parts].join('-');

const describeDate = ({ day, month, year, parts }) => {
  const two = (value) => String(value).padStart(2, '0');
  return { dmy: `${two(day)}.${two(month)}.${year}`, dm: `${two(day)}.${two(month)}`, my: `${two(month)}.${year}` }[parts];
};

const compareNumbers = new Intl.Collator('en').compare;

/**
 * Возвращает пропавшие нули впереди номера. Выгрузка отсортирована по номеру, поэтому число,
 * стоящее не на своём месте, выдаёт потерянный ноль: число N среди номеров, которые начинаются с нуля, — это 0N.
 * items: [{ number, digits }], digits — в ячейке просто число.
 */
function restoreZeros(items) {
  const reliable = items.filter((item) => !item.digits);
  let broken = 0;
  for (let i = 1; i < reliable.length; i++) if (compareNumbers(reliable[i - 1].number, reliable[i].number) > 0) broken++;
  if (broken > reliable.length / 100) return; // файл не отсортирован, судить по соседям нельзя

  const next = [];
  for (let i = items.length - 1, last; i >= 0; i--) {
    next[i] = last;
    if (!items[i].digits) last = items[i].number;
  }
  let previous;
  items.forEach((item, i) => {
    if (!item.digits) {
      previous = item.number;
      return;
    }
    const fits = (number) =>
      (previous === undefined || compareNumbers(previous, number) <= 0) && (next[i] === undefined || compareNumbers(number, next[i]) <= 0);
    if (previous === undefined || fits(item.number)) return;
    const restored = [`0${item.number}`, `00${item.number}`].find(fits);
    if (restored) item.number = restored;
  });
}

/**
 * Разбирает .xlsx: { wells: [{ number, x, y, row }], errors: [{ row, number, message }] }.
 * Плохие строки не пропускаются молча, а попадают в errors.
 * Исправленные номера (пробелы, даты, пропавшие нули) перечислены в cleaned: [{ row, written, number }].
 */
export async function readWells(buffer) {
  const header = findHeader(await readXlsx(buffer));
  const missing = Object.keys(HEADERS).filter((field) => !(field in (header?.columns ?? {})));
  if (missing.length) {
    throw new Error(`В файле нет столбцов: ${missing.map((field) => `«${HEADER_TITLES[field]}»`).join(', ')}.`);
  }
  const { sheet, row: headerRow, columns } = header;
  if (columns.repeated) throw new Error(`Столбец «${columns.repeated}» встречается в файле дважды.`);

  const wells = [];
  const errors = [];
  const cleaned = [];
  const items = sheet.rows
    .slice(sheet.rows.indexOf(headerRow) + 1)
    .filter(({ cells }) => !Array.from(cells).every(isBlank))
    .map(({ number: row, cells, dates }) => {
      const value = cells[columns.number];
      const date = dates[columns.number];
      const written = date ? describeDate(date) : String(value ?? '').trim();
      return { row, cells, written, number: date ? fromDate(date) : withoutSpaces(written), digits: !date && Number.isInteger(value) };
    });
  restoreZeros(items);

  for (const { row, cells, written, number } of items) {
    const x = parseNumber(cells[columns.x]);
    const y = parseNumber(cells[columns.y]);
    const problems = [];
    if (numberProblem(number)) problems.push(numberProblem(number));
    if (x === null) problems.push(isBlank(cells[columns.x]) ? 'не заполнен X' : 'X не является числом');
    if (y === null) problems.push(isBlank(cells[columns.y]) ? 'не заполнен Y' : 'Y не является числом');
    if (!problems.length && (x === 0 || y === 0)) problems.push('в выгрузке нет координат (X или Y равен 0)');
    if (problems.length) errors.push({ row, number, message: problems.join(', ') });
    else {
      wells.push({ number, x, y, row });
      if (number !== written) cleaned.push({ row, written, number });
    }
  }
  return { wells, errors, cleaned };
}

/**
 * Какие номера не брать — решение пользователя: номер 0 и ошибочная скважина с испорченным «нр» (РЅ).
 * Все остальные буквы и шифры (ER, v, n, d, S, M, P, k и другие) нужны.
 * Возвращает, почему номер нельзя взять в базу; пустая строка — номер годится.
 */
export function numberProblem(number) {
  if (!number) return 'нет номера скважины';
  if (/^0+$/.test(number)) return 'номер 0 — это не скважина';
  if (number.includes('РЅ')) return 'ошибочная скважина, номер испорчен (РЅ вместо нр)';
  return '';
}

/** Пробелов в номере скважины не бывает. */
export const withoutSpaces = (text) => String(text).replace(/\s/g, '');

const cleanNumber = (text) => withoutSpaces(text).toLowerCase().replace(/[‐‑‒–—−]/g, '-');

/** Замена букв с запоминанием ответа: номера сравниваются часто, а их тысячи. */
function keyMaker(pairs) {
  const letters = new Map(pairs);
  const known = new Map();
  return (number) => {
    let key = known.get(number);
    if (key === undefined) {
      key = Array.from(cleanNumber(number), (letter) => letters.get(letter) ?? letter).join('');
      known.set(number, key);
    }
    return key;
  };
}

/**
 * Ключ скважины в базе: одинаков у номеров, которые отличаются регистром, пробелами, видом тире
 * или похожими буквами (нр = НР = латинские HP). Латинские n и v не равны русским н и в.
 */
export const identityKey = keyMaker(Array.from('аекмнорстухё', (letter, i) => [letter, 'aekmhopctyxe'[i]]));

// Для поиска правила мягче: буквы, которые путают и по виду, и по звучанию.
const LOOKALIKES = ['аa', 'вvb', 'еёe', 'кk', 'мm', 'нnh', 'оo', 'рpr', 'сcs', 'тt', 'уyu', 'хx', 'дd'];
const foldKey = keyMaker(LOOKALIKES.flatMap((group) => Array.from(group, (letter) => [letter, group[0]])));

/**
 * Поиск по полному номеру. Скважина выдаётся, только если номер совпал с базой.
 * Возвращает { well, spaces, similar }: spaces — в запросе есть пробел (тогда well нет),
 * similar — похожие номера из базы, их можно только предложить.
 */
export function findWell(wells, query) {
  const spaces = /\s/.test(query);
  const well = spaces ? undefined : wells.find((item) => identityKey(item.number) === identityKey(query));
  return { well, spaces, similar: well ? [] : wells.filter((item) => foldKey(item.number) === foldKey(query)) };
}

/** Все скважины, в номере которых есть эта часть. Сначала те, чей номер с неё начинается. */
export function matchingWells(wells, part) {
  const key = foldKey(part);
  if (!key) return [];
  const matches = wells.filter((well) => foldKey(well.number).includes(key));
  const starts = (well) => foldKey(well.number).startsWith(key);
  return [...matches.filter(starts), ...matches.filter((well) => !starts(well))];
}

/** Несколько номеров из одного поля: через запятую, точку с запятой или с новой строки. */
export const splitQuery = (text) => [...new Set(text.split(/[,;\n\r\t]+/).map((part) => part.trim()).filter(Boolean))];
