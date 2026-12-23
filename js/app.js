import { baseToText, checkBase, emptyBase } from './base.js';
import { convertLocal, formatDegrees, formatMeters, parseNumber } from './calc.js';
import { coordinatesText, googleLink, listHtml, listText, tableHtml, toGpx, toKml, toXlsx } from './export.js';
import { drawScheme, fitView } from './scheme.js';
import { openStorage } from './storage.js';
import { findWell, identityKey, matchingWells, readWells, splitQuery, withoutSpaces } from './wells.js';

const $ = (id) => document.getElementById(id);

/* ---------- Данные ---------- */

const storage = openStorage();
document.documentElement.dataset.device = storage.phone ? 'phone' : 'computer';
let base = emptyBase();

// Личный список «Результат» хранится в браузере и в общую базу не попадает.
// Точка: { id, number, x, y, fromBase } — местные X/Y.
const LIST_KEY = 'координаты-скважин';
let points = [];
try {
  const saved = JSON.parse(localStorage.getItem(LIST_KEY));
  points = (saved?.points ?? []).map(({ row, fromBase = Boolean(row), ...point }) => ({ ...point, fromBase }));
} catch {
  // Повреждённая запись: начинаем с пустого списка.
}

function savePoints() {
  try {
    localStorage.setItem(LIST_KEY, JSON.stringify({ points }));
  } catch {
    showMessage('Не удалось сохранить список. После закрытия программы он пропадёт.', 'error');
  }
}

/** Принимает новое состояние базы; у точек из базы обновляет координаты. */
function useBase(next) {
  if (next === base) return;
  base = next;
  const wells = new Map(base.wells.map((well) => [identityKey(well.number), well]));
  points = points.map((point) => {
    const well = point.fromBase && wells.get(identityKey(point.number));
    return well ? { ...point, number: well.number, x: well.x, y: well.y } : point;
  });
  savePoints();
  render();
  updateQuery();
}

/* ---------- Мелочи интерфейса ---------- */

function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2500);
}

const clearMessages = () => $('messages').replaceChildren();
function showMessage(text, kind = '', list = []) {
  const message = el('div', { className: `message ${kind}` }, text);
  if (list.length) message.append(el('ul', {}, ...list.map((item) => el('li', {}, item))));
  $('messages').append(message);
  return message;
}

/** 1 скважина, 2 скважины, 5 скважин */
function count(n, one, few, many) {
  const tens = n % 100;
  const units = n % 10;
  if (tens > 10 && tens < 20) return `${n} ${many}`;
  return `${n} ${units === 1 ? one : units > 1 && units < 5 ? few : many}`;
}
const wellsCount = (n) => count(n, 'скважина', 'скважины', 'скважин');

async function copy(text, done, html) {
  try {
    if (html && window.ClipboardItem) {
      const part = (data, type) => new Blob([data], { type });
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': part(text, 'text/plain'), 'text/html': part(html, 'text/html') })]);
    } else await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea', { value: text, readOnly: true });
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) return toast('Не удалось скопировать. Выделите текст и скопируйте вручную.');
  }
  toast(done);
}

