import { baseFileName, baseRemarks, baseToText, checkBase, emptyBase } from './base.js';
import { convertLocal, formatDegrees, formatMeters, parseNumber, wayTo, wgs84ToCk42 } from './calc.js';
import {
  androidPointLink, coordinatesText, googleLink, listHtml, listText, tableHtml, toGpx, toKml, toXlsx,
} from './export.js';
import { compassNote, distanceText, facing, gpsNote, isStale, setupCompass, setupGps, trackDevice, turnLetters } from './gps.js';
import { drawMe, drawScheme, fitView, followView, pinchView } from './scheme.js';
import { openStorage } from './storage.js';
import {
  directionName, filterText, findWell, identityKey, matchingWells, nearbyWells, readWells, splitQuery, wellFilter, withoutSpaces,
} from './wells.js';

const $ = (id) => document.getElementById(id);

/* ---------- Данные ---------- */

const storage = openStorage();
document.documentElement.dataset.device = storage.phone ? 'phone' : 'computer';
const android = storage.phone && /Android/.test(navigator.userAgent);
let base = emptyBase();

// Личный список «Результат» хранится в браузере и в общую базу не попадает.
// Точка: { id, number, x, y, fromBase } — местные X/Y; у точек из базы ещё filterFrom, filterTo.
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

