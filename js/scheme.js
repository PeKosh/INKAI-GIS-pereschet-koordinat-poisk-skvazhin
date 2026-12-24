// Схема точек без подложки: лист с сеткой СК-42, масштаб по осям одинаковый.
// Вид: { cx, cy, scale, turn }. turn — какая сторона вверху, в градусах от севера; нет или 0 — север.

/** Круглый шаг (1, 2, 5 × 10^k), не меньше данного. */
export function niceStep(value) {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((m) => m * power).find((step) => step >= value * (1 - 1e-9));
}

/** Вид, в который помещаются все точки: { cx, cy, scale } — центр в метрах и точек экрана на метр. */
export function fitView(points, width, height) {
  const xs = points.map((p) => p.ck42.x);
  const ys = points.map((p) => p.ck42.y);
  const min = (list) => list.reduce((a, b) => Math.min(a, b));
  const max = (list) => list.reduce((a, b) => Math.max(a, b));
  const spanNorth = Math.max(max(xs) - min(xs), 20);
  const spanEast = Math.max(max(ys) - min(ys), 20);
  return {
    cx: (max(xs) + min(xs)) / 2,
    cy: (max(ys) + min(ys)) / 2,
    scale: Math.min((height * 0.72) / spanNorth, (width * 0.6) / spanEast),
  };
}

/** Вид после жеста: место, что было под from, окажется под to. Координаты — внутри схемы. */
export function pinchView(view, from, to, scale, width, height) {
  const spot = unproject(from, view, width, height);
  const away = unproject(to, { cx: 0, cy: 0, scale, turn: view.turn }, width, height);
  return { cx: spot.x - away.x, cy: spot.y - away.y, scale, turn: view.turn };
}

const MIN_RADIUS = 25; // метры: ближе GPS дрожит, и схема прыгала бы

/** Вид «Где я»: человек в центре, target (СК-42, может не быть) помещается. scale — масштаб, выбранный кнопками. */
export function followView(me, target, width, height, scale, turn = 0) {
  const radius = Math.max(target ? Math.hypot(target.x - me.x, target.y - me.y) : 0, MIN_RADIUS);
  return { cx: me.x, cy: me.y, scale: scale ?? (Math.min(width, height) * 0.38) / radius, turn };
}

const turnOf = ({ turn = 0 }) => [Math.sin((turn * Math.PI) / 180), Math.cos((turn * Math.PI) / 180)];

/** Экранные координаты точки: без поворота восток вправо, север вверх. */
export function project({ x, y }, view, width, height) {
  const [sin, cos] = turnOf(view);
  const [north, east] = [(x - view.cx) * view.scale, (y - view.cy) * view.scale];
  return { left: width / 2 + east * cos - north * sin, top: height / 2 - north * cos - east * sin };
}

/** Обратно: какое место в СК-42 под точкой экрана. */
export function unproject({ left, top }, view, width, height) {
  const [sin, cos] = turnOf(view);
  const [right, up] = [(left - width / 2) / view.scale, (height / 2 - top) / view.scale];
  return { x: view.cx + up * cos - right * sin, y: view.cy + right * cos + up * sin };
}

const FONT = 13;
const SIDES = [
  { anchor: 'start', dx: 11, dy: 4.5 },
  { anchor: 'end', dx: -11, dy: 4.5 },
  { anchor: 'middle', dx: 0, dy: -13 },
  { anchor: 'middle', dx: 0, dy: 23 },
];

/** Расставляет подписи без наложений; не поместившимся ставит label: null. */
export function placeLabels(points, view, width, height) {
  const spots = points.map((p) => project(p.ck42, view, width, height));
  const visible = (s) => s.left > 0 && s.left < width && s.top > 0 && s.top < height;
  const boxes = spots.filter(visible).map((s) => [s.left - 7, s.top - 7, s.left + 7, s.top + 7]);
  return points.map((point, i) => {
    const spot = spots[i];
    if (!visible(spot)) return { point, ...spot, visible: false, label: null };
    const w = point.number.length * FONT * 0.6;
    for (const side of SIDES) {
      const x = spot.left + side.dx;
      const y = spot.top + side.dy;
      const left = side.anchor === 'start' ? x : side.anchor === 'end' ? x - w : x - w / 2;
      const box = [left, y - FONT, left + w, y + 4];
      const inside = box[0] >= 2 && box[2] <= width - 2 && box[1] >= 2 && box[3] <= height - 2;
      if (inside && boxes.every((b) => box[2] < b[0] || box[0] > b[2] || box[3] < b[1] || box[1] > b[3])) {
        boxes.push(box);
        return { point, ...spot, visible: true, label: { x, y, anchor: side.anchor } };
      }
    }
    return { point, ...spot, visible: true, label: null };
  });
}