/** На телефоне открывает «Поделиться», на компьютере скачивает файл. */
async function saveFile(name, data, type) {
  const file = new File([data], name, { type });
  if (storage.phone && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const link = el('a', { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(`Файл сохранён: ${name}`);
}

/* ---------- Точки ---------- */

let selected = null;
let view = null; // вид схемы; null — показать все точки

function convertPoint(point) {
  try {
    return { ...point, ...convertLocal(point.x, point.y, base.offsets) };
  } catch (error) {
    return { ...point, problem: error.message };
  }
}

const goodPoints = () => points.map(convertPoint).filter((point) => !point.problem);

function addPoints(list) {
  const added = list.map((point) => ({ ...point, id: crypto.randomUUID() }));
  const same = (a, b) => a.number === b.number && a.x === b.x && a.y === b.y;
  const isNew = added.filter((point) => !points.some((old) => same(old, point)));
  points.push(...isNew);
  if (added.length) selected = points.find((point) => same(point, added.at(-1))).id;
  view = null;
  savePoints();
  render();
  return isNew.length;
}

function select(id, scroll = true) {
  selected = id;
  renderScheme();
  for (const item of $('points').children) item.classList.toggle('selected', item.dataset.id === id);
  if (scroll) $('points').querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

function pointItem(point) {
  const remove = el('button', { type: 'button', className: 'quiet', onclick: () => {
    points = points.filter((other) => other.id !== point.id);
    view = null;
    savePoints();
    render();
  } }, 'Убрать');
  remove.setAttribute('aria-label', `Убрать ${point.number} из списка`);

  const item = el('li', { className: point.id === selected ? 'point selected' : 'point' },
    el('div', { className: 'point-head' },
      el('h3', {}, point.number, el('small', {}, point.fromBase ? 'из базы' : 'введена вручную')),
      remove));
  item.dataset.id = point.id;
  if (point.problem) {
    item.append(el('p', { className: 'problem' }, point.problem));
    return item;
  }

  const value = (title, text, className = '') => el('div', { className }, el('dt', {}, title), el('dd', {}, text));
  const open = el('a', { className: 'button primary', href: googleLink(point), target: '_blank', rel: 'noopener noreferrer' }, 'Открыть в Google Картах');
  item.append(
    el('dl', { className: 'values' },
      value('Широта', formatDegrees(point.lat), 'wgs'),
      value('Долгота', formatDegrees(point.lon), 'wgs'),
      value('СК-42 X', formatMeters(point.ck42.x)),
      value('СК-42 Y', formatMeters(point.ck42.y))),
    el('div', { className: 'buttons' },
      open,
      el('button', { type: 'button', onclick: () => copy(coordinatesText(point), 'Координаты скопированы') }, 'Копировать координаты'),
      el('button', { type: 'button', onclick: () => copy(point.number, 'Номер скопирован') }, 'Копировать номер')));
  item.addEventListener('click', (event) => {
    if (!event.target.closest('button, a')) select(point.id, false);
  });
  return item;
}

/* ---------- Вывод на экран ---------- */

function renderScheme() {
  const svg = $('scheme');
  const shown = goodPoints();
  if ($('output').hidden || !shown.length) return svg.replaceChildren();
  const { width, height } = svg.getBoundingClientRect();
  const hiddenLabels = drawScheme(svg, shown, view ?? fitView(shown, width, height), { selected, onSelect: select });
  svg.classList.toggle('zoomed', view !== null);
  $('scheme-note').textContent = hiddenLabels
    ? `Не поместились подписи: ${hiddenLabels}. Приблизьте схему или нажмите на точку.`
    : 'Север вверху. Нажмите на точку, чтобы найти её в списке.';
}

const dateTime = (iso) => new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

function render() {
  const { wells, offsets, mapLink, updated } = base;
  const filled = wells.length > 0;
  $('base-status').textContent = filled
    ? `В базе ${wellsCount(wells.length)}${updated ? `, последнее изменение ${dateTime(updated)}` : ''}`
    : '';
  $('need-wells').hidden = filled;
  $('need-offsets').hidden = Boolean(offsets) || !filled;
  $('search').hidden = !filled || !offsets;
  $('manual').hidden = !offsets;
  $('fill').hidden = !filled;
  $('phone-base').hidden = !filled;
  $('base-export').hidden = !filled;

  $('output').hidden = !points.length;
  $('points').replaceChildren(...points.map((point) => pointItem(convertPoint(point))));

  $('common-map').hidden = storage.phone && !mapLink;
  $('map-open').hidden = !mapLink;
  if (mapLink) $('map-open').firstElementChild.href = mapLink;
  $('map-link').value = mapLink;
  $('offset-x').value = offsets?.dX ?? '';
  $('offset-y').value = offsets?.dY ?? '';
  renderScheme();
}

/* ---------- Поиск ---------- */

const fromBase = ({ number, x, y }) => ({ number, x, y, fromBase: true });

/** Номера, которых нет в базе, и кнопка, чтобы скопировать их для выяснения. Возвращает функцию «номер выяснен». */
function showMissing(numbers) {
  let left = numbers;
  const text = el('p', { className: 'missing' });
  const button = el('button', { type: 'button', id: 'copy-missing', onclick: () =>
    copy(left.join('\n'), `Скопировано для проверки: ${count(left.length, 'номер', 'номера', 'номеров')}`, tableHtml(left.map((number) => [number]))),
  });
  const message = showMessage('', 'error');
  message.append(text, el('div', { className: 'buttons' }, button));
  const update = () => {
    text.textContent = `Нет в базе: ${left.join(', ')}. Проверьте номера или ${storage.phone ? 'обновите базу из файла' : 'пополните базу из Excel'}.`;
    button.textContent = `Копировать номера, которых нет в базе: ${left.length}`;
  };
  update();
  return (number) => {
    left = left.filter((other) => other !== number);
    if (left.length) update();
    else message.remove();
  };
}

/** Номер не совпал с базой: объясняет почему и предлагает похожие, но сам их не подставляет. */
function offerSimilar({ query, spaces, similar }, resolve) {
  const reason = spaces ? `«${query}»: в номере не должно быть пробелов.` : `Номера «${query}» в базе нет.`;
  const message = showMessage(similar.length ? `${reason} В базе есть похожий:` : `${reason} Без пробелов такого номера в базе тоже нет.`, 'error');
  if (!similar.length) return;
  message.append(el('div', { className: 'buttons' }, ...similar.map((well) =>
    el('button', { type: 'button', onclick: () => {
      message.remove();
      resolve(query);
      addPoints([fromBase(well)]);
      $('query').value = splitQuery($('query').value).filter((part) => part !== query).join(', ');
      updateQuery();
    } }, well.number))));
}

function search(text) {
  clearMessages();
  const numbers = splitQuery(text);
  if (!numbers.length) return showMessage('Введите номер скважины.');

  const found = [];
  const missing = [];
  for (const query of numbers) {
    const { well, spaces, similar } = findWell(base.wells, query);
    if (well) found.push(well);
    else missing.push({ query, spaces, similar });
  }
  if (missing.length) {
    const resolve = showMissing(missing.map(({ query }) => query));
    for (const item of missing) if (item.spaces || item.similar.length) offerSimilar(item, resolve);
  }
  if (found.length) {
    addPoints(found.map(fromBase));
    // Ненайденные номера остаются в поле, чтобы их можно было исправить.
    $('query').value = missing.map(({ query }) => query).join(', ');
    updateQuery();
  }
  const target = missing.length ? $('messages').firstElementChild : $('points').querySelector('.selected');
  target?.scrollIntoView({ block: 'nearest' });
}

const SEPARATOR = /[,;\n]/;
const SUGGESTIONS = 8;

function updateQuery() {
  const field = $('query');
  field.style.height = 'auto';
  field.style.height = `${field.scrollHeight + 3}px`;
  const last = withoutSpaces(field.value.split(SEPARATOR).at(-1));
  const matches = matchingWells(base.wells, last);
  const before = () => field.value.split(SEPARATOR).slice(0, -1);
  const buttons = matches.slice(0, SUGGESTIONS).map(({ number }) =>
    el('button', { type: 'button', onclick: () => search([...before(), number].join(',')) }, number));
  if (matches.length > 1) {
    buttons.push(el('button', { type: 'button', className: 'quiet', onclick: () => {
      clearMessages();
      addPoints(matches.map(fromBase));
      field.value = before().join(',');
      updateQuery();
    } }, `Показать все, где есть «${last}»: ${matches.length}`));
  }
  $('suggestions').replaceChildren(...buttons);
}

$('query').addEventListener('input', updateQuery);
$('query').addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  search($('query').value);
});
$('search').addEventListener('submit', (event) => {
  event.preventDefault();
  search($('query').value);
});

$('manual-form').addEventListener('submit', (event) => {
  event.preventDefault();
  clearMessages();
  const number = $('manual-number').value.trim();
  const x = parseNumber($('manual-x').value);
  const y = parseNumber($('manual-y').value);
  if (!number) return showMessage('Введите номер скважины.', 'error');
  if (/\s/.test(number)) return showMessage('В номере скважины не должно быть пробелов.', 'error');
  if (x === null || y === null) return showMessage(`${x === null ? 'X' : 'Y'} должен быть числом, например 123456,789.`, 'error');
  const { problem } = convertPoint({ x, y });
  if (problem) return showMessage(problem, 'error');
  if (!addPoints([{ number, x, y, fromBase: false }])) toast('Эта точка уже есть в списке');
  event.target.reset();
});

/* ---------- Доступ по паролю (только компьютер) ---------- */

let afterAccess = null;

/** Выполняет действие сразу, если доступ открыт, или после верного пароля. */
function withAccess(action) {
  if (storage.unlocked()) return action();
  afterAccess = action;
  $('access').showModal();
  $('password').focus();
}

$('access-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.target.querySelector('[type=submit]');
  if (button.disabled) return;
  button.disabled = true;
  $('access-error').textContent = '';
  try {
    await storage.unlock($('password').value);
    const action = afterAccess;
    $('access').close();
    action?.();
  } catch (error) {
    $('access-error').textContent = error.message;
    $('password').select();
  } finally {
    button.disabled = false;
  }
});
$('access-cancel').addEventListener('click', () => $('access').close());
$('access').addEventListener('close', () => {
  afterAccess = null;
  $('password').value = '';
  $('access-error').textContent = '';
});

$('settings').querySelector('summary').addEventListener('click', (event) => {
  if (storage.unlocked()) return;
  event.preventDefault();
  if ($('settings').open) $('settings').open = false;
  else withAccess(() => { $('settings').open = true; });
});
$('lock').addEventListener('click', async () => {
  await storage.lock();
  $('settings').open = false;
  toast('Доступ закрыт');
});

/* ---------- Пополнение базы ---------- */

/** Выполняет действие с базой; ошибку показывает на экране. Возвращает отчёт или null. */
async function withBase(action, failure) {
  clearMessages();
  document.body.classList.add('busy');
  try {
    const { base: next, report } = await action();
    useBase(next);
    return report ?? {};
  } catch (error) {
    showMessage(`${failure} ${error.message}`, 'error');
    $('messages').scrollIntoView({ block: 'nearest' });
    return null;
  } finally {
    document.body.classList.remove('busy');
  }
}

const closeReport = () => {
  $('report').hidden = true;
  $('report-body').replaceChildren();
};
$('report-close').addEventListener('click', closeReport);

/** Раскрывающийся список; длинные списки показывает целиком, но с прокруткой. */
const foldedList = (title, items, open = false) =>
  el('details', { open }, el('summary', {}, title), el('ul', { className: 'long-list' }, ...items.map((item) => el('li', {}, item))));

function conflictsForm(conflicts) {
  const form = el('form', {});
  const boxes = conflicts.map((conflict) => {
    const box = el('input', { type: 'checkbox' });
    box.addEventListener('change', () => {
      // Один номер мог встретиться в файле дважды: выбрать можно только один вариант.
      boxes.forEach((other, i) => {
        if (box.checked && other !== box && conflicts[i].number === conflict.number) other.checked = false;
      });
    });
    return box;
  });
  const place = (x, y) => `X ${formatMeters(x)}, Y ${formatMeters(y)}`;
  const rows = conflicts.map((c, i) =>
    el('li', {}, el('label', { className: 'conflict' }, boxes[i],
      el('span', {},
        el('strong', {}, c.number), `, разница ${c.distance.toFixed(3)} м`,
        el('span', { className: 'old' }, `в базе: ${place(c.oldX, c.oldY)}`),
        el('span', {}, `в файле: ${place(c.x, c.y)}`)))));
  const all = el('button', { type: 'button', className: 'quiet', onclick: () => {
    const taken = new Set();
    boxes.forEach((box, i) => {
      box.checked = !taken.has(conflicts[i].number);
      taken.add(conflicts[i].number);
    });
  } }, 'Отметить все');
  form.append(
    el('h3', {}, `Другие координаты: ${conflicts.length}`),
    el('p', {}, 'В базе остались прежние X и Y. Отметьте скважины, для которых нужно взять значения из файла.'),
    el('ul', { className: 'long-list conflicts' }, ...rows),
    el('div', { className: 'buttons' }, el('button', { type: 'submit', className: 'primary' }, 'Обновить отмеченные'), all));
  const update = async (chosen) => {
    const report = await withBase(() => storage.update(chosen), 'Координаты не обновлены.');
    if (!report) return;
    const done = new Set(chosen);
    const rest = conflicts.filter((conflict) => !done.has(conflict) && !report.updated.includes(conflict.number));
    if (rest.length) form.replaceWith(conflictsForm(rest));
    else form.remove();
    if (report.stale.length) showMessage(`Не обновлены, их уже изменил кто-то другой: ${report.stale.join(', ')}. Загрузите файл ещё раз.`, 'error');
    toast(`Обновлено: ${wellsCount(report.updated.length)}`);
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const chosen = conflicts.filter((_, i) => boxes[i].checked);
    if (!chosen.length) return toast('Отметьте хотя бы одну скважину');
    withAccess(() => update(chosen));
  });
  return form;
}

