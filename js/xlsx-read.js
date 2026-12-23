// Чтение ячеек .xlsx прямо на устройстве.
import { openZip } from './zip.js';

const ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const decode = (text) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(+dec) : (ENTITIES[name] ?? all));

const attribute = (attributes, name) => {
  const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attributes);
  return match ? decode(match[1] ?? match[2]) : undefined;
};

/** Все элементы с данным именем (с приставкой пространства имён или без): [{ attributes, body }]. */
function elements(xml, name) {
  const pattern = new RegExp(`<(?:\\w+:)?${name}(\\s(?:[^>"']|"[^"]*"|'[^']*')*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'g');
  return Array.from(xml.matchAll(pattern), (m) => ({ attributes: m[1] ?? '', body: m[2] ?? '' }));
}

// Подсказки произношения (rPh) — не часть текста ячейки.
const richText = (xml) =>
  elements(xml.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't').map((t) => decode(t.body)).join('');

function columnIndex(reference) {
  let index = 0;
  for (const letter of /^[A-Z]+/.exec(reference)[0]) index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function cellValue({ attributes, body }, strings) {
  const type = attribute(attributes, 't') ?? 'n';
  if (type === 'inlineStr') return richText(body);
  const raw = elements(body, 'v')[0]?.body;
  if (raw === undefined || raw === '') return '';
  if (type === 'n') return Number(raw);
  if (type === 's') return strings[Number(raw)] ?? '';
  return decode(raw);
}

// Встроенные форматы дат Excel: d — есть день, m — месяц, y — год.
const BUILT_IN_DATES = { 14: 'dmy', 15: 'dmy', 16: 'dm', 17: 'my', 22: 'dmy' };

/** Для каждого стиля ячейки: 'dmy', 'dm', 'my' — это дата; undefined — не дата. */
function dateStyles(xml) {
  const custom = new Map(
    elements(xml, 'numFmt').map(({ attributes }) => {
      const code = (attribute(attributes, 'formatCode') ?? '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '').toLowerCase();
      const parts = ['d', 'm', 'y'].filter((letter) => code.includes(letter)).join('');
      return [attribute(attributes, 'numFmtId'), ['dmy', 'dm', 'my'].includes(parts) ? parts : undefined];
    }),
  );
  return elements(elements(xml, 'cellXfs')[0]?.body ?? '', 'xf').map(({ attributes }) => {
    const id = attribute(attributes, 'numFmtId');
    return custom.has(id) ? custom.get(id) : BUILT_IN_DATES[id];
  });
}

/**
 * Возвращает листы: [{ name, rows: [{ number, cells, dates }] }]. cells — значения по столбцам,
 * dates — для ячеек с датой: столбец -> { day, month, year, parts }, где parts — что показывает Excel.
 */
export async function readXlsx(buffer) {
  const zip = openZip(buffer);
  const workbook = await zip.text('xl/workbook.xml');
  const links = new Map(
    elements(await zip.text('xl/_rels/workbook.xml.rels'), 'Relationship').map(({ attributes }) => [
      attribute(attributes, 'Id'),
      attribute(attributes, 'Target'),
    ]),
  );
  const strings = zip.has('xl/sharedStrings.xml')
    ? elements(await zip.text('xl/sharedStrings.xml'), 'si').map((si) => richText(si.body))
    : [];

  const styles = zip.has('xl/styles.xml') ? dateStyles(await zip.text('xl/styles.xml')) : [];
  const firstDay = Date.UTC(1899, 11, 30) + (/date1904\s*=\s*["'](1|true)/.test(workbook) ? 1462 : 0) * 864e5;

  const sheets = [];
  for (const { attributes } of elements(workbook, 'sheet')) {
    const target = links.get(attribute(attributes, '(?:\\w+:)?id')) ?? '';
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
    if (!zip.has(path)) continue;
    const rows = elements(await zip.text(path), 'row').map((row, i) => {
      const cells = [];
      const dates = {};
      for (const cell of elements(row.body, 'c')) {
        const reference = attribute(cell.attributes, 'r');
        const column = reference ? columnIndex(reference) : cells.length;
        const value = cellValue(cell, strings);
        cells[column] = value;
        const parts = styles[attribute(cell.attributes, 's')];
        if (parts && typeof value === 'number') {
          const date = new Date(firstDay + Math.floor(value) * 864e5);
          dates[column] = { day: date.getUTCDate(), month: date.getUTCMonth() + 1, year: date.getUTCFullYear(), parts };
        }
      }
      return { number: Number(attribute(row.attributes, 'r') ?? i + 1), cells, dates };
    });
    sheets.push({ name: attribute(attributes, 'name') ?? '', rows });
  }
  return sheets;
}
