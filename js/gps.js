// GPS и компас телефона: место на схеме («Где я») и окно «Навигация по GPS». Интернет не нужен.
// Местоположение показывается только на экране: никуда не отправляется и не сохраняется.
import { wayTo } from './calc.js';
import { directionName } from './wells.js';

const STALE = 10000; // мс без новых данных GPS: предупреждаем, что место устарело
const AT_PLACE = 5; // метры: ближе GPS телефона всё равно не различает

export const distanceText = (meters) =>
  meters >= 1000 ? `${(meters / 1000).toFixed(2)} км` : `${meters.toFixed(meters < 10 ? 1 : 0)} м`;

const RAD = Math.PI / 180;

/** Верх экрана и взгляд сквозь экран: [на восток, на север, вверх]. Углы и порядок поворотов — из стандарта W3C. */
function screenAxes({ alpha, beta, gamma }, screenAngle) {
  const [sA, sB, sG, sS] = [alpha, beta, gamma, screenAngle].map((angle) => Math.sin(angle * RAD));
  const [cA, cB, cG, cS] = [alpha, beta, gamma, screenAngle].map((angle) => Math.cos(angle * RAD));
  const right = [cA * cG - sA * sB * sG, sA * cG + cA * sB * sG, -cB * sG]; // правый край телефона
  const top = [-sA * cB, cA * cB, sB]; // верхний край телефона
  return {
    up: top.map((value, i) => value * cS + right[i] * sS),
    look: [-cA * sG - sA * sB * cG, -sA * sG + cA * sB * cG, -cB * cG],
  };
}

/**
 * Куда смотрит человек с телефоном в руке, в градусах от севера; null — компаса нет.
 * Телефон лежит — это верх экрана, стоит — взгляд сквозь экран, между ними плавный переход.
 */
export function headingFrom(event, screenAngle = 0) {
  const { webkitCompassHeading: ready, webkitCompassAccuracy: accuracy } = event;
  if (Number.isFinite(ready)) return accuracy < 0 ? null : (ready + screenAngle + 360) % 360; // iPhone; без компаса он присылает 0 и точность −1
  if (!event.absolute || !Number.isFinite(event.alpha)) return null;
  const { up, look } = screenAxes({ alpha: event.alpha, beta: event.beta ?? 0, gamma: event.gamma ?? 0 }, screenAngle);
  const lift = Math.max(up[2], 0);
  return (Math.atan2(up[0] + look[0] * lift, up[1] + look[1] * lift) / RAD + 360) % 360;
}

/** Телефон поднят круто: iPhone в таком положении может дать обратное направление. */
export const isSteep = ({ beta, gamma }, screenAngle = 0) =>
  Number.isFinite(beta) && Number.isFinite(gamma) && screenAxes({ alpha: 0, beta, gamma }, screenAngle).up[2] > 0.85;

export const isStale = (place, now = Date.now()) => now - place.time > STALE;

/**
 * Куда направить стрелку на схеме. На ходу — куда человек движется (это знает GPS, и в машине компас врёт),
 * на месте — куда смотрит телефон. moving — двигался ли до этого: разные пороги, чтобы стрелка не металась.
 */
export function facing({ place, compass }, moving = false, now = Date.now()) {
  const going = Boolean(place) && !isStale(place, now) && Number.isFinite(place.course) && place.speed >= (moving ? 0.5 : 1); // м/с
  return { heading: going ? place.course : compass, moving: going };
}

const PROBLEMS = {
  1: 'Телефон не разрешает узнать местоположение. Разрешите его для WellNavi (или для браузера) в настройках телефона и откройте снова.',
  2: 'Телефон не может определить место. Включите геолокацию и выйдите на открытое место.',
  3: 'GPS пока не отвечает. Выйдите на открытое место и подождите.',
};

const ROUGH = 15; // метры: на открытом месте GPS точнее

/** Ошибка GPS сравнима с расстоянием до скважины: она может оказаться и в другой стороне. */
export const isRough = (place, way) => place.accuracy > ROUGH && way.distance < place.accuracy * 2;

const COMPASS_WAIT = 2000; // мс: столько ждём первых данных, прежде чем писать, что компас не работает

/** Пояснение, откуда известно направление. broken — направление человека неизвестно, стрелка только «как на карте». */
export function compassNote({ steep, started }, { heading, moving }, now = Date.now()) {
  if (moving) return { broken: false, text: 'Направление определено по вашему движению.' };
  if (heading === null) {
    return now - started < COMPASS_WAIT
      ? { broken: false, text: 'Жду компас…' }
      : { broken: true, text: 'Компас не работает. Север вверху, как на карте, а не там, куда вы смотрите. Идите прямо: направление определится по движению.' };
  }
  return { broken: false, text: steep ? 'Положите телефон ровно, экраном вверх: сейчас направление может быть обратным.' : 'Держите телефон ровно, экраном вверх.' };
}

