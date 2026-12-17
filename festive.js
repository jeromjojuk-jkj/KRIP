// Festival looks for the Kripfresh shop: a string of decorations along the top of the page, a little gentle
// animation (snow at Christmas, petals at Onam, sparkles at Deepavali...) and a festive home banner that still shows
// fresh produce. The server says which festival is on (/api/config "season"); on other days this file is not loaded.
// Everything here is decoration: hidden from screen readers, never in the way of a tap, and still for people who ask
// their phone for less motion.
(() => {
  'use strict';
  let seq = 0;
  const uid = p => `fx${p}${++seq}`;
  const svg = (w, h, body, attrs = '') => `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true" focusable="false"${attrs ? ' ' + attrs : ''}>${body}</svg>`;
  const f1 = n => Math.round(n * 10) / 10;
  const starPts = (cx, cy, r1, r2, k = 5) => Array.from({ length: k * 2 }, (_, i) => {
    const a = (Math.PI / k) * i - Math.PI / 2, r = i % 2 ? r2 : r1;
    return `${f1(cx + r * Math.cos(a))},${f1(cy + r * Math.sin(a))}`;
  }).join(' ');
  const darken = (hex, k) => '#' + [1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
  const piece = (html, style, cls = '') => `<span class="fx-p${cls ? ' ' + cls : ''}" style="${style}">${html}</span>`;

  // ---------- small drawings ----------
  function bauble(color, len) {
    const g = uid('b'), cy = len + 21;
    return svg(40, cy + 17, `<defs><radialGradient id="${g}" cx="34%" cy="30%" r="78%"><stop offset="0" stop-color="#fff" stop-opacity=".9"/>
      <stop offset=".22" stop-color="${color}"/><stop offset="1" stop-color="${darken(color, 0.55)}"/></radialGradient></defs>
      <line x1="20" y1="0" x2="20" y2="${len}" stroke="rgba(255,255,255,.55)" stroke-width="1.2"/>
      <rect x="15.5" y="${len - 1}" width="9" height="6" rx="1.5" fill="#e7c25b"/>
      <circle cx="20" cy="${cy}" r="15" fill="url(#${g})"/>
      <path d="M6.5 ${cy + 3} Q20 ${cy + 10} 33.5 ${cy + 3}" stroke="#f6d77a" stroke-width="1.6" fill="none" opacity=".85"/>`);
  }
  function hangingStar(color, len, r = 11) {
    return svg(40, len + r * 2 + 4, `<line x1="20" y1="0" x2="20" y2="${len}" stroke="rgba(255,255,255,.55)" stroke-width="1.2"/>
      <polygon points="${starPts(20, len + r + 1, r, r * 0.45)}" fill="${color}"/>`);
  }
  function snowflake() {
    let arms = '';
    for (let i = 0; i < 6; i++) {
      arms += `<g transform="rotate(${i * 60} 50 50)"><line x1="50" y1="50" x2="50" y2="7"/><line x1="50" y1="21" x2="41" y2="13"/>
        <line x1="50" y1="21" x2="59" y2="13"/><line x1="50" y1="33" x2="43" y2="27"/><line x1="50" y1="33" x2="57" y2="27"/></g>`;
    }
    return svg(100, 100, `<g stroke="#fff" stroke-width="3.2" stroke-linecap="round">${arms}</g>`);
  }
  const snowDrift = () => svg(1600, 40, `<path d="M0 20 C120 6 220 26 360 16 S600 4 760 18 S1000 30 1160 14 S1440 6 1600 18 V40 H0Z" fill="#fff"/>
    <path d="M0 29 C160 20 300 34 480 27 S860 19 1040 28 S1380 33 1600 26 V40 H0Z" fill="#e3eefb"/>`, 'preserveAspectRatio="xMidYMax slice"');
  function burst(color, rays = 14) {
    let s = '';
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2, c = Math.cos(a), sn = Math.sin(a);
      s += `<line x1="${f1(50 + c * 13)}" y1="${f1(50 + sn * 13)}" x2="${f1(50 + c * 38)}" y2="${f1(50 + sn * 38)}"/><circle cx="${f1(50 + c * 43)}" cy="${f1(50 + sn * 43)}" r="2.4"/>`;
    }
    return svg(100, 100, `<g stroke="${color}" fill="${color}" stroke-width="2.2" stroke-linecap="round">${s}</g>`);
  }
  function sun() {
    const g = uid('s');
    let rays = '';
    for (let i = 0; i < 16; i++) rays += `<polygon points="50,4 46,20 54,20" transform="rotate(${i * 22.5} 50 50)"/>`;
    return `<span class="fx-sun">${svg(100, 100, `<g fill="#f59f00" opacity=".75">${rays}</g>`, 'class="fx-spin"')}
      ${svg(100, 100, `<defs><radialGradient id="${g}" cx="45%" cy="40%" r="65%"><stop offset="0" stop-color="#fff3bf"/><stop offset=".55" stop-color="#ffd43b"/>
      <stop offset="1" stop-color="#f59f00"/></radialGradient></defs><circle cx="50" cy="50" r="26" fill="url(#${g})"/>`)}</span>`;
  }
  function sugarcane(x1, y1, x2, y2) {
    let nodes = '';
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy), px = -dy / L * 5, py = dx / L * 5;
    for (let t = 0.12; t < 0.95; t += 0.13) {
      const x = x1 + dx * t, y = y1 + dy * t;
      nodes += `<line x1="${f1(x - px)}" y1="${f1(y - py)}" x2="${f1(x + px)}" y2="${f1(y + py)}"/>`;
    }
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#6b2a55" stroke-width="9" stroke-linecap="round"/>
      <line x1="${x1 - 2}" y1="${y1}" x2="${x2 - 2}" y2="${y2}" stroke="#9c4f84" stroke-width="2.5" stroke-linecap="round" opacity=".6"/>
      <g stroke="#d8b4cf" stroke-width="2" opacity=".85">${nodes}</g>
      <path d="M${x2} ${y2} q-22 -6 -34 10 M${x2} ${y2} q4 -20 22 -26 M${x2} ${y2} q16 -4 30 8 M${x2} ${y2} q-8 -18 -2 -30" stroke="#2f9e44" stroke-width="3.2" fill="none" stroke-linecap="round"/>`;
  }
  function pongalPot() {
    const g = uid('p');
    return svg(170, 200, `<defs><radialGradient id="${g}" cx="38%" cy="35%" r="75%"><stop offset="0" stop-color="#e2733a"/><stop offset=".6" stop-color="#b8471c"/>
      <stop offset="1" stop-color="#7f2d0e"/></radialGradient></defs>
      ${sugarcane(34, 198, 86, 18)}${sugarcane(140, 198, 92, 24)}
      <ellipse cx="85" cy="196" rx="56" ry="5" fill="#000" opacity=".12"/>
      <path d="M40 112 C28 140 34 178 85 192 C136 178 142 140 130 112 Z" fill="url(#${g})"/>
      <rect x="52" y="98" width="66" height="16" rx="5" fill="#a7441a"/>
      <ellipse cx="85" cy="98" rx="38" ry="7" fill="#c4561f"/>
      <path d="M48 140 q9 -8 18 0 t18 0 t18 0 t18 0 t18 0" stroke="#fff" stroke-width="2.2" fill="none" opacity=".9"/>
      <g fill="#fff" opacity=".9"><circle cx="57" cy="153" r="2"/><circle cx="71" cy="157" r="2"/><circle cx="85" cy="158" r="2"/><circle cx="99" cy="157" r="2"/><circle cx="113" cy="153" r="2"/></g>
      <path d="M52 106 q-14 10 -12 30 q10 -12 18 -24 Z M118 106 q14 10 12 30 q-10 -12 -18 -24 Z" fill="#2f9e44"/>
      <g fill="#fffdf5"><circle cx="64" cy="92" r="9"/><circle cx="78" cy="87" r="11"/><circle cx="94" cy="88" r="10"/><circle cx="107" cy="93" r="8"/>
      <path d="M58 96 q-6 10 -2 20 q5 -2 6 -10 Z M110 97 q7 9 3 19 q-5 -2 -6 -10 Z"/></g>
      <g class="fx-steam" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" opacity=".75">
      <path d="M72 74 q-8 -10 0 -20 t0 -20"/><path d="M92 72 q8 -10 0 -20 t0 -20"/></g>`);
  }
  // a band of kolam (rice flour patterns) on a red-oxide floor
  function kolamBand(floor = '#9c3d17', ink = '#fff7e6') {
    const p = uid('k');
    return svg(1600, 30, `<defs><pattern id="${p}" width="40" height="30" patternUnits="userSpaceOnUse">
      <g fill="none" stroke="${ink}" stroke-width="1.5"><ellipse cx="20" cy="9.5" rx="3.2" ry="5.5"/><ellipse cx="20" cy="20.5" rx="3.2" ry="5.5"/>
      <ellipse cx="14.5" cy="15" rx="5.5" ry="3.2"/><ellipse cx="25.5" cy="15" rx="5.5" ry="3.2"/></g>
      <g fill="${ink}"><circle cx="20" cy="15" r="1.6"/><circle cx="0" cy="15" r="1.6"/><circle cx="40" cy="15" r="1.6"/><circle cx="7" cy="5" r="1.1"/><circle cx="33" cy="25" r="1.1"/><circle cx="7" cy="25" r="1.1"/><circle cx="33" cy="5" r="1.1"/></g>
      </pattern></defs><rect width="1600" height="30" fill="${floor}"/><rect width="1600" height="30" fill="url(#${p})"/>`, 'preserveAspectRatio="xMidYMid slice"');
  }
  function chakra(color = '#0b3a8a') {
    let spokes = '';
    for (let i = 0; i < 24; i++) spokes += `<line x1="50" y1="50" x2="50" y2="8" transform="rotate(${i * 15} 50 50)"/>`;
    return svg(100, 100, `<g stroke="${color}" fill="none"><circle cx="50" cy="50" r="44" stroke-width="4"/><g stroke-width="1.6">${spokes}</g></g>
      <circle cx="50" cy="50" r="7" fill="${color}"/>`);
  }
  const tricolourBand = () => svg(1600, 48, `<path d="M0 18 C300 2 500 26 800 12 S1300 0 1600 14 V24 C1300 12 1100 32 800 24 S300 14 0 30Z" fill="#ff9933"/>
    <path d="M0 30 C300 14 500 36 800 24 S1300 12 1600 24 V34 C1300 24 1100 44 800 36 S300 26 0 40Z" fill="#fff"/>
    <path d="M0 40 C300 26 500 46 800 36 S1300 24 1600 34 V48 H0Z" fill="#138808"/>`, 'preserveAspectRatio="xMidYMax slice"');
  function crescent(color) {
    const m = uid('m');
    return svg(100, 100, `<defs><mask id="${m}"><rect width="100" height="100" fill="#fff"/><circle cx="63" cy="40" r="33" fill="#000"/></mask></defs>
      <circle cx="46" cy="50" r="38" fill="${color}" mask="url(#${m})"/><polygon points="${starPts(69, 50, 10, 4.2)}" fill="${color}"/>`);
  }
  function lantern(len, frame = '#e9c46a', glow = '#ffcf5c') {
    const g = uid('l'), y = len;
    return svg(44, y + 70, `<defs><radialGradient id="${g}" cx="50%" cy="55%" r="62%"><stop offset="0" stop-color="#fffbe6"/><stop offset=".5" stop-color="${glow}"/>
      <stop offset="1" stop-color="#b86e12"/></radialGradient></defs>
      <line x1="22" y1="0" x2="22" y2="${y}" stroke="${frame}" stroke-width="1.2" opacity=".85"/>
      <circle cx="22" cy="${y + 3}" r="3" fill="none" stroke="${frame}" stroke-width="1.6"/>
      <path d="M11 ${y + 17} Q22 ${y + 3} 33 ${y + 17} Z" fill="${frame}"/>
      <path class="fx-glow" d="M10 ${y + 19} H34 L38 ${y + 34} L34 ${y + 50} H10 L6 ${y + 34} Z" fill="url(#${g})" stroke="${frame}" stroke-width="2"/>
      <path d="M22 ${y + 19} V${y + 50} M7 ${y + 34} H37" stroke="${frame}" stroke-width="1.2" opacity=".8"/>
      <path d="M10 ${y + 52} H34 L26 ${y + 60} H18 Z" fill="${frame}"/><circle cx="22" cy="${y + 64}" r="2.6" fill="${frame}"/>`);
  }
  const eightStar = color => svg(100, 100, `<g fill="none" stroke="${color}" stroke-width="2.4"><rect x="22" y="22" width="56" height="56"/>
    <rect x="22" y="22" width="56" height="56" transform="rotate(45 50 50)"/><circle cx="50" cy="50" r="14"/></g>`);
  function flame(f, x, y, s = 1) {
    return `<g class="fx-flame"><path d="M${x} ${f1(y - 22 * s)} C${f1(x + 6 * s)} ${f1(y - 13 * s)} ${f1(x + 7 * s)} ${f1(y - 6 * s)} ${x} ${y}
      C${f1(x - 7 * s)} ${f1(y - 6 * s)} ${f1(x - 6 * s)} ${f1(y - 13 * s)} ${x} ${f1(y - 22 * s)}Z" fill="url(#${f})"/></g>`;
  }
  const flameGrad = f => `<radialGradient id="${f}" cx="50%" cy="72%" r="62%"><stop offset="0" stop-color="#fffbe6"/><stop offset=".45" stop-color="#ffd43b"/><stop offset="1" stop-color="#ff7a00"/></radialGradient>`;
  function diya(clay = '#c2562a') {
    const g = uid('d'), f = uid('f');
    return svg(60, 56, `<defs><linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${clay}"/><stop offset="1" stop-color="${darken(clay, 0.55)}"/></linearGradient>
      ${flameGrad(f)}</defs><circle class="fx-halo" cx="38" cy="20" r="17" fill="#ffd43b"/>${flame(f, 38, 30)}
      <path d="M4 31 C10 52 50 52 56 31 C48 35 41 34 38 32 C30 36 14 36 4 31Z" fill="url(#${g})"/>
      <ellipse cx="22" cy="32.5" rx="15" ry="2.8" fill="#4a1804" opacity=".6"/>
      <path d="M11 41 Q30 48 49 41" stroke="#ffd8a8" stroke-width="1.3" fill="none" opacity=".75"/>`);
  }
  // rows of small clay lamps (Karthigai Deepam)
  function lampRows() {
    const f = uid('f'), g = uid('g');
    const lamp = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><ellipse cx="0" cy="-12" rx="12" ry="12" fill="#ffd43b" class="fx-halo"/>
      ${flame(f, 0, -2)}<path d="M-16 0 C-13 13 13 13 16 0 C10 3 -10 3 -16 0Z" fill="url(#${g})"/><ellipse cx="0" cy="0" rx="15" ry="2.6" fill="#4a1804" opacity=".55"/></g>`;
    let s = '';
    for (let i = 0; i < 6; i++) s += lamp(40 + i * 44, 44, 0.8);
    for (let i = 0; i < 7; i++) s += lamp(18 + i * 44, 74, 1);
    return svg(320, 84, `<defs>${flameGrad(f)}<linearGradient id="${g}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c8693a"/><stop offset="1" stop-color="#6f2a0c"/></linearGradient></defs>${s}`);
  }
  function kuthuVilakku() {
    const g = uid('k'), f = uid('f');
    return svg(90, 172, `<defs><linearGradient id="${g}" x1="0" x2="1"><stop offset="0" stop-color="#9c6b12"/><stop offset=".45" stop-color="#f7d774"/><stop offset="1" stop-color="#a8791a"/></linearGradient>${flameGrad(f)}</defs>
      <circle class="fx-halo" cx="45" cy="34" r="40" fill="#ffd43b"/>
      ${flame(f, 14, 50, 0.8)}${flame(f, 45, 46, 0.9)}${flame(f, 76, 50, 0.8)}
      <path d="M45 8 C52 16 52 24 45 28 C38 24 38 16 45 8Z" fill="url(#${g})"/><rect x="43" y="27" width="4" height="22" fill="url(#${g})"/>
      <path d="M6 50 Q45 76 84 50 Q72 60 45 61 Q18 60 6 50Z" fill="url(#${g})"/><ellipse cx="45" cy="51" rx="38" ry="5" fill="#b08419"/>
      <rect x="40" y="60" width="10" height="82" fill="url(#${g})"/><ellipse cx="45" cy="84" rx="9" ry="6" fill="url(#${g})"/><ellipse cx="45" cy="114" rx="8" ry="5" fill="url(#${g})"/>
      <path d="M22 158 C28 146 36 142 40 140 H50 C54 142 62 146 68 158 Z" fill="url(#${g})"/><ellipse cx="45" cy="159" rx="30" ry="7" fill="#a8791a"/>`);
  }
  function modakPlate() {
    const g = uid('m');
    const modak = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s})"><path d="M0 -30 C7 -17 20 -8 18 6 C16 17 -16 17 -18 6 C-20 -8 -7 -17 0 -30Z" fill="url(#${g})" stroke="#b9791a" stroke-width="1"/>
      <path d="M0 -28 C-2 -14 -9 -2 -12 12 M0 -28 C0 -12 0 0 0 15 M0 -28 C2 -14 9 -2 12 12" stroke="#b9791a" stroke-width="1.2" fill="none" opacity=".8"/></g>`;
    return svg(170, 110, `<defs><radialGradient id="${g}" cx="38%" cy="30%" r="75%"><stop offset="0" stop-color="#fff4d1"/><stop offset=".55" stop-color="#f6cf7a"/><stop offset="1" stop-color="#d99a2b"/></radialGradient></defs>
      <ellipse cx="85" cy="92" rx="82" ry="15" fill="#2b8a3e"/><ellipse cx="85" cy="90" rx="76" ry="11" fill="#40c057"/>
      <path d="M8 92 H162" stroke="#2b8a3e" stroke-width="1.5"/>
      ${modak(52, 76, 1)}${modak(118, 76, 1)}${modak(85, 70, 1.15)}`);
  }
  // three plates heaped with colour powder (Holi)
  function gulalBowls() {
    const bowl = (x, y, c, s = 1) => `<g transform="translate(${x} ${y}) scale(${s})">
      <path d="M-30 0 C-24 -30 -8 -40 0 -40 C8 -40 24 -30 30 0Z" fill="${c}"/><path d="M-18 -16 C-12 -28 -4 -33 2 -34" stroke="#fff" stroke-width="2.4" fill="none" opacity=".35" stroke-linecap="round"/>
      <ellipse cx="0" cy="1" rx="36" ry="8.5" fill="#d9a441"/><ellipse cx="0" cy="-1" rx="32" ry="5.5" fill="#f2c86b"/><path d="M-32 -1 C-20 -5 20 -5 32 -1" stroke="${c}" stroke-width="4" fill="none"/></g>`;
    const specks = [['#ff4d8d', 20, 112], ['#ffc93c', 104, 116], ['#22b8cf', 196, 112], ['#ff4d8d', 70, 118], ['#40c057', 150, 119], ['#845ef7', 186, 120]]
      .map(([c, x, y]) => `<circle cx="${x}" cy="${y}" r="2.2" fill="${c}" opacity=".8"/>`).join('');
    return svg(220, 124, `${bowl(52, 104, '#ff4d8d', 0.9)}${bowl(168, 104, '#22b8cf', 0.9)}${bowl(110, 112, '#ffc93c')}${specks}`);
  }
  function konna(len = 16) {
    let s = '';
    for (let i = 0; i < 11; i++) {
      const y = len + i * 6.2, sp = 10 - i * 0.7;
      s += `<circle cx="${f1(20 - sp * 0.5 + (i % 2) * sp)}" cy="${f1(y)}" r="${f1(4.2 - i * 0.22)}"/>`;
    }
    return svg(40, len + 80, `<path d="M20 0 V${len + 70}" stroke="#5c7f2a" stroke-width="1.6"/><g fill="#ffd43b" stroke="#f59f00" stroke-width=".8">${s}</g>`);
  }
  function eggsNest() {
    const egg = (x, y, c, deco, r = 0) => `<g transform="translate(${x} ${y}) rotate(${r})"><ellipse rx="17" ry="22" fill="${c}"/>${deco}</g>`;
    const zig = '<path d="M-16 -2 l5 -5 5 5 5 -5 5 5 5 -5 5 5" stroke="#fff" stroke-width="2.2" fill="none"/>';
    const dots = '<g fill="#fff"><circle cx="-6" cy="-8" r="2.4"/><circle cx="6" cy="-4" r="2.4"/><circle cx="-4" cy="6" r="2.4"/><circle cx="7" cy="10" r="2"/></g>';
    const band = '<path d="M-17 2 Q0 9 17 2 M-16 9 Q0 16 16 9" stroke="#fff" stroke-width="2" fill="none"/>';
    return svg(150, 100, `${egg(48, 52, '#b197fc', zig, -10)}${egg(102, 50, '#ffa8a8', dots, 12)}${egg(75, 46, '#8ce99a', band)}
      <path d="M14 66 Q75 108 136 66 Q120 92 75 94 Q30 92 14 66Z" fill="#a0703a"/>
      <g stroke="#7a4f22" stroke-width="1.6" fill="none"><path d="M18 70 Q75 100 132 70"/><path d="M24 78 Q75 102 126 78"/><path d="M34 86 Q75 104 116 86"/></g>`);
  }
  function sprig(colors = ['#fff', '#ffd6e7']) {
    const flower = (x, y, c) => `<g transform="translate(${x} ${y})">${[0, 72, 144, 216, 288].map(a => `<ellipse cx="0" cy="-6" rx="3.6" ry="6" fill="${c}" transform="rotate(${a})"/>`).join('')}<circle r="2.6" fill="#fcc419"/></g>`;
    return svg(60, 110, `<path d="M30 0 C26 30 34 60 28 108" stroke="#5c940d" stroke-width="2" fill="none"/>
      <path d="M29 46 q-14 -4 -20 6 q12 2 20 -6 M30 70 q14 -6 22 4 q-12 4 -22 -4" fill="#74b816"/>
      ${flower(30, 22, colors[0])}${flower(16, 58, colors[1])}${flower(44, 84, colors[0])}`);
  }
  function petalsRing(n, r, rx, ry, color) {
    let s = '';
    for (let i = 0; i < n; i++) s += `<ellipse cx="100" cy="${100 - r}" rx="${rx}" ry="${ry}" fill="${color}" transform="rotate(${f1((360 / n) * i)} 100 100)"/>`;
    return s;
  }
  const pookalam = () => svg(200, 200, `<circle cx="100" cy="100" r="98" fill="#2b8a3e"/>${petalsRing(30, 80, 7, 16, '#ff922b')}
    <circle cx="100" cy="100" r="66" fill="#fff4e6"/>${petalsRing(24, 56, 6, 12, '#fcc419')}<circle cx="100" cy="100" r="44" fill="#c92a2a"/>
    ${petalsRing(16, 32, 5, 10, '#fff')}<circle cx="100" cy="100" r="18" fill="#fd7e14"/><circle cx="100" cy="100" r="8" fill="#ffe066"/>`);
  const rangoli = () => svg(200, 200, `${petalsRing(24, 82, 7, 15, '#f783ac')}${petalsRing(18, 60, 7, 13, '#ffd43b')}${petalsRing(12, 38, 7, 12, '#63e6be')}
    ${petalsRing(8, 18, 6, 10, '#b197fc')}<circle cx="100" cy="100" r="6" fill="#fff"/>`);
  const kasavuBand = () => svg(1600, 22, `<rect width="1600" height="22" fill="#fffaf0"/><rect y="9" width="1600" height="13" fill="#d4a72c"/>
    <rect y="6" width="1600" height="2.4" fill="#8b1e1e"/><rect y="13" width="1600" height="1.4" fill="#f8e08e"/>`, 'preserveAspectRatio="xMidYMax slice"');
  const yearText = (y, color) => svg(300, 110, `<text x="150" y="92" text-anchor="middle" font-family="Poppins, sans-serif" font-weight="800" font-size="104"
    fill="none" stroke="${color}" stroke-width="2.4">${y}</text>`);

  // ---------- strings of decorations (top of the page, and across the top of some banners) ----------
  function garlandUnit(kind, i, colors) {
    const c = colors[i % colors.length];
    switch (kind) {
      case 'lights':
        return { w: 34, html: svg(34, 28, `<path d="M0 3 Q17 12 34 3" stroke="#1f4d2c" stroke-width="1.3" fill="none"/>
          <circle class="fx-bulb-glow" cx="17" cy="16" r="8.5" fill="${c}" opacity=".35"/><rect x="14.6" y="6.6" width="4.8" height="4.4" rx="1" fill="#24402c"/>
          <ellipse cx="17" cy="16" rx="3.7" ry="5.2" fill="${c}"/><ellipse cx="15.8" cy="14" rx="1.1" ry="1.8" fill="#fff" opacity=".7"/>`) };
      case 'thoranam': {
        if (i % 4 === 3) {
          return { w: 22, html: svg(22, 36, `<line x1="0" y1="2" x2="22" y2="2" stroke="#7a5a1e" stroke-width="1.4"/><line x1="11" y1="2" x2="11" y2="24" stroke="#7a5a1e" stroke-width="1"/>
            <circle cx="11" cy="9" r="5.2" fill="#ff922b"/><circle cx="11" cy="19" r="5" fill="#fcc419"/>
            <circle cx="11" cy="9" r="5.2" fill="none" stroke="#e8590c" stroke-width=".9" stroke-dasharray="1.6 1.2"/><circle cx="11" cy="19" r="5" fill="none" stroke="#f59f00" stroke-width=".9" stroke-dasharray="1.6 1.2"/>`) };
        }
        return { w: 22, html: svg(22, 36, `<line x1="0" y1="2" x2="22" y2="2" stroke="#7a5a1e" stroke-width="1.4"/>
          <path class="fx-leaf" d="M11 2 C18 10 18 24 11 33 C4 24 4 10 11 2Z" fill="${i % 2 ? '#2f9e44' : '#40c057'}"/><path d="M11 4 V31" stroke="#d3f9d8" stroke-width=".8" opacity=".8"/>`) };
      }
      case 'marigold': {
        let balls = '';
        for (let k = 1; k < 10; k++) {
          const t = k / 10, x = 56 * t, y = 4 + 64 * t * (1 - t) * 0.42;
          balls += `<circle cx="${f1(x)}" cy="${f1(y)}" r="4.3" fill="${k % 2 ? '#ff922b' : '#fcc419'}"/>`;
        }
        return { w: 56, html: svg(56, 30, `<path d="M0 4 Q28 18 56 4" stroke="#8a5a14" stroke-width="1" fill="none"/>${balls}
          <path d="M28 12 C32 16 32 23 28 28 C24 23 24 16 28 12Z" fill="#2f9e44"/>`) };
      }
      case 'bunting':
        return { w: 26, html: svg(26, 26, `<line x1="0" y1="2" x2="26" y2="2" stroke="rgba(0,0,0,.35)" stroke-width="1"/>
          <path class="fx-flag" d="M2 2 H24 L13 21 Z" fill="${c}" stroke="rgba(0,0,0,.08)" stroke-width=".8"/>`) };
      case 'stars': {
        const len = [6, 13, 9, 15][i % 4];
        if (colors.moon && i % 3 === 1) {
          const m = uid('m');
          return { w: 30, html: svg(30, 38, `<line x1="15" y1="0" x2="15" y2="${len}" stroke="${c}" stroke-width=".9" opacity=".8"/><defs><mask id="${m}"><rect width="30" height="38" fill="#fff"/>
            <circle cx="19" cy="${len + 7}" r="6.5" fill="#000"/></mask></defs><circle cx="15" cy="${len + 9}" r="7.5" fill="${c}" mask="url(#${m})"/>`) };
        }
        return { w: 30, html: svg(30, 38, `<line x1="15" y1="0" x2="15" y2="${len}" stroke="${c}" stroke-width=".9" opacity=".8"/>
          <polygon class="fx-twinkle" points="${starPts(15, len + 8, 7, 3)}" fill="${c}"/>`) };
      }
      default: return { w: 30, html: '' };
    }
  }
  function garland(kind, colors, width = 1800) {
    let html = '', x = 0, i = 0;
    while (x < width) {
      const u = garlandUnit(kind, i, colors);
      html += `<span class="fx-gu" style="--i:${i};width:${u.w}px">${u.html}</span>`;
      x += u.w; i += 1;
    }
    return html;
  }

  // ---------- each festival's look ----------
  // pal: banner colours. a/b: background, ink: text, sub: smaller text, kick/cta: [background, text], accent: highlight.
  // deep: the "specials" block. garland/sky: the decorations at the top of the page. art(): the banner's drawings.
  const LIGHT = ['#e8384f', '#f4c430', '#36b37e', '#fff4d6', '#4dabf7'];
  const THEMES = {
    christmas: {
      pal: { a: '#0b4a2d', b: '#15703f', ink: '#fff', sub: '#d3f2df', kick: ['#d62839', '#fff'], cta: ['#fff', '#0b5a33'], accent: '#f4c95d', deep: ['#0b4a2d', '#167a43'] },
      garland: ['lights', LIGHT], sky: 'snow', hat: true, accentWord: true,
      sub: 'Fresh fruit, cakes and party snacks at your door.',
      store: { kicker: 'Christmas specials', title: 'The Christmas Table', sub: 'Cakes, fresh fruit and party snacks', cats: ['biscuits', 'fruits', 'munchies', 'drinks', 'sweets', 'dairy'] },
      tabs: ['fruits', 'biscuits'],
      art: () => ({
        top: [hangingStar('#f4c95d', 14), bauble('#d62839', 44), bauble('#f4c95d', 22), bauble('#e8384f', 62)].map(h => piece(h, '', 'fx-swing')).join(''),
        back: piece(snowflake(), 'left:47%;top:7%;width:12%;opacity:.13', 'fx-spin-slow') + piece(snowflake(), 'left:4%;bottom:6%;width:7%;opacity:.09', 'fx-spin-slow')
          + piece(snowflake(), 'right:46%;bottom:30%;width:6%;opacity:.1', 'fx-spin-slow'),
        floor: snowDrift(), pics: 3,
      }),
    },
    'new-year': {
      pal: { a: '#0d1b3e', b: '#22357a', ink: '#fff', sub: '#d5defa', kick: ['#f5c84c', '#1a1a2e'], cta: ['#f5c84c', '#1a1a2e'], accent: '#f5c84c', deep: ['#0d1b3e', '#2b3f8c'] },
      garland: ['stars', ['#f5c84c', '#e9ecef', '#ffd8a8']], sky: 'confetti', year: true,
      sub: 'Start the year fresh: fruit, vegetables and party snacks.',
      store: { kicker: 'New Year party', title: 'Party Starters', sub: 'Snacks, cold drinks and fresh fruit', cats: ['munchies', 'drinks', 'fruits', 'icecream', 'biscuits', 'sweets'] },
      tabs: ['munchies', 'fruits'],
      art: s => ({
        top: piece(burst('#f5c84c'), 'width:46%;margin-top:6%', 'fx-burst') + piece(burst('#ff8fa3', 12), 'width:30%;margin-top:30%', 'fx-burst d2')
          + piece(burst('#dfe7fd', 10), 'width:24%;margin-top:2%', 'fx-burst d3'),
        back: piece(yearText(s.year, '#f5c84c'), 'right:2%;top:30%;width:52%;opacity:.14'),
        pics: 3,
      }),
    },
    pongal: {
      pal: { a: '#fff6d8', b: '#ffd970', ink: '#5a2a0a', sub: '#6e3d12', kick: ['#b8471c', '#fff'], cta: ['#2b7a2f', '#fff'], accent: '#b8471c', deep: ['#8a2f0e', '#c2410c'] },
      garland: ['thoranam', []], sky: null,
      sub: 'Rice, jaggery, ghee and fresh vegetables for Pongal.',
      store: { kicker: 'Pongal specials', title: 'For the Pongal Pot', sub: 'Rice, jaggery, ghee and fresh vegetables', cats: ['staples', 'veg', 'dairy', 'masala', 'pooja', 'fruits'] },
      tabs: ['staples', 'veg'],
      art: () => ({ corner: sun(), side: pongalPot(), floor: kolamBand(), pics: 2 }),
    },
    'republic-day': {
      pal: { a: '#ffffff', b: '#eef3ff', ink: '#0b2a5b', sub: '#33476b', kick: ['#0b2a5b', '#fff'], cta: ['#138808', '#fff'], accent: '#ff9933', deep: ['#0b2a5b', '#1e429f'] },
      garland: ['bunting', ['#ff9933', '#ffffff', '#138808']], sky: 'petals', petals: ['#ff9933', '#ffffff', '#138808'],
      sub: 'Fresh fruit and vegetables from stores near you.',
      store: { kicker: 'Celebrate together', title: 'Sweets & Snacks', sub: 'Sweets, snacks and fresh fruit', cats: ['sweets', 'munchies', 'fruits', 'drinks', 'biscuits', 'icecream'] },
      tabs: ['sweets', 'fruits'],
      art: () => ({ back: piece(chakra(), 'right:-6%;top:-14%;width:40%;opacity:.12', 'fx-spin-slow'), floor: tricolourBand(), pics: 3 }),
    },
    ramzan: {
      pal: { a: '#0a3d31', b: '#0f6049', ink: '#fff', sub: '#d4efe5', kick: ['#e9c46a', '#0a3d31'], cta: ['#e9c46a', '#0a3d31'], accent: '#e9c46a', deep: ['#0a3d31', '#127158'] },
      garland: ['stars', Object.assign(['#e9c46a', '#f8f1d8'], { moon: true })], sky: 'sparkle',
      sub: 'Fresh fruit, dry fruits and sweets for your Eid table.',
      store: { kicker: 'Eid specials', title: 'The Eid Table', sub: 'Fresh fruit, dry fruits and sweets', cats: ['fruits', 'masala', 'sweets', 'staples', 'dairy', 'drinks'] },
      tabs: ['fruits', 'sweets'],
      art: () => ({
        top: piece(lantern(30), '', 'fx-swing') + piece(crescent('#e9c46a'), 'width:38%;margin-top:8%', 'fx-moon') + piece(lantern(58), '', 'fx-swing d2'),
        back: piece(eightStar('#e9c46a'), 'left:44%;bottom:10%;width:10%;opacity:.14') + piece(eightStar('#e9c46a'), 'right:3%;bottom:44%;width:7%;opacity:.12'),
        pics: 3,
      }),
    },
    holi: {
      pal: { a: '#ffffff', b: '#fff4fa', ink: '#5b1f8a', sub: '#5f3b78', kick: ['#e64980', '#fff'], cta: ['#7048e8', '#fff'], accent: '#e64980', deep: ['#6741d9', '#d6336c'] },
      garland: ['bunting', ['#ff4d8d', '#ffc93c', '#22b8cf', '#40c057', '#845ef7']], sky: 'puff',
      sub: 'Sweets, snacks and cold drinks for the celebrations.',
      store: { kicker: 'Holi party', title: 'Colours & Sweets', sub: 'Sweets, snacks and cold drinks', cats: ['sweets', 'munchies', 'drinks', 'icecream', 'biscuits', 'fruits'] },
      tabs: ['sweets', 'munchies'],
      art: () => ({
        back: ['#ff4d8d:right:-8%;top:-14%;width:42%', '#ffc93c:right:22%;top:-20%;width:30%', '#22b8cf:left:40%;bottom:-24%;width:34%',
          '#845ef7:right:-10%;bottom:-18%;width:36%', '#40c057:left:-10%;top:-26%;width:26%']
          .map(x => { const [c, ...st] = x.split(':'); return `<span class="fx-blob" style="--c:${c};${st.join(':')}"></span>`; }).join(''),
        side: gulalBowls(), pics: 2,
      }),
    },
    easter: {
      pal: { a: '#f4eeff', b: '#e3f7ec', ink: '#4b2a7a', sub: '#5a4a72', kick: ['#7048e8', '#fff'], cta: ['#2b8a3e', '#fff'], accent: '#7048e8', deep: ['#6741d9', '#9775fa'] },
      garland: ['bunting', ['#b197fc', '#ffa8a8', '#8ce99a', '#ffe066', '#74c0fc']], sky: 'petals', petals: ['#ffd6e7', '#e5dbff', '#d3f9d8', '#fff3bf'],
      sub: 'Eggs, cakes and fresh fruit for your Easter table.',
      store: { kicker: 'Easter specials', title: 'The Easter Table', sub: 'Eggs, cakes and fresh fruit', cats: ['dairy', 'biscuits', 'fruits', 'sweets', 'munchies', 'drinks'] },
      tabs: ['dairy', 'biscuits'],
      art: () => ({ top: piece(sprig(), 'width:26%', 'fx-swing') + piece(sprig(['#ffd6e7', '#fff']), 'width:22%', 'fx-swing d2'), side: eggsNest(), pics: 2 }),
    },
    'tamil-new-year': {
      pal: { a: '#f3fbe4', b: '#fff0bf', ink: '#1f5122', sub: '#3c5a2a', kick: ['#2b8a3e', '#fff'], cta: ['#e8590c', '#fff'], accent: '#e8590c', deep: ['#1f6f34', '#5c940d'] },
      garland: ['marigold', []], crown: 'thoranam', sky: 'petals', petals: ['#ffd43b', '#fcc419', '#fff3bf'],
      sub: 'Mangoes, jaggery and fresh vegetables for the feast.',
      store: { kicker: 'Puthandu & Vishu', title: 'New Year Feast', sub: 'Mangoes, jaggery and fresh vegetables', cats: ['fruits', 'veg', 'staples', 'pooja', 'sweets', 'dairy'] },
      tabs: ['fruits', 'veg'],
      art: () => ({ top: piece(konna(10), 'width:20%', 'fx-swing') + piece(konna(30), 'width:20%', 'fx-swing d2') + piece(konna(4), 'width:18%', 'fx-swing d3'),
        floor: kolamBand('#7a3c14'), pics: 3 }),
    },
    bakrid: null, // filled in below (same look as Ramzan, its own words)
    'independence-day': null,
    vinayagar: {
      pal: { a: '#fff4e2', b: '#ffd6a0', ink: '#6b1a00', sub: '#6e3410', kick: ['#a61e00', '#fff'], cta: ['#a61e00', '#fff'], accent: '#e8590c', deep: ['#8a2c0a', '#d9480f'] },
      garland: ['thoranam', []], crown: 'marigold', sky: 'petals', petals: ['#ff922b', '#fcc419', '#ffa94d'],
      sub: 'Rice flour, jaggery and pooja needs for kozhukattai.',
      store: { kicker: 'Chathurthi specials', title: 'Pooja & Kozhukattai', sub: 'Pooja needs, rice flour and jaggery', cats: ['pooja', 'staples', 'fruits', 'sweets', 'dairy', 'veg'] },
      tabs: ['pooja', 'staples'],
      art: () => ({ side: modakPlate(), pics: 2 }),
    },
    onam: {
      pal: { a: '#fffaf0', b: '#ffefcc', ink: '#1e4d1f', sub: '#3d5331', kick: ['#1e6b2e', '#fff'], cta: ['#8b1e1e', '#fff'], accent: '#b8860b', deep: ['#1e5e2c', '#2b8a3e'] },
      garland: ['thoranam', []], sky: 'petals', petals: ['#fcc419', '#ff922b', '#ffffff', '#ffd43b'],
      sub: 'Fresh vegetables, bananas and payasam needs for the sadya.',
      store: { kicker: 'Onam specials', title: 'The Onam Sadya', sub: 'Vegetables, bananas and payasam essentials', cats: ['veg', 'fruits', 'staples', 'dairy', 'masala', 'sweets'] },
      tabs: ['veg', 'fruits'],
      art: () => ({ back: piece(pookalam(), 'right:-12%;top:-22%;width:46%', 'fx-spin-slow'), floor: kasavuBand(), pics: 3 }),
    },
    navaratri: {
      pal: { a: '#4a0e3a', b: '#86215f', ink: '#fff', sub: '#f7d9ea', kick: ['#f2c14e', '#4a0e3a'], cta: ['#f2c14e', '#4a0e3a'], accent: '#f2c14e', deep: ['#4a0e3a', '#8e2463'] },
      garland: ['thoranam', []], crown: 'marigold', sky: 'sparkle',
      sub: 'Pooja needs, chana for sundal, and sweets for your golu.',
      store: { kicker: 'Golu & pooja', title: 'Navaratri Pooja', sub: 'Pooja needs, sundal and sweets', cats: ['pooja', 'staples', 'sweets', 'fruits', 'dairy', 'munchies'] },
      tabs: ['pooja', 'sweets'],
      art: () => ({ side: kuthuVilakku(), pics: 2 }),
    },
    deepavali: {
      pal: { a: '#1b1446', b: '#3a2382', ink: '#fff', sub: '#e4ddff', kick: ['#ffc94d', '#241a5c'], cta: ['#ffc94d', '#241a5c'], accent: '#ffc94d', deep: ['#1b1446', '#4527a0'] },
      garland: ['lights', ['#ffd43b', '#ff922b', '#fff3bf', '#ffa94d']], crown: 'marigold', sky: 'sparkle',
      sub: 'Sweets, savouries, fresh fruit and pooja needs.',
      store: { kicker: 'Deepavali specials', title: 'Sweets & Savouries', sub: 'Sweets, snacks and pooja needs', cats: ['sweets', 'munchies', 'pooja', 'fruits', 'drinks', 'dairy'] },
      tabs: ['sweets', 'pooja'],
      art: () => ({
        back: piece(rangoli(), 'right:-10%;top:-22%;width:44%;opacity:.28', 'fx-spin-slow'),
        objects: [diya(), diya('#b84a22'), diya(), diya('#b84a22'), diya()].map((d, i) => piece(d, '', `fx-diya d${i}`)).join(''),
        pics: 3,
      }),
    },
    karthigai: {
      pal: { a: '#3d0f05', b: '#9a3412', ink: '#fff', sub: '#ffe3cc', kick: ['#ffcf66', '#5a1a08'], cta: ['#ffcf66', '#5a1a08'], accent: '#ffcf66', deep: ['#5a1606', '#b8410e'] },
      garland: ['marigold', []], sky: 'sparkle',
      sub: 'Ghee, oil and pooja needs for the lamps.',
      store: { kicker: 'Karthigai Deepam', title: 'Light the Lamps', sub: 'Ghee, oil and pooja needs', cats: ['pooja', 'dairy', 'staples', 'sweets', 'fruits', 'veg'] },
      tabs: ['pooja', 'dairy'],
      art: () => ({ objects: piece(lampRows(), 'width:100%'), pics: 2 }),
    },
  };
  THEMES.bakrid = { ...THEMES.ramzan, sub: 'Rice, spices and fresh vegetables for your Bakrid feast.',
    store: { kicker: 'Bakrid specials', title: 'The Bakrid Feast', sub: 'Rice, spices and fresh vegetables', cats: ['staples', 'masala', 'veg', 'dairy', 'fruits', 'sweets'] }, tabs: ['staples', 'veg'] };
  THEMES['independence-day'] = { ...THEMES['republic-day'] };

  // ---------- the decorations at the top of the page ----------
  const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  function skyHtml(kind, t) {
    if (!kind || reduceMotion()) return '';
    const rnd = (a, b) => a + Math.random() * (b - a);
    const small = window.innerWidth < 640;
    const n = (small ? { snow: 12, confetti: 10, petals: 7, sparkle: 9, puff: 4 } : { snow: 22, confetti: 16, petals: 12, sparkle: 14, puff: 7 })[kind] || 0;
    const conf = ['#f5c84c', '#e9ecef', '#ff8fa3', '#63e6be', '#74c0fc'];
    let html = '';
    for (let i = 0; i < n; i++) {
      const left = rnd(0, 100).toFixed(1), dur = rnd(9, 17).toFixed(1), delay = (-rnd(0, 17)).toFixed(1), dx = rnd(-40, 40).toFixed(0);
      if (kind === 'snow') {
        const s = rnd(3, 7.5).toFixed(1);
        html += `<i class="fx-snow" style="left:${left}%;width:${s}px;height:${s}px;opacity:${rnd(0.55, 0.95).toFixed(2)};--dx:${dx}px;animation-duration:${dur}s;animation-delay:${delay}s"></i>`;
      } else if (kind === 'confetti') {
        html += `<i class="fx-conf" style="left:${left}%;background:${conf[i % conf.length]};--dx:${dx}px;--rot:${rnd(360, 900).toFixed(0)}deg;animation-duration:${rnd(8, 13).toFixed(1)}s;animation-delay:${delay}s"></i>`;
      } else if (kind === 'petals') {
        const c = (t.petals || ['#ffd43b'])[i % (t.petals || ['#ffd43b']).length];
        html += `<i class="fx-petal" style="left:${left}%;background:${c};--dx:${dx}px;--rot:${rnd(180, 540).toFixed(0)}deg;animation-duration:${rnd(11, 18).toFixed(1)}s;animation-delay:${delay}s"></i>`;
      } else if (kind === 'sparkle') {
        html += `<i class="fx-spark" style="left:${left}%;top:${rnd(4, 60).toFixed(1)}%;--s:${rnd(0.6, 1.3).toFixed(2)};animation-duration:${rnd(2.4, 4.2).toFixed(1)}s;animation-delay:${(-rnd(0, 4)).toFixed(1)}s"></i>`;
      } else if (kind === 'puff') {
        const c = ['#ff4d8d', '#ffc93c', '#22b8cf', '#40c057', '#845ef7'][i % 5];
        html += `<i class="fx-puff" style="left:${left}%;top:${rnd(0, 45).toFixed(1)}%;--c:${c};animation-duration:${rnd(6, 10).toFixed(1)}s;animation-delay:${(-rnd(0, 10)).toFixed(1)}s"></i>`;
      }
    }
    return html;
  }
  const santaHat = () => svg(40, 36, `<path d="M6 28 C8 14 18 4 30 6 C36 8 38 14 36 20 C32 14 26 14 22 18 C18 22 16 26 16 28 Z" fill="#d62839"/>
    <rect x="3" y="25" width="26" height="8" rx="4" fill="#fff"/><circle cx="36" cy="22" r="4.2" fill="#fff"/>`);

  let current = null;
  let onScroll = null;
  /** Dress the page up for a festival, or take the decorations down (season = null). */
  function apply(season) {
    const id = season && THEMES[season.id] ? season.id : null;
    const root = document.documentElement;
    if (id === current) return;
    current = id;
    document.querySelectorAll('.fx-garland, .fx-sky, .fx-hat').forEach(el => el.remove());
    if (onScroll) { window.removeEventListener('scroll', onScroll); onScroll = null; }
    if (!id) { delete root.dataset.season; return; }
    const t = THEMES[id];
    root.dataset.season = id;
    const hdr = document.getElementById('hdr');
    if (hdr && t.garland) {
      const g = document.createElement('div');
      g.className = `fx-garland fx-k-${t.garland[0]}`;
      g.setAttribute('aria-hidden', 'true');
      g.innerHTML = garland(t.garland[0], t.garland[1]);
      hdr.prepend(g);
    }
    const sky = skyHtml(t.sky, t);
    if (sky) {
      const s = document.createElement('div');
      s.className = `fx-sky fx-sky-${t.sky}`;
      s.setAttribute('aria-hidden', 'true');
      s.innerHTML = sky;
      document.body.appendChild(s);
      // the snow (or petals...) is for the top of the page: it fades out once the customer scrolls into the products
      onScroll = () => s.classList.toggle('away', window.scrollY > 260);
      window.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
    }
    const mark = document.querySelector('#logo .logo-mark');
    if (t.hat && mark) {
      const h = document.createElement('span');
      h.className = 'fx-hat';
      h.setAttribute('aria-hidden', 'true');
      h.innerHTML = santaHat();
      mark.after(h);
    }
  }

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** The words of the greeting, with the last word picked out in the festival's highlight colour where it suits. */
  function titleHtml(season, t) {
    const words = esc(season.title).split(' ');
    if (t.year) return `${words.join(' ')} <em>${esc(season.year)}</em>`;
    if (t.accentWord && words.length > 1) return `${words.slice(0, -1).join(' ')} <em>${words[words.length - 1]}</em>`;
    return words.join(' ');
  }
  function palStyle(p) {
    return `--fa:${p.a};--fb:${p.b};--fink:${p.ink};--fsub:${p.sub};--fkick:${p.kick[0]};--fkick-ink:${p.kick[1]};--fcta:${p.cta[0]};--fcta-ink:${p.cta[1]};--facc:${p.accent}`;
  }

  /**
   * The home banner for the festival. ctx: kicker (the delivery time), tab (where the banner leads), pics (photos of
   * fresh produce), cta, offer ({ big, sub, small } when the admin's festival offer is on: the banner shows the offer).
   */
  function banner(season, ctx) {
    const t = THEMES[season.id];
    if (!t) return '';
    const art = t.art(season);
    const crown = t.crown ? `<span class="ss-crown fx-k-${t.crown}" aria-hidden="true">${garland(t.crown, t.garland[1] || [], 1500)}</span>` : '';
    const pics = (ctx.pics || []).slice(0, art.pics || 3);
    const o = ctx.offer;
    const local = !o && season.local ? `<span class="ss-local" lang="${esc(season.lang || 'ta')}">${esc(season.local)}</span>` : '';
    const len = String(o ? o.big || '' : season.title).length;
    const size = len > 20 ? ' t-l' : len > 15 ? ' t-m' : '';
    return `<button type="button" class="banner banner-season ss-${esc(season.id)}${t.crown ? ' has-crown' : ''}${art.side ? ' has-side' : ''}${size}" ${ctx.tabAttr}
      style="${palStyle(t.pal)}" aria-label="${esc(o ? `${season.title}: ${o.big}` : season.title)}">
      ${art.back ? `<span class="ss-back" aria-hidden="true">${art.back}</span>` : ''}
      ${art.corner ? `<span class="ss-corner" aria-hidden="true">${art.corner}</span>` : ''}
      ${art.top ? `<span class="ss-top" aria-hidden="true">${art.top}</span>` : ''}
      ${crown}
      <span class="banner-kicker">${esc(o ? o.name || season.title : ctx.kicker)}</span>
      <span class="banner-big">${o ? esc(o.big) : titleHtml(season, t)}</span>
      ${local}
      <span class="banner-sub">${esc(o ? o.sub : t.sub)}</span>
      ${o?.small ? `<small>${esc(o.small)}</small>` : ''}
      <span class="banner-cta">${esc(ctx.cta || 'Shop now')}<svg class="ic ic-xs" aria-hidden="true"><use href="#i-chevron-right"/></svg></span>
      <span class="banner-pics n${pics.length}" aria-hidden="true">${pics.map(src => `<img src="${esc(src)}" alt="" decoding="async">`).join('')}</span>
      ${art.side ? `<span class="ss-side" aria-hidden="true" style="aspect-ratio:${ratioOf(art.side)}">${art.side}</span>` : ''}
      ${art.objects ? `<span class="ss-objects" aria-hidden="true">${art.objects}</span>` : ''}
      ${art.floor ? `<span class="ss-floor" aria-hidden="true">${art.floor}</span>` : ''}
    </button>`;
  }

  function ratioOf(html) {
    const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(html);
    return m ? `${m[1]} / ${m[2]}` : '1 / 1';
  }

  window.KripFestive = {
    THEMES, apply, banner,
    store: id => THEMES[id]?.store || null,
    tabs: id => THEMES[id]?.tabs || [],
    deep: id => THEMES[id]?.pal.deep || null,
  };
})();
