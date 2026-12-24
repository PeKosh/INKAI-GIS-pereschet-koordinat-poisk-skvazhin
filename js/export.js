// Экспорт точек в .xlsx, KML и GPX. Точка: { number, ck42: {x, y}, lat, lon } и, если есть, filterFrom, filterTo.
import { formatDegrees, formatMeters } from './calc.js';
import { filterText } from './wells.js';
import { makeZip } from './zip.js';

const escapeXml = (text) =>
  String(text)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

export const coordinatesText = ({ lat, lon }) => `${formatDegrees(lat)}, ${formatDegrees(lon)}`;

export const googleLink = ({ lat, lon }) =>
  `https://www.google.com/maps/search/?api=1&query=${formatDegrees(lat)},${formatDegrees(lon)}`;

/**
 * Android: точка сразу в приложении Google Карты, подписанная номером скважины (geo:0,0?q=широта,долгота(подпись)).
 * В обычных ссылках Google название отбрасывает, проверено 24.12.2026. Если приложения нет, откроется обычная страница.
 */
export function androidPointLink(point) {
  const label = encodeURIComponent(point.number).replace(/[()']/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`);
  return `intent:0,0?q=${formatDegrees(point.lat)},${formatDegrees(point.lon)}(${label})` +
    `#Intent;scheme=geo;package=com.google.android.apps.maps;S.browser_fallback_url=${encodeURIComponent(googleLink(point))};end`;
}

/** Список для вставки в чат: номер, табуляция, значение (обычно «широта, долгота»). В Excel встаёт в два столбца. */
export const listText = (points, value = coordinatesText) => points.map((p) => `${p.number}\t${value(p)}`).join('\n');

/** Таблица для вставки: с пометкой «текст» Excel не превращает номера с тире в даты. */
export const tableHtml = (rows) => {
  const cell = (text) => `<td style="mso-number-format:'\\@'">${escapeXml(text)}</td>`;
  return `<table>${rows.map((row) => `<tr>${row.map(cell).join('')}</tr>`).join('')}</table>`;
};
export const listHtml = (points, value = coordinatesText) => tableHtml(points.map((p) => [p.number, value(p)]));

const description = ({ number, ck42 }) =>
  escapeXml(`Скважина ${number}; СК-42 X=${formatMeters(ck42.x)} Y=${formatMeters(ck42.y)}`);

export function toKml(points) {
  const marks = points.map(
    (p) =>
      `<Placemark><name>${escapeXml(p.number)}</name><description>${description(p)}</description>` +
      `<Point><coordinates>${formatDegrees(p.lon)},${formatDegrees(p.lat)},0</coordinates></Point></Placemark>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Скважины</name>',
    ...marks,
    '</Document></kml>',
  ].join('\n');
}

export function toGpx(points) {
  const marks = points.map(
    (p) =>
      `<wpt lat="${formatDegrees(p.lat)}" lon="${formatDegrees(p.lon)}">` +
      `<name>${escapeXml(p.number)}</name><desc>${description(p)}</desc></wpt>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="WellNavi" xmlns="http://www.topografix.com/GPX/1/1">',
    '<metadata><name>Скважины</name></metadata>',
    ...marks,
    '</gpx>',
  ].join('\n');
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const DOC_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPES = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

// Стили по образцу: 1 заголовок, 2 текст, 3 градусы, 4 ссылка, 5 метры.
const STYLES =
  `${XML}<styleSheet xmlns="${MAIN}">` +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="0.000000000"/><numFmt numFmtId="165" formatCode="0.000#####"/></numFmts>' +
  '<fonts count="4"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Arial"/></font>' +
  '<font><sz val="11"/><name val="Arial"/></font><font><u/><sz val="11"/><color rgb="FF0563C1"/><name val="Arial"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/></patternFill></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="6"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>' +
  '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="164" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/>' +
  '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="165" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyNumberFormat="1"/></cellXfs></styleSheet>';

const COLUMNS = [
  ['Скважина', 22], ['Для вставки в Google Карты', 32], ['Широта', 16], ['Долгота', 16],
  ['Ссылка', 30], ['X СК-42', 17], ['Y СК-42', 17], ['Фильтр', 16],
];

const textCell = (ref, style, text) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
const numberCell = (ref, style, text) => `<c r="${ref}" s="${style}"><v>${text}</v></c>`;

export function toXlsx(points) {
  const header = COLUMNS.map(([title], i) => textCell(`${'ABCDEFGH'[i]}1`, 1, title)).join('');
  const rows = points.map((p, i) => {
    const r = i + 2;
    return `<row r="${r}">${[
      textCell(`A${r}`, 2, p.number),
      textCell(`B${r}`, 2, coordinatesText(p)),
      numberCell(`C${r}`, 3, formatDegrees(p.lat)),
      numberCell(`D${r}`, 3, formatDegrees(p.lon)),
      textCell(`E${r}`, 4, `Открыть ${p.number}`),
      numberCell(`F${r}`, 5, formatMeters(p.ck42.x)),
      numberCell(`G${r}`, 5, formatMeters(p.ck42.y)),
      filterText(p) ? textCell(`H${r}`, 2, filterText(p)) : '',
    ].join('')}</row>`;
  });
  const widths = COLUMNS.map(([, width], i) => `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`);
  const links = points.map((_, i) => `<hyperlink ref="E${i + 2}" r:id="rId${i + 1}"/>`).join('');
  const targets = points.map(
    (p, i) =>
      `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/hyperlink" Target="${escapeXml(googleLink(p))}" TargetMode="External"/>`,
  );

  return makeZip([
    {
      name: '[Content_Types].xml',
      text:
        `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/xl/workbook.xml" ContentType="${TYPES}.sheet.main+xml"/>` +
        `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TYPES}.worksheet+xml"/>` +
        `<Override PartName="/xl/styles.xml" ContentType="${TYPES}.styles+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      text: `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `${XML}<workbook xmlns="${MAIN}" xmlns:r="${DOC_REL}"><sheets><sheet name="Точки" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text:
        `${XML}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${DOC_REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${DOC_REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', text: STYLES },
    {
      name: 'xl/worksheets/sheet1.xml',
      text:
        `${XML}<worksheet xmlns="${MAIN}" xmlns:r="${DOC_REL}"><sheetViews><sheetView workbookViewId="0">` +
        '<pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>' +
        `<cols>${widths.join('')}</cols><sheetData><row r="1">${header}</row>${rows.join('')}</sheetData>` +
        `${links ? `<hyperlinks>${links}</hyperlinks>` : ''}</worksheet>`,
    },
    {
      name: 'xl/worksheets/_rels/sheet1.xml.rels',
      text: `${XML}<Relationships xmlns="${PKG_REL}">${targets.join('')}</Relationships>`,
    },
  ]);
}