/** Принимает новое состояние базы; у точек из базы обновляет координаты и фильтр. */
function useBase(next) {
  if (next === base) return;
  base = next;
  const wells = new Map(base.wells.map((well) => [identityKey(well.number), well]));
  points = points.map((point) => {
    const well = point.fromBase && wells.get(identityKey(point.number));
    return well ? { ...fromBase(well), id: point.id } : point;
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

const scheme = $('scheme');
let selected = null;
let view = null; // вид схемы; null — показать все точки

function convertPoint(point) {
  try {
    return { ...point, ...convertLocal(point.x, point.y, base.offsets) };
  } catch (error) {
    return { ...point, problem: error.message };
  }
}

/** Ссылка-кнопка в Google Карты: на Android открывает приложение, иначе — новую страницу. */
const mapsButton = (point) =>
  el('a', { className: 'button primary', href: (android ? androidPointLink : googleLink)(point), target: android ? '' : '_blank', rel: 'noopener noreferrer' }, 'Открыть в Google Картах');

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

const NO_DATA = 'нет данных';
// Вкладки карточки. text — что копируется; unit — подпись к значению; у координат свой вид.
const TABS = [
  { id: 'place', title: 'Координаты', copyTitle: 'Копировать координаты', done: 'Координаты скопированы', list: 'координаты', text: coordinatesText },
  { id: 'filter', title: 'Фильтр', copyTitle: 'Копировать фильтр', done: 'Фильтр скопирован', list: 'фильтр', unit: 'От и до, м', text: filterText },
];
let tab = TABS[0]; // одна на все карточки: её же копирует «Копировать список»

/** Выполняет действие, которое заново рисует карточки: карточка id и список в ней остаются на своём месте экрана. */
function keepPlace(id, action) {
  const card = () => [...$('points').children].find((item) => item.dataset.id === id);
  const top = card().getBoundingClientRect().top;
  const scrolled = card().querySelector('.near-list')?.scrollTop;
  action();
  if (scrolled && card().querySelector('.near-list')) card().querySelector('.near-list').scrollTop = scrolled;
  scrollBy(0, card().getBoundingClientRect().top - top);
  return card();
}

/** Переключает вкладку у всех карточек. */
function openTab(next, id) {
  const card = keepPlace(id, () => {
    tab = next;
    renderPoints();
  });
  card.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
}

function pointTabs(point) {
  const buttons = TABS.map((item) => {
    const button = el('button', { type: 'button', id: `tab-${item.id}-${point.id}`, tabIndex: item === tab ? 0 : -1, onclick: () => openTab(item, point.id) }, item.title);
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', item === tab);
    button.setAttribute('aria-controls', `panel-${point.id}`);
    return button;
  });
  const list = el('div', { className: 'tabs', onkeydown: (event) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    openTab(TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length], point.id);
  } }, ...buttons);
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', `Скважина ${point.number}`);
  return list;
}

const RADII = [25, 50, 100]; // метры, выбор пользователя
let near = { id: null, radius: 50 }; // у какой карточки открыты «Скважины рядом»

function showNear(change, id, focus) {
  const card = keepPlace(id, () => {
    near = { ...near, ...change };
    renderPoints();
  });
  if (change.radius && card.querySelector('.near-list')) card.querySelector('.near-list').scrollTop = 0;
  card.querySelector(focus).focus({ preventScroll: true });
}

function nearPanel(point) {
  const found = nearbyWells(base.wells, point, near.radius);
  const listed = new Set(points.filter((other) => other.fromBase).map((other) => identityKey(other.number)));
  const fresh = found.filter(({ well }) => !listed.has(identityKey(well.number)));
  const add = (items) => {
    const card = keepPlace(point.id, () => {
      addPoints(items.map(({ well }) => fromBase(well)));
      select(point.id, false);
    });
    card.querySelector('.near-toggle').focus({ preventScroll: true });
    toast(items.length === 1 ? `${items[0].well.number} добавлена в список` : `Добавлено в список: ${wellsCount(items.length)}`);
  };

  const radii = RADII.map((radius) => {
    const button = el('button', { type: 'button', onclick: () => showNear({ radius }, point.id, '[aria-pressed="true"]') }, `${radius} м`);
    button.setAttribute('aria-pressed', radius === near.radius);
    return button;
  });
  const rows = found.map((item) => {
    const { well, distance, direction } = item;
    const place = direction ? `${distance.toFixed(1)} м, ${direction}` : 'на том же месте';
    const filter = filterText(well);
    const button = el('button', { type: 'button', className: 'quiet', onclick: () => add([item]) }, 'Добавить');
    button.setAttribute('aria-label', `Добавить ${well.number} в список`);
    return el('li', {},
      el('div', {}, el('strong', {}, well.number), el('span', {}, place), el('span', {}, filter ? `фильтр ${filter}` : 'фильтр: нет данных')),
      listed.has(identityKey(well.number)) ? el('span', { className: 'hint' }, 'уже в списке') : button);
  });

  const panel = el('div', { className: 'near' },
    el('div', { className: 'near-head' }, el('span', {}, 'В радиусе'), ...radii),
    el('p', {}, found.length ? `Рядом ${wellsCount(found.length)}, сначала ближние.` : `В радиусе ${near.radius} м других скважин в базе нет.`));
  if (found.length) panel.append(el('ul', { className: 'near-list', tabIndex: 0 }, ...rows));
  if (fresh.length > 1) panel.append(el('button', { type: 'button', onclick: () => add(fresh) }, `Добавить все в список: ${fresh.length}`));
  return panel;
}

const openCompass = setupCompass($);
const openGps = setupGps($, openCompass);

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
  const panel = el('div', { id: `panel-${point.id}` });
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', `tab-${tab.id}-${point.id}`);
  item.append(pointTabs(point), panel);

  const value = (title, text, className = '') => el('div', { className }, el('dt', {}, title), el('dd', {}, text));
  const copyValue = () => el('button', { type: 'button', onclick: () => copy(tab.text(point), tab.done) }, tab.copyTitle);
  const copyNumber = el('button', { type: 'button', onclick: () => copy(point.number, 'Номер скопирован') }, 'Копировать номер');
  if (tab !== TABS[0]) {
    const text = tab.text(point);
    panel.append(
      el('dl', { className: 'values single' }, value(tab.unit, text || (point.fromBase ? NO_DATA : `${NO_DATA}, точка введена вручную`), text ? 'wgs' : '')),
      el('div', { className: 'buttons' }, ...(text ? [copyValue()] : []), copyNumber));
  } else if (point.problem) panel.append(el('p', { className: 'problem' }, point.problem));
  else {
    panel.append(
      el('dl', { className: 'values' },
        value('Широта', formatDegrees(point.lat), 'wgs'),
        value('Долгота', formatDegrees(point.lon), 'wgs'),
        value('СК-42 X', formatMeters(point.ck42.x)),
        value('СК-42 Y', formatMeters(point.ck42.y))),
      el('div', { className: 'buttons' }, mapsButton(point), copyValue(), copyNumber));
  }
  if (storage.phone && !point.problem) {
    panel.querySelector('.buttons').append(el('button', { type: 'button', onclick: () => openGps(point) }, 'Навигация по GPS'));
  }
  if (base.wells.length) {
    const opened = near.id === point.id;
    const toggle = el('button', { type: 'button', className: 'near-toggle', onclick: () => showNear({ id: opened ? null : point.id }, point.id, '.near-toggle') }, 'Скважины рядом');
    toggle.setAttribute('aria-expanded', opened);
    (panel.querySelector('.buttons') ?? panel).append(toggle);
    if (opened) item.append(nearPanel(point));
  }
  item.addEventListener('click', (event) => {
    if (!event.target.closest('button, a')) select(point.id, false);
  });
  return item;
}