/** Пояснение к состоянию GPS; пустое, если всё в порядке. way — { distance } до скважины. */
export function gpsNote({ place, problem }, way) {
  if (problem) return problem;
  if (!place) return 'Определяю место. На открытом месте это быстрее.';
  if (isStale(place)) return `GPS не обновлялся ${Math.round((Date.now() - place.time) / 1000)} с, расстояние могло измениться.`;
  if (isRough(place, way)) return `GPS сейчас неточный: ±${Math.ceil(place.accuracy)} м. Направлению верить нельзя. Выйдите из здания на открытое место.`;
  return way.distance <= Math.max(place.accuracy, AT_PLACE) ? 'Вы на месте: скважина рядом, точнее GPS не покажет.' : '';
}

/**
 * Следит за местом и компасом, пока не вызван stop(); экран в это время не гаснет. Вызывать сразу после нажатия:
 * иначе iPhone не спросит разрешение на компас. onChange — на каждое изменение и раз в секунду.
 * state: { place: { lat, lon, accuracy, course, speed, time } | null, compass: градусы | null, steep, problem,
 * started: когда включили, permission: ответ на запрос компаса, sensor: последние данные датчика }.
 */
export function trackDevice(onChange) {
  const state = { place: null, compass: null, steep: false, problem: navigator.geolocation ? '' : PROBLEMS[2], started: Date.now(), permission: '', sensor: null };
  let stopped = false;
  let watch;
  let lock;

  const listen = () => {
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    watch = navigator.geolocation?.watchPosition(({ coords }) => {
      state.place = {
        lat: coords.latitude, lon: coords.longitude, accuracy: coords.accuracy, course: coords.heading, speed: coords.speed, time: Date.now(),
      };
      state.problem = '';
      onChange();
    }, ({ code }) => {
      // Место уже известно, а новое пока не пришло: об этом скажет предупреждение о давности.
      if (code === 1 || !state.place) state.problem = PROBLEMS[code] ?? PROBLEMS[2];
      if (code === 1) state.place = null;
      onChange();
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  };
  const onOrientation = (event) => {
    const { alpha, beta, gamma, absolute, webkitCompassHeading, webkitCompassAccuracy } = event;
    const iphone = Number.isFinite(webkitCompassHeading);
    if (!iphone && !Number.isFinite(alpha)) return;
    const angle = screen.orientation?.angle ?? 0;
    const next = headingFrom(event, angle);
    // Android присылает и данные без севера: они не отменяют настоящих.
    if (next === null && !iphone && state.compass !== null) return;
    state.sensor = { alpha, beta, gamma, absolute, webkitCompassHeading, webkitCompassAccuracy };
    state.compass = next;
    state.steep = iphone && isSteep(event, angle);
    onChange();
  };
  // Если телефон не умеет держать экран включённым, всё остальное работает.
  const keepScreen = async () => {
    lock = await navigator.wakeLock?.request('screen').catch(() => undefined);
    if (stopped) lock?.release();
  };
  // Пока программа свёрнута, телефон снимает блокировку экрана и может остановить GPS: включаем заново.
  const onVisible = () => {
    if (document.visibilityState !== 'visible') return;
    listen();
    keepScreen();
  };

  // iPhone и новые Chrome отдают компас только с разрешения и спрашивают его только после нажатия.
  // true — нужен именно компас (магнитный датчик): без этого Chrome вправе не присылать направление на север.
  const askCompass = async () => {
    if (!needsPermission()) return;
    state.permission = await DeviceOrientationEvent.requestPermission(true).catch(() => 'error');
    if (!stopped) onChange();
  };

  askCompass();
  for (const name of ['deviceorientationabsolute', 'deviceorientation']) addEventListener(name, onOrientation);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(onChange, 1000);
  listen();
  keepScreen();

  return {
    state,
    askCompass,
    stop() {
      stopped = true;
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      clearInterval(timer);
      for (const name of ['deviceorientationabsolute', 'deviceorientation']) removeEventListener(name, onOrientation);
      document.removeEventListener('visibilitychange', onVisible);
      lock?.release();
    },
  };
}

const needsPermission = () => typeof globalThis.DeviceOrientationEvent?.requestPermission === 'function';

const PERMISSIONS = { granted: 'дано', denied: 'отказано', error: 'телефон не спросил' };
const degrees = (value) => (Number.isFinite(value) ? `${Math.round(value)}°` : 'нет');

/** Что показать в окне «Компас»: по снимку этих строк видно, почему он молчит. Места и номеров здесь нет. */
export function compassFacts({ permission, sensor, compass }, asks) {
  return [
    ['Разрешение', asks ? PERMISSIONS[permission] ?? 'ещё не дано' : 'телефон не спрашивает'],
    ['Датчик', sensor ? 'отвечает' : 'молчит'],
    ['Направление', compass === null ? 'неизвестно' : `${directionName(compass)}, ${Math.round(compass) % 360}°`],
    ['Знает север', !sensor ? 'нет данных' : Number.isFinite(sensor.webkitCompassHeading) ? `iPhone, точность ${degrees(sensor.webkitCompassAccuracy)}` : sensor.absolute ? 'да' : 'нет'],
    ['Наклон', sensor ? [sensor.alpha, sensor.beta, sensor.gamma].map(degrees).join(' / ') : 'нет данных'],
  ];
}

/** Готовит окно «Компас»: как его включить и что он сейчас отвечает. Возвращает функцию, которой передают слежение. */
export function setupCompass(find) {
  const dialog = find('compass');
  let tracker;
  let timer;
  const show = () => {
    const facts = compassFacts(tracker.state, needsPermission());
    find('compass-facts').replaceChildren(...facts.map(([name, value]) => {
      const line = document.createElement('div');
      line.append(Object.assign(document.createElement('dt'), { textContent: name }), Object.assign(document.createElement('dd'), { textContent: value }));
      return line;
    }));
    find('compass-state').textContent = tracker.state.compass === null ? 'Компас пока не работает.' : 'Компас работает.';
  };
  find('compass-agent').textContent = navigator.userAgent;
  const iphone = 'webkitCompassHeading' in (globalThis.DeviceOrientationEvent?.prototype ?? {});
  find('compass-iphone').hidden = !iphone;
  find('compass-android').hidden = iphone;
  find('compass-ask').hidden = !needsPermission();
  find('compass-ask').addEventListener('click', () => tracker.askCompass().then(show));
  find('compass-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => clearInterval(timer));
  return (device) => {
    tracker = device;
    show();
    dialog.showModal();
    timer = setInterval(show, 300);
  };
}

/** Поворачивает буквы сторон света: вверху окажется сторона turn, а сами буквы останутся прямыми. */
export function turnLetters(group, turn) {
  group.setAttribute('transform', `rotate(${-turn})`);
  for (const letter of group.querySelectorAll('text')) letter.setAttribute('transform', `rotate(${turn} ${letter.getAttribute('x')} ${letter.getAttribute('y')})`);
}

/** Готовит окно «Навигация по GPS»; возвращает функцию, которая открывает его для точки { number, lat, lon }. */
export function setupGps(find, openCompass) {
  const dialog = find('gps');
  const put = (id, text) => {
    if (find(id).textContent !== text) find(id).textContent = text;
  };
  let target;
  let tracker;
  let moving = false;

  function show() {
    const { place } = tracker.state;
    const way = place && wayTo(place, target);
    find('gps-found').hidden = !way;
    if (way) {
      put('gps-distance', distanceText(way.distance));
      put('gps-direction', `${directionName(way.bearing)}, ${Math.round(way.bearing) % 360}°`);
      put('gps-accuracy', `Точность GPS: ±${Math.ceil(place.accuracy)} м`);
      const face = facing(tracker.state, moving);
      moving = face.moving;
      const note = compassNote(tracker.state, face);
      put('gps-compass', note.text);
      find('gps-compass').classList.toggle('warning', note.broken);
      find('gps-compass-open').hidden = !note.broken;
      find('gps-dial').classList.toggle('unsure', face.heading === null || isRough(place, way) || isStale(place));
      turnLetters(find('gps-letters'), Math.round(face.heading ?? 0));
      find('gps-arrow').setAttribute('transform', `rotate(${Math.round(way.bearing - (face.heading ?? 0))})`);
    }
    put('gps-note', gpsNote(tracker.state, way));
  }

  dialog.addEventListener('close', () => tracker.stop());
  find('gps-close').addEventListener('click', () => dialog.close());
  find('gps-compass-open').addEventListener('click', () => openCompass(tracker));

  return (point) => {
    target = point;
    moving = false;
    put('gps-title', point.number);
    dialog.showModal();
    tracker = trackDevice(show);
    show();
  };
}
