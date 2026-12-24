// База скважин: правила пополнения. Один и тот же код работает на компьютере (server.mjs) и на телефоне.
// База: { format, updated, offsets: {dX, dY} | null, mapLink, wells: [{ number, x, y, filterFrom, filterTo }] }.
// Фильтр (filterFrom, filterTo) есть не у всех скважин, в старых файлах базы его нет совсем.
import { checkOffsets } from './calc.js';
import { identityKey, numberProblem, wellFilter, withoutSpaces } from './wells.js';

const FORMAT = 1;
const SAME_PLACE = 0.001; // метры: меньшая разница — это те же координаты

const PLACE = ['x', 'y'];
const FILTER = ['filterFrom', 'filterTo'];
const EDITABLE = [...PLACE, ...FILTER];
const isUpdate = (update) =>
  typeof update?.number === 'string' && Boolean(update.old) && Object.keys(update.next ?? {}).length > 0 &&
  Object.entries(update.next).every(([field, value]) => EDITABLE.includes(field) && Number.isFinite(value));

export const emptyBase = () => ({ format: FORMAT, updated: null, offsets: null, mapLink: '', wells: [] });

const isDepth = (value) => value === undefined || (Number.isFinite(value) && value >= 0);
const isWell = (well) =>
  typeof well?.number === 'string' && well.number.trim() !== '' && Number.isFinite(well.x) && Number.isFinite(well.y) &&
  isDepth(well.filterFrom) && isDepth(well.filterTo);
const cleanWell = ({ number, x, y, ...rest }) => ({ number, x, y, ...wellFilter(rest) });

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Проверяет содержимое файла базы. */
export function checkBase(raw) {
  if (raw?.format !== FORMAT || !Array.isArray(raw.wells) || !raw.wells.every(isWell)) {
    throw new Error('Это не файл базы скважин.');
  }
  return {
    ...emptyBase(),
    updated: raw.updated ?? null,
    offsets: raw.offsets ? checkOffsets(raw.offsets) : null,
    mapLink: checkMapLink(raw.mapLink ?? ''),
    wells: raw.wells.filter((well) => !numberProblem(well.number)).map(cleanWell),
  };
}

/** Каждая скважина на своей строке: файл можно просмотреть глазами. */
export function baseToText(base) {
  const { wells, ...rest } = base;
  const head = JSON.stringify(rest, null, 1).slice(0, -2);
  return `${head},\n "wells": [\n${wells.map((well) => JSON.stringify(well)).join(',\n')}\n]}\n`;
}

/** Имя файла с датой и временем: файлы, сохранённые в один день, не перепутать. Двоеточие в именах файлов нельзя. */
export function baseFileName(now = new Date()) {
  const time = now.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }).replace(':', '-');
  return `база скважин ${now.toLocaleDateString('ru-RU')} ${time}.json`;
}

/** Чем файл next хуже базы, которая уже есть в телефоне. */
export function baseRemarks(base, next) {
  const hasFilter = ({ wells }) => wells.some(({ filterFrom }) => filterFrom !== undefined);
  return {
    older: Boolean(base.updated && next.updated) && new Date(next.updated) < new Date(base.updated),
    fewer: next.wells.length < base.wells.length,
    noFilter: hasFilter(base) && !hasFilter(next),
  };
}

export function checkMapLink(text) {
  if (typeof text !== 'string') throw new Error('Неверная ссылка на карту.');
  const link = text.trim();
  if (!link) return '';
  let url;
  try {
    url = new URL(link);
  } catch {
    // Ниже общая ошибка.
  }
  const google = url?.protocol === 'https:' &&
    (/^(www\.|maps\.)?google\.[a-z.]+$/.test(url.hostname) || url.hostname === 'maps.app.goo.gl');
  if (!google) throw new Error('Нужна ссылка на Google Карты, она начинается с https://www.google.com/maps/.');
  return link;
}

/** Поиск скважины, стоящей на том же месте. */
function placeIndex() {
  const cells = new Map();
  const cell = (value) => Math.round(value / SAME_PLACE);
  return {
    add(well) {
      const key = `${cell(well.x)} ${cell(well.y)}`;
      cells.set(key, [...(cells.get(key) ?? []), well]);
    },
    find(well) {
      for (const dx of [0, -1, 1]) {
        for (const dy of [0, -1, 1]) {
          const near = cells.get(`${cell(well.x) + dx} ${cell(well.y) + dy}`);
          const twin = near?.find((other) => distance(well, other) < SAME_PLACE);
          if (twin) return twin;
        }
      }
      return undefined;
    },
  };
}