/* ---------- Вывод на экран ---------- */

function renderScheme() {
  const svg = scheme;
  const shown = goodPoints();
  if ($('output').hidden || !shown.length) {
    stopLocate();
    showFull(false);
    return svg.replaceChildren();
  }
  drawnView = currentView(shown);
  drawnMe = me;
  // Пока человек идёт по схеме, страница к карточке не перескакивает.
  const hiddenLabels = drawScheme(svg, shown, drawnView, { selected, onSelect: (id) => select(id, !tracker && !full()) });
  drawMe(svg, drawnView, me, targetPoint(shown).ck42);
  svg.classList.toggle('zoomed', view !== null || following());
  if (tracker) showWay(shown);
  const { turn = 0 } = drawnView;
  const side = !turn ? 'Север вверху.' : following() ? 'Вверху то, куда вы смотрите или идёте.' : 'Стрелка с буквой С показывает на север.';
  svg.setAttribute('aria-label', `Схема расположения скважин. ${side}`);
  $('north').hidden = !tracker;
  turnLetters($('north-needle'), turn);
  $('north').setAttribute('aria-label', !turn && following() ? 'Повернуть схему туда, куда вы смотрите' : 'Повернуть схему севером вверх');
  $('scheme-note').textContent = hiddenLabels
    ? `${side} Не поместились подписи: ${hiddenLabels}. Приблизьте схему или нажмите на точку.`
    : `${side} Нажмите на точку, ${tracker ? 'чтобы идти к ней' : full() ? 'чтобы выбрать её' : 'чтобы найти её в списке'}.`;
}

/* ---------- «Где я»: место телефона на схеме ---------- */

let tracker = null; // слежение за GPS и компасом; null — выключено
let me = null; // человек, как он сейчас нарисован: { x, y, accuracy, heading, stale }, X и Y в СК-42
let follow = false; // схема движется вместе с человеком
let headUp = true; // вверху схемы то, куда человек смотрит; false — север
let followScale = null; // масштаб, выбранный кнопками; null — подбирается по расстоянию до скважины
let moving = false;
let drawnView = null;
let drawnMe = null; // где был человек, когда рисовали всю схему
let pressing = false; // палец на схеме: перерисовка сорвала бы нажатие на точку
let frame = 0;
let frameTime = 0;

const following = () => follow && me !== null;

/** Последнее место GPS в СК-42; null — места ещё нет или оно вне зоны схемы. */
function gpsSpot() {
  const place = tracker?.state.place;
  if (!place) return null;
  if (place.ck42 === undefined) place.ck42 = wgs84ToCk42(place);
  return place.ck42;
}

/** Куда идёт человек: выбранная скважина, а если не выбрана — ближайшая. */
function targetPoint(shown) {
  const spot = gpsSpot();
  const away = ({ ck42 }) => (spot ? Math.hypot(ck42.x - spot.x, ck42.y - spot.y) : 0);
  return shown.find(({ id }) => id === selected) ?? shown.reduce((best, point) => (away(point) < away(best) ? point : best));
}

function currentView(shown = goodPoints()) {
  const { width, height } = scheme.getBoundingClientRect();
  return following() ? followView(me, targetPoint(shown).ck42, width, height, followScale, headUp ? me.heading ?? 0 : 0) : view ?? fitView(shown, width, height);
}

function showLocate() {
  $('locate').setAttribute('aria-pressed', Boolean(tracker) && follow);
  $('locate').textContent = tracker && !follow ? 'Ко мне' : 'Где я';
  $('scheme-me').hidden = !tracker;
  scheme.classList.toggle('locating', Boolean(tracker));
}

function stopLocate() {
  if (!tracker) return;
  tracker.stop();
  cancelAnimationFrame(frame);
  tracker = me = drawnMe = view = null;
  frame = 0;
  follow = false;
  $('scheme-compass').hidden = $('north').hidden = true;
  showLocate();
}

