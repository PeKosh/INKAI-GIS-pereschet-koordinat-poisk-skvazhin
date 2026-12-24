// Пересчёт: местные X/Y -> СК-42 (Гаусс-Крюгер, зона 12) -> WGS-84.
// Промежуточных округлений нет; округляем только при выводе (formatDegrees, formatMeters).

const DEG = Math.PI / 180;
const SEC = DEG / 3600;

const KRASS = ellipsoid(6378245, 1 / 298.3);
const WGS84 = ellipsoid(6378137, 1 / 298.257223563);

export const ZONE = 12;
const CENTRAL_MERIDIAN = (ZONE * 6 - 3) * DEG; // 69°
const FALSE_EASTING = ZONE * 1e6 + 5e5;

// +towgs84=23.57,-140.95,-79.8,0,0.35,0.79,-0.22 (поворот вектора положения, как в PROJ).
// Знаки разворотов проверены на контрольном примере, не менять.
const SHIFT = { dx: 23.57, dy: -140.95, dz: -79.8, rx: 0, ry: 0.35 * SEC, rz: 0.79 * SEC, scale: 1 - 0.22e-6 };

function ellipsoid(a, f) {
  return { a, f, e2: f * (2 - f) };
}

// Ряды Крюгера до n^6 (Karney, 2011): в пределах зоны погрешность много меньше 1e-9 градуса.
const n = KRASS.f / (2 - KRASS.f);
const RADIUS = (KRASS.a / (1 + n)) * (1 + n ** 2 / 4 + n ** 4 / 64 + n ** 6 / 256);
const BETA = [
  n / 2 - (2 / 3) * n ** 2 + (37 / 96) * n ** 3 - (1 / 360) * n ** 4 - (81 / 512) * n ** 5 + (96199 / 604800) * n ** 6,
  n ** 2 / 48 + n ** 3 / 15 - (437 / 1440) * n ** 4 + (46 / 105) * n ** 5 - (1118711 / 3870720) * n ** 6,
  (17 / 480) * n ** 3 - (37 / 840) * n ** 4 - (209 / 4480) * n ** 5 + (5569 / 90720) * n ** 6,
  (4397 / 161280) * n ** 4 - (11 / 504) * n ** 5 - (830251 / 7257600) * n ** 6,
  (4583 / 161280) * n ** 5 - (108847 / 3991680) * n ** 6,
  (20648693 / 638668800) * n ** 6,
];

/** СК-42, метры -> широта и долгота на эллипсоиде Красовского, радианы. */
function inverseGaussKruger(x, y) {
  const xi = x / RADIUS;
  const eta = (y - FALSE_EASTING) / RADIUS;
  let xi1 = xi;
  let eta1 = eta;
  BETA.forEach((b, i) => {
    const k = 2 * (i + 1);
    xi1 -= b * Math.sin(k * xi) * Math.cosh(k * eta);
    eta1 -= b * Math.cos(k * xi) * Math.sinh(k * eta);
  });

  const target = Math.sin(xi1) / Math.hypot(Math.sinh(eta1), Math.cos(xi1));
  const { e2 } = KRASS;
  const e = Math.sqrt(e2);
  let t = target;
  for (let i = 0; i < 8; i++) {
    const s = Math.sinh(e * Math.atanh((e * t) / Math.hypot(1, t)));
    const ti = t * Math.hypot(1, s) - s * Math.hypot(1, t);
    t += (((target - ti) / Math.hypot(1, ti)) * (1 + (1 - e2) * t * t)) / ((1 - e2) * Math.hypot(1, t));
  }
  return { lat: Math.atan(t), lon: CENTRAL_MERIDIAN + Math.atan2(Math.sinh(eta1), Math.cos(xi1)) };
}