const SHORT_LIST = 10; // длинные списки сначала свёрнуты

function showReport(fileName, { added, same, conflicts, twins }, errors, cleaned) {
  const line = (name, value) => el('div', {}, el('dt', {}, name), el('dd', {}, String(value)));
  const body = [
    el('p', {}, fileName),
    el('dl', { className: 'totals' },
      line('Добавлено', added.length), line('Уже были', same),
      line('Другие координаты', conflicts.length), line('Не вошли в базу', errors.length)),
  ];
  if (conflicts.length) body.push(conflictsForm(conflicts));
  if (errors.length) {
    body.push(foldedList(`Не вошли в базу, нет координат или номера: ${errors.length}`,
      errors.map(({ row, number, message }) => `строка ${row}${number ? `, «${number}»` : ''}: ${message}`), errors.length <= SHORT_LIST));
  }
  if (cleaned.length) {
    body.push(foldedList(`Исправлены номера, которые испортил Excel: ${cleaned.length}`,
      cleaned.map(({ row, written, number }) => `строка ${row}: «${written}» записан как ${number}`), cleaned.length <= SHORT_LIST));
  }
  if (twins.length) {
    body.push(foldedList(`Новый номер, но место как у другой скважины: ${twins.length}`,
      twins.map(({ number, twin }) => `${number} и ${twin}`), twins.length <= SHORT_LIST));
  }
  if (added.length) body.push(foldedList(`Добавленные скважины: ${added.length}`, added));
  $('report-body').replaceChildren(...body);
  $('report').hidden = false;
  $('report').scrollIntoView({ block: 'nearest' });
}

