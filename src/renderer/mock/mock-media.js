// Small pictures for the browser mock, drawn here: nobody's face, nobody's brand, no address outside this page.
// Like the rest of the mock, never loaded inside the app.

const url = (w, h, body) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`).replace(/%20/g, ' ')}`;
const fade = (id, ...stops) => `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops.map((c, i) => `<stop offset="${i / (stops.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
const rect = (x, y, w, h, fill, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" ${more}/>`;
const path = (d, fill, more = '') => `<path d="${d}" fill="${fill}" ${more}/>`;
const dot = (x, y, r, fill, more = '') => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${more}/>`;

function dunes() {
  return url(240, 180, `<defs>${fade('a', '#17204d', '#5a3f7d', '#e58a6b')}${fade('b', '#f0a35e', '#a14a44')}${fade('c', '#7d3447', '#2c1838')}</defs>${rect(0, 0, 240, 180, 'url(#a)')}
${dot(176, 62, 19, '#ffe3b8')}${[[30, 22], [64, 44], [98, 18], [122, 50], [210, 20], [18, 62], [144, 28]].map(([x, y]) => dot(x, y, 1.1, '#fff', 'opacity=".8"')).join('')}
${path('M0 122C40 96 74 92 116 112S196 142 240 108V180H0Z', 'url(#b)')}${path('M0 122C40 96 74 92 116 112C84 116 58 140 40 180H0Z', '#7d3447', 'opacity=".55"')}${path('M0 160C60 128 118 134 160 150S220 162 240 150V180H0Z', 'url(#c)')}`);
}
function circles() {
  return url(200, 200, `${rect(0, 0, 200, 200, '#f3e6d2')}${dot(76, 84, 52, '#ec6a4c')}${dot(128, 76, 40, '#f5b83d', 'opacity=".92"')}${dot(112, 130, 46, '#27548a', 'opacity=".9"')}${dot(60, 142, 24, '#1c2a3a')}
${path('M112 84a46 46 0 0 1 44 34 40 40 0 0 1-66 6 52 52 0 0 0 22-40Z', '#fff', 'opacity=".16"')}${rect(150, 24, 26, 5, '#1c2a3a')}${rect(150, 34, 16, 5, '#ec6a4c')}`);
}
function peaks() {
  const layer = (d, c) => path(`${d}V144H0Z`, c);
  return url(256, 144, `<defs>${fade('a', '#9fd3e6', '#f7d9c4', '#f5b8a0')}</defs>${rect(0, 0, 256, 144, 'url(#a)')}${dot(70, 58, 13, '#fff6e6')}
${layer('M0 84L34 62 62 78 104 42 140 74 172 54 212 80 256 58', '#86a9c0')}${layer('M0 102L42 80 84 100 128 70 170 98 214 78 256 96', '#4f7c98')}${layer('M0 120C40 104 70 112 110 104S200 116 256 106', '#2c566f')}${layer('M0 134C60 122 120 132 256 124', '#143444')}`);
}
function vase() {
  return url(150, 200, `${rect(0, 0, 150, 200, '#e9d8c4')}${rect(0, 138, 150, 62, '#3d6f94')}<ellipse cx="78" cy="168" rx="40" ry="7" fill="#1f4663" opacity=".7"/>
${path('M61 92C58 112 40 120 40 142C40 162 56 170 75 170S110 162 110 142C110 120 92 112 89 92Z', '#f4f0e8')}${path('M89 92C92 112 110 120 110 142C110 162 94 170 75 170C96 158 98 126 80 92Z', '#cdbfae')}<ellipse cx="75" cy="92" rx="14" ry="4" fill="#5c4a3c"/>
${path('M75 92C70 66 60 50 46 38M76 92C80 62 92 46 104 34M75 92C75 62 74 42 76 22', 'none', 'stroke="#47704e" stroke-width="2.4" stroke-linecap="round"')}${dot(45, 36, 11, '#e0533d')}${dot(105, 32, 9, '#f2a03c')}${dot(76, 20, 10, '#d43f5e')}${dot(45, 36, 4, '#5c1f1c')}${dot(105, 32, 3, '#6b3a10')}${dot(76, 20, 3.6, '#5c1526')}`);
}
function wave() {
  return url(256, 144, `<defs>${fade('a', '#2a1f5c', '#b04a78', '#f7a35c')}${fade('b', '#1d8a99', '#0a2e4d')}</defs>${rect(0, 0, 256, 144, 'url(#a)')}${dot(196, 84, 20, '#ffd98a')}
${path('M0 96C30 92 44 40 96 34C136 30 150 58 136 72C128 60 108 60 100 76C92 98 130 110 256 98V144H0Z', 'url(#b)')}${path('M96 34C136 30 150 58 136 72C134 52 116 42 92 46C70 50 52 70 44 88C54 58 70 38 96 34Z', '#d9fbf5')}
${path('M0 122C50 108 90 128 140 118S220 122 256 114V144H0Z', '#072338', 'opacity=".8"')}${[[142, 64, 3], [150, 56, 2], [146, 78, 2], [156, 70, 1.6]].map(([x, y, r]) => dot(x, y, r, '#eafffb')).join('')}`);
}
function windows() {
  let lights = '';
  let x = 77;
  for (const [left, top, wide] of [[10, 62, 34], [48, 32, 38], [90, 78, 36]]) {
    lights += rect(left, top, wide, 200, left === 48 ? '#1b2340' : '#141a31');
    for (let v = top + 8; v < 196; v += 13) for (let u = left + 5; u < left + wide - 6; u += 10) {
      x = (x * 16807) % 2147483647;
      if (x % 5 < 2) lights += rect(u, v, 6, 7, ['#ffd27a', '#ffb35c', '#9fd8ff'][x % 3], 'rx="1"');
    }
  }
  return url(134, 200, `<defs>${fade('a', '#0a0d20', '#2b2a5c', '#6a3f78')}</defs>${rect(0, 0, 134, 200, 'url(#a)')}${dot(104, 30, 9, '#f2ecd8')}${dot(100, 28, 8, '#141633')}${lights}`);
}

/** Made up results, in the order they appear. */
export const PICTURES = [
  { type: 'image', model: 'Soul', title: 'Dunes under a low moon', draw: dunes },
  { type: 'image', model: 'Soul', title: 'Paper circles in morning light', draw: circles },
  { type: 'image', model: 'Soul', title: 'Flowers in a clay vase', draw: vase },
  { type: 'image', model: 'Soul', title: 'Mountains behind layers of fog', draw: peaks },
  { type: 'image', model: 'Soul', title: 'Windows after midnight', draw: windows },
];
export const CLIPS = [
  { type: 'video', model: 'Cinema', title: 'A slow wave at dusk', draw: wave },
  { type: 'video', model: 'Cinema', title: 'Fog moving over the ridge', draw: peaks },
];