/** Пояснение под схемой: до какой скважины идём, сколько осталось, точность. */
function showWay(shown) {
  const { place } = tracker.state;
  const target = targetPoint(shown);
  const way = place && wayTo(place, target);
  const parts = [];
  if (way) parts.push(`До ${target.number}: ${distanceText(way.distance)}, ${directionName(way.bearing)}. Точность GPS ±${Math.ceil(place.accuracy)} м.`);
  if (place && !gpsSpot()) parts.push('Вы слишком далеко, на схеме вас не видно.');
  parts.push(gpsNote(tracker.state, way));
  const text = parts.filter(Boolean).join(' ');
  if ($('scheme-me').textContent !== text) $('scheme-me').textContent = text;
  const note = compassNote(tracker.state, facing(tracker.state, moving));
  $('scheme-compass').hidden = !place || !note.broken;
  if (note.broken) $('scheme-compass').firstElementChild.textContent = note.text;
}
$('scheme-compass').lastElementChild.addEventListener('click', () => openCompass(tracker));

$('north').addEventListener('click', () => {
  if (following()) headUp = !headUp;
  else view = { ...currentView(), turn: 0 };
  renderScheme();
});

/** Разница направлений, от −180 до 180 градусов. */
const between = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;

const SMOOTH = 120; // мс: за треть секунды стрелка плавно доходит до нового места
const MANY_POINTS = 100; // длинный список перерисовывать на каждый кадр тяжело: схема сдвигается сразу

/** Один кадр: придвигает стрелку к последнему месту GPS. Повторяется, пока она не дошла. */
function moveMe(time) {
  frame = 0;
  const { place } = tracker.state;
  const spot = gpsSpot();
  const shown = goodPoints();
  let settled = true;
  if (!spot) {
    const lost = me !== null;
    me = null;
    if (lost) renderScheme(); // дальше показываем все скважины, а не место, где человек был
  } else {
    const face = facing(tracker.state, moving);
    moving = face.moving;
    const first = !me;
    const jump = first || shown.length > MANY_POINTS || Math.hypot(spot.x - me.x, spot.y - me.y) > 200;
    const passed = time - frameTime < 100 ? time - frameTime : 16; // после паузы начинаем плавно, а не рывком
    const part = 1 - Math.exp(-passed / SMOOTH);
    const near = (from, to, limit) => (Math.abs(to - from) < limit ? to : from + (to - from) * part);
    const turn = face.heading === null || first || me.heading === null ? null : between(me.heading, face.heading);
    me = {
      x: jump ? spot.x : near(me.x, spot.x, 0.01),
      y: jump ? spot.y : near(me.y, spot.y, 0.01),
      heading: turn === null ? face.heading : near(me.heading, me.heading + turn, 0.5),
      accuracy: place.accuracy,
      stale: isStale(place),
    };
    settled = me.x === spot.x && me.y === spot.y && (turn === null || Math.abs(turn) < 0.5);
  }
  frameTime = time;

  const shift = me && drawnMe ? Math.hypot(me.x - drawnMe.x, me.y - drawnMe.y) * drawnView.scale : Infinity;
  const turned = follow && me && drawnView ? Math.abs(between(drawnView.turn ?? 0, headUp ? me.heading ?? 0 : 0)) : 0;
  if (pressing) settled = settled && !follow;
  else if (follow && me && (shift > 0.3 || turned >= (settled ? 0.5 : shown.length > MANY_POINTS ? 4 : 1))) renderScheme();
  else drawMe(scheme, drawnView, me, targetPoint(shown).ck42);
  if (!settled) nextFrame();
}
function nextFrame() {
  if (!tracker || frame) return;
  frame = requestAnimationFrame(moveMe);
}

$('locate').addEventListener('click', () => {
  if (tracker && follow) {
    stopLocate();
    return renderScheme();
  }
  follow = headUp = true;
  followScale = null;
  if (!tracker) {
    tracker = trackDevice(() => {
      showWay(goodPoints());
      nextFrame();
    });
  }
  showLocate();
  renderScheme();
  if (!full()) $('scheme-box').scrollIntoView({ block: 'start' });
});

$('to-scheme').addEventListener('click', () => $('scheme-box').scrollIntoView({ block: 'start' }));