/** Подключает все поля выбора файла данного вида. */
function onFile(className, handle) {
  for (const input of document.getElementsByClassName(className)) {
    input.addEventListener('click', (event) => {
      if (storage.unlocked()) return;
      event.preventDefault();
      withAccess(() => input.click());
    });
    input.addEventListener('change', async () => {
      const [file] = input.files;
      if (file) {
        closeReport();
        let errors = [];
        let cleaned = [];
        const report = await withBase(async () => {
          const { errors: bad = [], cleaned: fixed = [], ...data } = await handle(file);
          errors = bad;
          cleaned = fixed;
          return storage.merge(data);
        }, `Файл «${file.name}» не загружен.`);
        if (report) showReport(file.name, report, errors, cleaned);
      }
      input.value = '';
    });
  }
}

onFile('excel-input', async (file) => {
  const { wells, errors, cleaned } = await readWells(await file.arrayBuffer());
  if (!wells.length && !errors.length) throw new Error('В нём нет ни одной скважины.');
  return { wells: wells.map(({ number, x, y }) => ({ number, x, y })), errors, cleaned };
});

async function readBaseFile(file) {
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw new Error('Это не файл базы скважин.');
  }
  return checkBase(raw);
}

onFile('base-input', async (file) => {
  const { wells, offsets, mapLink } = await readBaseFile(file);
  return { wells, offsets, mapLink };
});

