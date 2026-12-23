// База скважин: правила пополнения. Один и тот же код работает на компьютере (server.mjs) и на телефоне.
// База: { format, updated, offsets: {dX, dY} | null, mapLink, wells: [{ number, x, y }] }.
import { checkOffsets } from './calc.js';
import { identityKey, numberProblem, withoutSpaces } from './wells.js';

const FORMAT = 1;
const SAME_PLACE = 0.001; // метры: меньшая разница — это те же координаты

export const emptyBase = () => ({ format: FORMAT, updated: null, offsets: null, mapLink: '', wells: [] });

const isWell = (well) =>
  typeof well?.number === 'string' && well.number.trim() !== '' && Number.isFinite(well.x) && Number.isFinite(well.y);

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
    wells: raw.wells.filter((well) => !numberProblem(well.number)).map(({ number, x, y }) => ({ number, x, y })),
  };
}

/** Каждая скважина на своей строке: файл можно просмотреть глазами. */
export function baseToText(base) {
  const { wells, ...rest } = base;
  const head = JSON.stringify(rest, null, 1).slice(0, -2);
  return `${head},\n "wells": [\n${wells.map((well) => JSON.stringify(well)).join(',\n')}\n]}\n`;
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

/**
 * Добавляет в базу только новые скважины. Существующие не меняет: расхождения возвращает в отчёте.
 * Отчёт: { added: [номера], same: число, conflicts: [{ number, oldX, oldY, x, y, distance }], twins: [{ number, twin }] }.
 */
export function mergeIntoBase(base, { wells = [], offsets = null, mapLink = '' }, now = new Date()) {
  if (!Array.isArray(wells) || !wells.every(isWell)) throw new Error('Список скважин повреждён.');
  const incoming = offsets ? checkOffsets(offsets) : null;
  if (incoming && base.offsets && (incoming.dX !== base.offsets.dX || incoming.dY !== base.offsets.dY)) {
    throw new Error('В этом файле другие смещения местной системы. База не изменена.');
  }

  const known = new Map(base.wells.map((well) => [identityKey(well.number), well]));
  const places = placeIndex();
  base.wells.forEach(places.add);
  const report = { added: [], same: 0, conflicts: [], twins: [] };
  const fresh = [];

  for (const { number: raw, x, y } of wells) {
    const number = withoutSpaces(raw);
    const old = known.get(identityKey(number));
    if (old) {
      const difference = distance(old, { x, y });
      if (difference < SAME_PLACE) report.same++;
      else report.conflicts.push({ number: old.number, oldX: old.x, oldY: old.y, x, y, distance: difference });
      continue;
    }
    const well = { number, x, y };
    const twin = places.find(well);
    if (twin) report.twins.push({ number, twin: twin.number });
    known.set(identityKey(number), well);
    places.add(well);
    fresh.push(well);
    report.added.push(number);
  }

  return {
    report,
    base: {
      ...base,
      updated: fresh.length ? now.toISOString() : base.updated,
      offsets: base.offsets ?? incoming,
      mapLink: base.mapLink || checkMapLink(mapLink),
      wells: [...base.wells, ...fresh],
    },
  };
}

/**
 * Меняет координаты выбранных скважин: [{ number, oldX, oldY, x, y }].
 * Если их уже изменил кто-то другой, не трогает и возвращает номер в stale.
 */
export function updateInBase(base, updates, now = new Date()) {
  if (!Array.isArray(updates) || !updates.every(isWell)) throw new Error('Список скважин повреждён.');
  const wells = [...base.wells];
  const position = new Map(wells.map((well, i) => [identityKey(well.number), i]));
  const report = { updated: [], stale: [] };
  for (const { number, oldX, oldY, x, y } of updates) {
    const at = position.get(identityKey(number));
    if (at === undefined || wells[at].x !== oldX || wells[at].y !== oldY) {
      report.stale.push(number);
      continue;
    }
    wells[at] = { ...wells[at], x, y };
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