function renderPoints() {
  $('points').replaceChildren(...points.map((point) => pointItem(convertPoint(point))));
  $('copy-list').textContent = `Копировать список: ${tab.list}`;
}

const dateTime = (iso) => new Date(iso).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });

function render() {
  const { wells, offsets, mapLink, updated } = base;
  const filled = wells.length > 0;
  const filters = wells.filter(filterText).length;
  const filterNote = filters ? `с фильтром ${filters}` : 'фильтра нет';
  $('base-status').textContent = filled
    ? `В базе ${wellsCount(wells.length)}, ${filterNote}${updated ? `, последнее изменение ${dateTime(updated)}` : ''}`
    : '';
  $('about-base').textContent = filled ? `${wellsCount(wells.length)}, ${filterNote}${updated ? `, изменена ${dateTime(updated)}` : ''}` : 'пока пустая';
  $('need-wells').hidden = filled;
  $('need-offsets').hidden = Boolean(offsets) || !filled;
  $('search').hidden = !filled || !offsets;
  $('manual').hidden = !offsets;
  $('fill').hidden = !filled;
  $('phone-base').hidden = !filled;
  $('base-export').hidden = !filled;

  $('output').hidden = !points.length;
  $('to-scheme').hidden = points.length < 2 || !goodPoints().length;
  renderPoints();

  $('common-map').hidden = storage.phone && !mapLink;
  $('map-open').hidden = !mapLink;
  if (mapLink) $('map-open').firstElementChild.href = mapLink;
  $('map-link').value = mapLink;
  $('offset-x').value = offsets?.dX ?? '';
  $('offset-y').value = offsets?.dY ?? '';
  renderScheme();
}

/* ---------- Поиск ---------- */

const fromBase = ({ number, x, y, ...rest }) => ({ number, x, y, ...wellFilter(rest), fromBase: true });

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

// «В начало» видна, только когда поле поиска ушло за верх экрана.
new IntersectionObserver((entries) => {
  const entry = entries.at(-1); // событий может прийти сразу несколько, верно последнее
  $('to-search').hidden = entry.isIntersecting || entry.boundingClientRect.bottom >= 0;
}).observe($('search'));
$('to-search').addEventListener('click', () => {
  scrollTo(0, 0);
  if (!storage.phone) $('query').focus(); // на телефоне сразу выскочила бы клавиатура
});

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

$('about-open').addEventListener('click', () => $('about').showModal());
$('about-close').addEventListener('click', () => $('about').close());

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

const placeText = ({ x, y }) => `X ${formatMeters(x)}, Y ${formatMeters(y)}`;

// Два вида расхождений с базой: координаты и фильтр.
const PLACE_CONFLICTS = {
  title: 'Другие координаты',
  hint: 'В базе остались прежние X и Y. Отметьте скважины, для которых нужно взять значения из файла.',
  failure: 'Координаты не обновлены.',
  text: placeText,
};
const FILTER_CONFLICTS = {
  title: 'Другой фильтр',
  hint: 'В базе остались прежние значения. Отметьте скважины, для которых нужно взять значения из файла.',
  failure: 'Фильтр не обновлён.',
  text: filterText,
};