/** Красовский -> WGS-84 (7 параметров, высота 0). Радианы -> градусы. */
function toWgs84({ lat, lon }) {
  const N = KRASS.a / Math.sqrt(1 - KRASS.e2 * Math.sin(lat) ** 2);
  const x = N * Math.cos(lat) * Math.cos(lon);
  const y = N * Math.cos(lat) * Math.sin(lon);
  const z = N * (1 - KRASS.e2) * Math.sin(lat);

  const { dx, dy, dz, rx, ry, rz, scale } = SHIFT;
  const X = scale * (x - rz * y + ry * z) + dx;
  const Y = scale * (rz * x + y - rx * z) + dy;
  const Z = scale * (-ry * x + rx * y + z) + dz;

  const p = Math.hypot(X, Y);
  let phi = Math.atan2(Z, p * (1 - WGS84.e2));
  for (let i = 0; i < 10; i++) {
    const N2 = WGS84.a / Math.sqrt(1 - WGS84.e2 * Math.sin(phi) ** 2);
    phi = Math.atan2(Z + WGS84.e2 * N2 * Math.sin(phi), p);
  }
  return { lat: phi / DEG, lon: Math.atan2(Y, X) / DEG };
}

/** СК-42 (X север, Y восток с номером зоны) -> { lat, lon } WGS-84 в градусах. */
export function ck42ToWgs84(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('X и Y должны быть числами.');
  if (x <= 0 || x >= 1e7 || Math.abs(y - FALSE_EASTING) > 4e5) {
    throw new Error(`Координаты вне зоны ${ZONE} СК-42. Проверьте X, Y и смещения.`);
  }
  return toWgs84(inverseGaussKruger(x, y));
}

/** Метры на север и на восток от одной точки WGS-84 до другой. Для расстояний до сотен километров. */
function metersBetween(from, to) {
  const lat = ((from.lat + to.lat) / 2) * DEG;
  const w = 1 - WGS84.e2 * Math.sin(lat) ** 2;
  const north = (to.lat - from.lat) * DEG * ((WGS84.a * (1 - WGS84.e2)) / w ** 1.5);
  const east = (to.lon - from.lon) * DEG * (WGS84.a / Math.sqrt(w)) * Math.cos(lat);
  return { north, east };
}

/** Расстояние (м) и направление (градусы от севера) между точками WGS-84. */
export function wayTo(from, to) {
  const { north, east } = metersBetween(from, to);
  return { distance: Math.hypot(north, east), bearing: (Math.atan2(east, north) / DEG + 360) % 360 };
}

/**
 * WGS-84 -> СК-42 { x, y } для места по GPS; null — точка вне зоны.
 * Подбирает X и Y, которые проверенный прямой пересчёт переводит в эту точку, поэтому место сходится со скважинами.
 */
export function wgs84ToCk42(place) {
  let x = place.lat * 111000;
  let y = FALSE_EASTING + (place.lon - CENTRAL_MERIDIAN / DEG) * 111000 * Math.cos(place.lat * DEG);
  try {
    for (let i = 0; i < 20; i++) {
      const { north, east } = metersBetween(ck42ToWgs84(x, y), place);
      x += north;
      y += east;
      if (Math.hypot(north, east) < 1e-6) return { x, y };
    }
  } catch {
    // Вне зоны 12.
  }
  return null;
}

/** Проверяет смещения { dX, dY }; возвращает их числами или бросает понятную ошибку. */
export function checkOffsets(offsets) {
  const dX = parseNumber(offsets?.dX);
  const dY = parseNumber(offsets?.dY);
  if (dX === null || dY === null) throw new Error('Не заданы смещения местной системы.');
  return { dX, dY };
}

/** Местные X/Y -> { ck42: {x, y}, lat, lon }. */
export function convertLocal(x, y, offsets) {
  const { dX, dY } = checkOffsets(offsets);
  const ck42 = { x: x + dX, y: y + dY };
  return { ck42, ...ck42ToWgs84(ck42.x, ck42.y) };
}

/** Число из текста: допускает запятую и пробелы между разрядами. Не число -> null. */
export function parseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '').replace(/\s/g, '').replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** Градусы для вывода: всегда 9 знаков после запятой. */
export const formatDegrees = (value) => value.toFixed(9);

/** Метры для вывода: все значащие знаки (не меньше 3), без «хвоста» двоичного представления. */
export function formatMeters(value) {
  const [whole, fraction] = value.toFixed(8).split('.');
  return `${whole}.${fraction.replace(/0+$/, '').padEnd(3, '0')}`;
}