const SVG = 'http://www.w3.org/2000/svg';
function node(name, attributes, text) {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

/** Рисует схему внутри svg. Возвращает число неподписанных видимых точек. */
export function drawScheme(svg, points, view, { selected, onSelect }) {
  const { width, height } = svg.getBoundingClientRect();
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.replaceChildren();
  if (!width || !points.length) return 0;

  const step = niceStep(90 / view.scale);
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const grid = node('g', { class: 'grid' });
  // Повёрнутая схема: линии с запасом до углов листа, а чисел нет — на наклонной сетке их не прочесть.
  const reach = Math.hypot(width, height) / 2 / view.scale;
  const [halfEast, halfNorth] = view.turn ? [reach, reach] : [width / 2 / view.scale, height / 2 / view.scale];
  const line = (from, to) => {
    const [a, b] = [from, to].map((end) => project(end, view, width, height));
    grid.append(node('line', { x1: a.left, y1: a.top, x2: b.left, y2: b.top }));
    return a;
  };
  for (let k = Math.ceil((view.cy - halfEast) / step); k * step < view.cy + halfEast; k++) {
    const { left } = line({ x: view.cx - halfNorth, y: k * step }, { x: view.cx + halfNorth, y: k * step });
    if (!view.turn && left < width - 90 && left > 74) grid.append(node('text', { x: left + 4, y: height - 6 }, (k * step).toFixed(digits)));
  }
  for (let k = Math.ceil((view.cx - halfNorth) / step); k * step < view.cx + halfNorth; k++) {
    const { top } = line({ x: k * step, y: view.cy - halfEast }, { x: k * step, y: view.cy + halfEast });
    if (!view.turn && top > 16 && top < height - 24) grid.append(node('text', { x: 4, y: top - 4 }, (k * step).toFixed(digits)));
  }
  svg.append(grid);

  // Выбранная точка первой получает место для подписи и рисуется поверх остальных.
  const ordered = [...points].sort((a, b) => (b.id === selected) - (a.id === selected));
  const places = placeLabels(ordered, view, width, height);
  for (const { point, left, top, visible, label } of [...places].reverse()) {
    if (!visible) continue;
    const mark = node('g', { class: point.id === selected ? 'well selected' : 'well' });
    mark.append(node('title', {}, point.number));
    mark.append(node('circle', { class: 'touch', cx: left, cy: top, r: 18 }));
    mark.append(node('circle', { class: 'ring', cx: left, cy: top, r: 6 }), node('circle', { class: 'dot', cx: left, cy: top, r: 1.8 }));
    if (label) mark.append(node('text', { x: label.x, y: label.y, 'text-anchor': label.anchor }, point.number));
    mark.addEventListener('click', () => onSelect(point.id));
    svg.append(mark);
  }

  const bar = niceStep(60 / view.scale);
  const length = bar * view.scale;
  const x = width - 14 - length;
  const scale = node('g', { class: 'scale' });
  scale.append(
    node('rect', { x: x - 8, y: 8, width: length + 16, height: 30 }),
    node('path', { d: `M${x} 26v6h${length}v-6` }),
    node('text', { x: x + length / 2, y: 23, 'text-anchor': 'middle' }, bar >= 1000 ? `${bar / 1000} км` : `${bar} м`),
  );
  svg.append(scale);
  return places.filter((place) => place.visible && !place.label).length;
}

/** Рисует поверх схемы человека: { x, y, accuracy, heading | null, stale } и линию к target (СК-42). Без me убирает. */
export function drawMe(svg, view, me, target) {
  svg.querySelector('.me')?.remove();
  if (!me) return;
  const { width, height } = svg.getBoundingClientRect();
  const { left, top } = project(me, view, width, height);
  const layer = node('g', { class: me.stale ? 'me stale' : 'me' });
  if (target) {
    const end = project(target, view, width, height);
    layer.append(node('line', { x1: left, y1: top, x2: end.left, y2: end.top }));
  }
  layer.append(node('circle', { class: 'accuracy', cx: left, cy: top, r: me.accuracy * view.scale }));
  layer.append(me.heading === null
    ? node('circle', { class: 'body', cx: left, cy: top, r: 8 })
    : node('path', { class: 'body', d: 'M0 -18L12 13L0 6L-12 13Z', transform: `translate(${left} ${top}) rotate(${me.heading - (view.turn ?? 0)})` }));
  svg.append(layer);
}