function conflictsForm(conflicts, kind) {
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
  const rows = conflicts.map((c, i) =>
    el('li', {}, el('label', { className: 'conflict' }, boxes[i],
      el('span', {},
        el('strong', {}, c.number), c.distance === undefined ? '' : `, разница ${c.distance.toFixed(3)} м`,
        el('span', { className: 'old' }, `в базе: ${kind.text(c.old)}`),
        el('span', {}, `в файле: ${kind.text(c.next)}`)))));
  const all = el('button', { type: 'button', className: 'quiet', onclick: () => {
    const taken = new Set();
    boxes.forEach((box, i) => {
      box.checked = !taken.has(conflicts[i].number);
      taken.add(conflicts[i].number);
    });
  } }, 'Отметить все');
  form.append(
    el('h3', {}, `${kind.title}: ${conflicts.length}`),
    el('p', {}, kind.hint),
    el('ul', { className: 'long-list conflicts' }, ...rows),
    el('div', { className: 'buttons' }, el('button', { type: 'submit', className: 'primary' }, 'Обновить отмеченные'), all));
  const update = async (chosen) => {
    const report = await withBase(() => storage.update(chosen), kind.failure);
    if (!report) return;
    const done = new Set(chosen);
    const rest = conflicts.filter((conflict) => !done.has(conflict) && !report.updated.includes(conflict.number));
    if (rest.length) form.replaceWith(conflictsForm(rest, kind));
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

function showReport(fileName, { added, filled, same, conflicts, filterConflicts, twins }, { errors = [], cleaned = [], notes = [], absent = [] }) {
  const line = (name, value) => el('div', {}, el('dt', {}, name), el('dd', {}, String(value)));
  const body = [
    el('p', {}, fileName),
    el('dl', { className: 'totals' },
      line('Добавлено', added.length), line('Уже были', same),
      line('Дополнены фильтром', filled.length),
      line('Другие координаты', conflicts.length), line('Другой фильтр', filterConflicts.length),
      line('Не вошли в базу', errors.length)),
  ];
  if (absent.length) body.push(el('p', { className: 'problem' }, `В файле нет столбцов: ${absent.map((title) => `«${title}»`).join(', ')}. Эти данные не загружены.`));
  if (conflicts.length) body.push(conflictsForm(conflicts, PLACE_CONFLICTS));
  if (filterConflicts.length) body.push(conflictsForm(filterConflicts, FILTER_CONFLICTS));
  if (notes.length) {
    body.push(foldedList(`Скважина взята, но фильтр в файле с ошибкой: ${notes.length}`,
      notes.map(({ row, number, message }) => `строка ${row}, «${number}»: ${message}`), notes.length <= SHORT_LIST));
  }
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
        let remarks = {};
        const report = await withBase(async () => {
          const { data, ...rest } = await handle(file);
          remarks = rest;
          return storage.merge(data);
        }, `Файл «${file.name}» не загружен.`);
        if (report) showReport(file.name, report, remarks);
      }
      input.value = '';
    });
  }
}

onFile('excel-input', async (file) => {
  const { wells, ...remarks } = await readWells(await file.arrayBuffer());
  if (!wells.length && !remarks.errors.length) throw new Error('В нём нет ни одной скважины.');
  return { data: { wells: wells.map(({ row, ...well }) => well) }, ...remarks };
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
  return { data: { wells, offsets, mapLink } };
});

// Телефон — справочник: база целиком заменяется файлом с компьютера.
for (const input of document.getElementsByClassName('phone-input')) {
  input.addEventListener('change', async () => {
    const [file] = input.files;
    if (!file) return;
    const report = await withBase(async () => {
      const next = await readBaseFile(file);
      if (!next.wells.length || !next.offsets) throw new Error('В нём нет скважин или смещений. Сохраните базу на компьютере ещё раз.');
      const { older, fewer, noFilter } = baseRemarks(base, next);
      const reasons = [
        older && `Этот файл старее: база в нём от ${dateTime(next.updated)}, а в телефоне от ${dateTime(base.updated)}.`,
        fewer && `В файле ${wellsCount(next.wells.length)}, а в телефоне ${wellsCount(base.wells.length)}.`,
        noFilter && 'В файле нет фильтра, а в телефоне он есть.',
      ].filter(Boolean);
      if (reasons.length && !confirm(`${reasons.join('\n')}\n\nВсё равно заменить?`)) return { base, report: { kept: true } };
      return storage.replace(next);
    }, `Файл «${file.name}» не загружен.`);
    if (report && !report.kept) toast(`База обновлена: ${wellsCount(base.wells.length)}`);
    input.value = '';
  });
}

$('base-export').addEventListener('click', () =>
  saveFile(baseFileName(), baseToText(base), 'application/json'));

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
/** Точки без ошибок пересчёта; о пропущенных сообщает. Сообщение о ненайденных номерах остаётся на экране. */
let skippedNote;
function pointsToShare() {
  skippedNote?.remove();
  const good = goodPoints();
  const skipped = points.length - good.length;
  if (skipped) skippedNote = showMessage(`Точек с ошибками: ${skipped}. В список они не попадут.`, 'error');
  return good;
}