// Телефон — справочник: база целиком заменяется файлом с компьютера.
for (const input of document.getElementsByClassName('phone-input')) {
  input.addEventListener('change', async () => {
    const [file] = input.files;
    if (!file) return;
    const report = await withBase(async () => {
      const next = await readBaseFile(file);
      if (!next.wells.length || !next.offsets) throw new Error('В нём нет скважин или смещений. Сохраните базу на компьютере ещё раз.');
      const fewer = next.wells.length < base.wells.length;
      if (fewer && !confirm(`В файле ${wellsCount(next.wells.length)}, а сейчас в телефоне ${wellsCount(base.wells.length)}. Заменить?`)) return { base, report: { kept: true } };
      return storage.replace(next);
    }, `Файл «${file.name}» не загружен.`);
    if (report && !report.kept) toast(`База обновлена: ${wellsCount(base.wells.length)}`);
    input.value = '';
  });
}

$('base-export').addEventListener('click', () =>
  saveFile(`база скважин ${new Date().toLocaleDateString('ru-RU')}.json`, baseToText(base), 'application/json'));

$('offsets-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const offsets = { dX: parseNumber($('offset-x').value), dY: parseNumber($('offset-y').value) };
  if (offsets.dX === null || offsets.dY === null) {
    clearMessages();
    return showMessage('Смещения не сохранены: оба значения должны быть числами.', 'error');
  }
  const changed = base.offsets && (offsets.dX !== base.offsets.dX || offsets.dY !== base.offsets.dY);
  if (changed && !confirm('Изменить смещения? Широта и долгота всех скважин станут другими у всех, кто пользуется этой базой.')) return;
  if (await withBase(() => storage.settings({ offsets }), 'Смещения не сохранены.')) toast('Смещения сохранены');
});