const pick = (well, fields) => Object.fromEntries(fields.map((field) => [field, well[field]]));

/**
 * Добавляет в базу новые скважины, а у прежних — недостающий фильтр.
 * Того, что в базе уже есть, не меняет: расхождения возвращает в отчёте.
 * Отчёт: { added: [номера], filled: [номера], same: сколько совпало по X/Y, twins: [{ number, twin }],
 *   conflicts: [{ number, old: {x, y}, next: {x, y}, distance }] — другие координаты,
 *   filterConflicts: [{ number, old, next }] — другой фильтр (filterFrom, filterTo) }.
 * Пустой фильтр в файле ничего не меняет.
 */
export function mergeIntoBase(base, { wells = [], offsets = null, mapLink = '' }, now = new Date()) {
  if (!Array.isArray(wells) || !wells.every(isWell)) throw new Error('Список скважин повреждён.');
  const incoming = offsets ? checkOffsets(offsets) : null;
  if (incoming && base.offsets && (incoming.dX !== base.offsets.dX || incoming.dY !== base.offsets.dY)) {
    throw new Error('В этом файле другие смещения местной системы. База не изменена.');
  }

  const all = [...base.wells];
  const known = new Map(all.map((well, i) => [identityKey(well.number), i]));
  const places = placeIndex();
  base.wells.forEach(places.add);
  const report = { added: [], filled: [], same: 0, conflicts: [], filterConflicts: [], twins: [] };
  const filled = new Set();

  for (const item of wells) {
    const well = cleanWell({ ...item, number: withoutSpaces(item.number) });
    const { number } = well;
    const at = known.get(identityKey(number));
    if (at !== undefined) {
      const old = all[at];
      const difference = distance(old, well);
      if (difference < SAME_PLACE) report.same++;
      else report.conflicts.push({ number: old.number, old: pick(old, PLACE), next: pick(well, PLACE), distance: difference });
      if (well.filterFrom === undefined) continue;
      if (old.filterFrom === undefined) {
        all[at] = { ...old, ...pick(well, FILTER) };
        if (at < base.wells.length) filled.add(old.number);
      } else if (FILTER.some((field) => old[field] !== well[field])) {
        report.filterConflicts.push({ number: old.number, old: pick(old, FILTER), next: pick(well, FILTER) });
      }
      continue;
    }
    const twin = places.find(well);
    if (twin) report.twins.push({ number, twin: twin.number });
    known.set(identityKey(number), all.length);
    places.add(well);
    all.push(well);
    report.added.push(number);
  }
  report.filled = [...filled];

  return {
    report,
    base: {
      ...base,
      updated: report.added.length || report.filled.length ? now.toISOString() : base.updated,
      offsets: base.offsets ?? incoming,
      mapLink: base.mapLink || checkMapLink(mapLink),
      wells: all,
    },
  };
}

/**
 * Меняет выбранные скважины: [{ number, old, next }] — расхождения из отчёта, координаты или фильтр.
 * Если эти значения уже изменил кто-то другой, не трогает и возвращает номер в stale.
 */
export function updateInBase(base, updates, now = new Date()) {
  if (!Array.isArray(updates) || !updates.every(isUpdate)) throw new Error('Список скважин повреждён.');
  const wells = [...base.wells];
  const position = new Map(wells.map((well, i) => [identityKey(well.number), i]));
  const report = { updated: [], stale: [] };
  for (const { number, old, next } of updates) {
    const at = position.get(identityKey(number));
    if (at === undefined || Object.keys(next).some((field) => wells[at][field] !== old[field])) {
      report.stale.push(number);
      continue;
    }
    wells[at] = { ...wells[at], ...next };
    report.updated.push(wells[at].number);
  }
  return { report, base: { ...base, wells, updated: report.updated.length ? now.toISOString() : base.updated } };
}

/** Меняет смещения и (или) ссылку на общую карту. */
export function changeSettings(base, { offsets, mapLink }) {
  return {
    report: {},
    base: {
      ...base,
      offsets: offsets === undefined ? base.offsets : checkOffsets(offsets),
      mapLink: mapLink === undefined ? base.mapLink : checkMapLink(mapLink),
    },
  };
}