$('copy-list').addEventListener('click', () => {
  // Фильтру пересчёт координат не нужен, поэтому там копируются все скважины.
  const good = tab === TABS[0] ? pointsToShare() : points;
  const value = (point) => tab.text(point) || NO_DATA;
  if (good.length) copy(listText(good, value), `Список скопирован (${tab.list}): ${count(good.length, 'точка', 'точки', 'точек')}`, listHtml(good, value));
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

/* ---------- Схема на весь экран (телефон) ---------- */

// Своими силами, без полноэкранного режима браузера: на iPhone он для таких страниц не работает.
const box = $('scheme-box');
const full = () => box.classList.contains('full');
let pageTop = 0; // где была страница: пока схема развёрнута, она становится короче

function showFull(open) {
  if (open === full()) return;
  if (open) pageTop = scrollY;
  box.classList.toggle('full', open);
  document.body.style.overflow = open ? 'hidden' : '';
  $('full').textContent = open ? 'Свернуть' : 'На весь экран';
  if (!open) scrollTo(0, pageTop);
  renderScheme();
}
// Кнопка «Назад» телефона сворачивает схему, а не закрывает программу.
$('full').addEventListener('click', () => {
  if (full()) return history.back();
  history.pushState({ full: true }, '');
  showFull(true);
});
addEventListener('popstate', () => showFull(false));

/* ---------- Масштаб и перемещение схемы ---------- */

const limitScale = (scale) => Math.min(Math.max(scale, 1e-4), 1e3);
function zoom(factor) {
  if (!goodPoints().length) return;
  const now = currentView();
  const scale = limitScale(now.scale * factor);
  if (following()) followScale = scale;
  else view = { ...now, scale };
  renderScheme();
}
$('zoom-in').addEventListener('click', () => zoom(1.6));
$('zoom-out').addEventListener('click', () => zoom(1 / 1.6));
$('zoom-fit').addEventListener('click', () => {
  // Вместе с человеком, если он на схеме. Вид запоминается: иначе он менялся бы на каждом шаге.
  const { width, height } = scheme.getBoundingClientRect();
  view = me ? fitView([...goodPoints(), { ck42: me }], width, height) : null;
  follow = false;
  showLocate();
  renderScheme();
});

let drag = null;
const fingers = new Map(); // пальцы на схеме: { left, top } внутри неё
const fingerAt = (event) => {
  const { left, top } = scheme.getBoundingClientRect();
  return { left: event.clientX - left - scheme.clientLeft, top: event.clientY - top - scheme.clientTop };
};

/** Два пальца: масштаб и сдвиг сразу. Если схема следует за человеком, он остаётся в центре. */
function pinch(event) {
  const middle = ([a, b]) => ({ left: (a.left + b.left) / 2, top: (a.top + b.top) / 2 });
  const apart = ([a, b]) => Math.max(Math.hypot(a.left - b.left, a.top - b.top), 1);
  const before = [...fingers.values()];
  fingers.set(event.pointerId, fingerAt(event));
  const after = [...fingers.values()];
  const now = currentView();
  const scale = limitScale((now.scale * apart(after)) / apart(before));
  const { width, height } = scheme.getBoundingClientRect();
  if (following()) followScale = scale;
  else view = pinchView(now, middle(before), middle(after), scale, width, height);
  renderScheme();
}

scheme.addEventListener('pointerdown', (event) => {
  if (event.isPrimary) fingers.clear();
  fingers.set(event.pointerId, fingerAt(event));
  pressing = true;
  if (fingers.size > 1) drag = null;
  else if (view || following() || full()) drag = { x: event.clientX, y: event.clientY, view: currentView() };
});
addEventListener('pointermove', (event) => {
  if (fingers.size === 2 && fingers.has(event.pointerId)) return pinch(event);
  if (!drag || !event.isPrimary) return;
  const right = event.clientX - drag.x;
  const down = event.clientY - drag.y;
  if (Math.hypot(right, down) < 4) return;
  if (follow) {
    follow = false;
    showLocate();
  }
  const { width, height } = scheme.getBoundingClientRect();
  view = pinchView(drag.view, { left: 0, top: 0 }, { left: right, top: down }, drag.view.scale, width, height);
  renderScheme();
});
for (const name of ['pointerup', 'pointercancel']) {
  addEventListener(name, (event) => {
    drag = null;
    fingers.delete(event.pointerId);
    // Нажатие на точку приходит сразу после того, как палец поднят.
    setTimeout(() => {
      if (fingers.size) return;
      pressing = false;
      nextFrame();
    }, 50);
  });
}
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