const EXPORTS = {
  xlsx: [toXlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  kml: [toKml, 'application/vnd.google-earth.kml+xml'],
  gpx: [toGpx, 'application/gpx+xml'],
};
/** Точки без ошибок; о пропущенных сообщает. Сообщение о ненайденных номерах остаётся на экране. */
let skippedNote;
function pointsToShare() {
  skippedNote?.remove();
  const good = goodPoints();
  const skipped = points.length - good.length;
  if (skipped) skippedNote = showMessage(`Точек с ошибками: ${skipped}. В список они не попадут.`, 'error');
  return good;
}

$('copy-list').addEventListener('click', () => {
  const good = pointsToShare();
  if (good.length) copy(listText(good), `Список скопирован: ${count(good.length, 'точка', 'точки', 'точек')}`, listHtml(good));
});

for (const button of document.querySelectorAll('[data-export]')) {
  button.addEventListener('click', () => {
    const good = pointsToShare();
    if (!good.length) return;
    const format = button.dataset.export;
    const [make, type] = EXPORTS[format];
    saveFile(`точки_скважин.${format}`, make(good), type);
  });
}

$('clear').addEventListener('click', () => {
  points = [];
  view = null;
  clearMessages();
  savePoints();
  render();
});

$('wipe').addEventListener('click', async () => {
  if (!confirm('Удалить с этого телефона базу скважин, список точек, смещения и ссылку на карту?')) return;
  points = [];
  savePoints();
  closeReport();
  if (await withBase(() => storage.wipe(), 'База не удалена.')) toast('Данные удалены');
});

$('map-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const mapLink = $('map-link').value;
  withAccess(async () => {
    if (await withBase(() => storage.settings({ mapLink }), 'Ссылка не сохранена.')) toast(mapLink.trim() ? 'Ссылка сохранена' : 'Ссылка удалена');
  });
});

/* ---------- Масштаб и перемещение схемы ---------- */

const scheme = $('scheme');
function currentView() {
  const { width, height } = scheme.getBoundingClientRect();
  return view ?? fitView(goodPoints(), width, height);
}
function zoom(factor) {
  if (!goodPoints().length) return;
  const now = currentView();
  view = { ...now, scale: Math.min(Math.max(now.scale * factor, 1e-4), 1e3) };
  renderScheme();
}
$('zoom-in').addEventListener('click', () => zoom(1.6));
$('zoom-out').addEventListener('click', () => zoom(1 / 1.6));
$('zoom-fit').addEventListener('click', () => {
  view = null;
  renderScheme();
});

let drag = null;
scheme.addEventListener('pointerdown', (event) => {
  if (view && event.isPrimary) drag = { x: event.clientX, y: event.clientY, view };
});
addEventListener('pointermove', (event) => {
  if (!drag || !event.isPrimary) return;
  const right = event.clientX - drag.x;
  const down = event.clientY - drag.y;
  if (Math.hypot(right, down) < 4) return;
  view = { ...drag.view, cy: drag.view.cy - right / drag.view.scale, cx: drag.view.cx + down / drag.view.scale };
  renderScheme();
});
for (const name of ['pointerup', 'pointercancel']) addEventListener(name, () => { drag = null; });
new ResizeObserver(renderScheme).observe(scheme);

/* ---------- Запуск ---------- */

await withBase(() => storage.read(), 'База не открыта.');
render();
updateQuery();
document.body.classList.remove('loading');

// Общую базу мог пополнить другой человек: проверяем при возврате в окно.
addEventListener('focus', () => {
  storage.read().then(({ base: next }) => useBase(next)).catch(() => {});
});

if (storage.phone) {
  navigator.serviceWorker?.register('sw.js').catch(() => {
    showMessage('Не удалось подготовить работу без интернета. Обновите страницу, пока есть сеть.', 'error');
  });
}

let installPrompt;
addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installPrompt = event;
  $('install').hidden = false;
});
$('install').addEventListener('click', () => {
  installPrompt?.prompt();
  $('install').hidden = true;
});
