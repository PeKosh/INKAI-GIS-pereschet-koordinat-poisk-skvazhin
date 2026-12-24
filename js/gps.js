// GPS и компас телефона: место на схеме («Где я») и окно «Навигация по GPS». Интернет не нужен.
// Местоположение показывается только на экране: никуда не отправляется и не сохраняется.
import { wayTo } from './calc.js';
import { directionName } from './wells.js';

const STALE = 10000; // мс без новых данных GPS: предупреждаем, что место устарело
const AT_PLACE = 5; // метры: ближе GPS телефона всё равно не различает

export const distanceText = (meters) =>
  meters >= 1000 ? `${(meters / 1000).toFixed(2)} км` : `${meters.toFixed(meters < 10 ? 1 : 0)} м`;

/** Куда смотрит верх экрана, в градусах от севера; null — компаса нет. */
export function headingFrom(event, screenAngle = 0) {
  const top = event.webkitCompassHeading ?? (event.absolute && event.alpha !== null ? 360 - event.alpha : null); // iPhone или Android
  return top === null ? null : (top + screenAngle + 360) % 360;
}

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

/** Пояснение к состоянию GPS; пустое, если всё в порядке. way — { distance } до скважины. */
export function gpsNote({ place, problem }, way) {
  if (problem) return problem;
  if (!place) return 'Определяю место. На открытом месте это быстрее.';
  if (isStale(place)) return `GPS не обновлялся ${Math.round((Date.now() - place.time) / 1000)} с, расстояние могло измениться.`;
  return way.distance <= Math.max(place.accuracy, AT_PLACE) ? 'Вы на месте: скважина рядом, точнее GPS не покажет.' : '';
}

/**
 * Следит за местом и компасом, пока не вызван stop(); экран в это время не гаснет. Вызывать сразу после нажатия:
 * иначе iPhone не спросит разрешение на компас. onChange — на каждое изменение и раз в секунду.
 * state: { place: { lat, lon, accuracy, course, speed, time } | null, compass: градусы | null, problem }.
 */
export function trackDevice(onChange) {
  const state = { place: null, compass: null, problem: navigator.geolocation ? '' : PROBLEMS[2] };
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
    const next = headingFrom(event, screen.orientation?.angle ?? 0);
    if (next === null) return;
    state.compass = next;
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

  globalThis.DeviceOrientationEvent?.requestPermission?.().catch(() => {});
  for (const name of ['deviceorientationabsolute', 'deviceorientation']) addEventListener(name, onOrientation);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(onChange, 1000);
  listen();
  keepScreen();

  return {
    state,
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

/** Готовит окно «Навигация по GPS»; возвращает функцию, которая открывает его для точки { number, lat, lon }. */
export function setupGps(find) {
  const dialog = find('gps');
  const put = (id, text) => {
    if (find(id).textContent !== text) find(id).textContent = text;
  };
  let target;
  let tracker;

  function show() {
    const { place, compass } = tracker.state;
    const way = place && wayTo(place, target);
    find('gps-found').hidden = !way;
    if (way) {
      put('gps-distance', distanceText(way.distance));
      put('gps-direction', `${directionName(way.bearing)}, ${Math.round(way.bearing) % 360}°`);
      put('gps-accuracy', `Точность GPS: ±${Math.ceil(place.accuracy)} м`);
      put('gps-compass', compass === null
        ? 'Компас не отвечает. На стрелке север вверху, как на карте.'
        : 'Держите телефон ровно, экраном вверх. Стрелка показывает, куда идти.');
      find('gps-arrow').setAttribute('transform', `rotate(${Math.round(way.bearing - (compass ?? 0))})`);
    }
    put('gps-note', gpsNote(tracker.state, way));
  }

  dialog.addEventListener('close', () => tracker.stop());
  find('gps-close').addEventListener('click', () => dialog.close());

  return (point) => {
    target = point;
    put('gps-title', point.number);
    dialog.showModal();
    tracker = trackDevice(show);
    show();
  };
}
