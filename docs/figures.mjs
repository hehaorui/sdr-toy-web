// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';

const ink = '#152f46', blue = '#11659c', green = '#08745e', rust = '#a44019';
const accents = [blue, rust, green];
const dash = ['', '9 5', '3 5'];
const text = (x, y, label, size = 18, colour = ink, bold = false) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${colour}"${bold ? ' font-weight="bold"' : ''}>${label}</text>`;
const headline = (y, label) => text(300, y, label, 22, ink, true);
const line = (x, y, x2, y2, stroke = '#cedae2', width = 1) =>
  `<line x1="${x}" y1="${y}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${width}"/>`;
const rect = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
const round = x => Math.round(x * 100) / 100;

function save(name, height, title, elements) {
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${height}" viewBox="0 0 600 ${height}"`,
    '     font-family="DejaVu Sans, Arial, sans-serif" text-anchor="middle" role="img">',
    `<title>${title}</title>`, rect(0, 0, 600, height, 'white'),
    ...elements.flat(Infinity), '</svg>', '',
  ].join('\n');
  const file = new URL(`figures/${name}.svg`, import.meta.url);
  if (process.argv.includes('--check')) assert.ok(readFileSync(file, 'utf8') === svg, `Stale ${name}.svg`);
  else writeFileSync(file, svg);
}

function plot({ top, title, axis, xs, ys, series, corners = [] }) {
  const scale = ticks => v => (v - ticks[0]) / (ticks.at(-1) - ticks[0]);
  const x = v => round(62 + 505 * scale(xs)(v));
  const y = v => round(top + 232 - 142 * scale(ys)(v));
  const grid = Array.from({ length: 211 }, (_, j) => xs[0] + (xs.at(-1) - xs[0]) * j / 210);
  const positions = [...new Set([...grid, ...xs, ...corners])].sort((a, b) => a - b);
  const paths = series.map(([label, fn], i) => {
    const points = positions.map(v => {
      const value = fn(v);
      assert.ok(value >= ys[0] - 1e-9 && value <= ys.at(-1) + 1e-9, `${title}: ${v} → ${value}`);
      return `${x(v)},${y(value)}`;
    });
    const style = `stroke="${accents[i]}" stroke-width="3.5" stroke-linejoin="round"` +
      (dash[i] ? ` stroke-dasharray="${dash[i]}"` : '');
    const key = 300 + (i - (series.length - 1) / 2) * (series.length === 3 ? 188 : 258);
    return [
      `<path d="M${key - 76} ${top + 54}h34" ${style}/>`,
      text(key + 21, top + 60, label, 17, accents[i]),
      `<polyline fill="none" ${style} points="${points.join(' ')}"/>`,
    ];
  });
  return [
    headline(top + 29, title),
    xs.map(v => [line(x(v), y(ys[0]), x(v), y(ys.at(-1))), text(x(v), top + 256, v, 16)]),
    ys.map(v => [line(62, y(v), 567, y(v)), text(30, y(v) + 5, v, 16)]),
    paths, text(315, top + 284, axis, 17),
  ];
}

// Mirror filterSpeech() and render() in native/airband.hpp. cn is a power ratio.
const clamp = v => Math.min(1, Math.max(0, v));
const cn = (db, factor) => factor * 10 ** (db / 10);
const blend = r => clamp((8 - r) / 5) * clamp((r - 0.08) / 0.17);
const confidence = r => 0.04 + 0.96 * (r / (r + 0.35)) ** 2;
const prior = k => 1 / (1 + (k / 36) ** 2);
function normal(k, support) {
  const threshold = 5.8 + clamp((k - 45) / 60);
  const presence = 1 / (1 + Math.exp(threshold + 1.5 - 2.7 * prior(k) - 1.4 * support));
  return 0.055 + 0.945 * presence * support / (support + 0.7);
}
function soft(k, excess) {
  const odds = excess ** 3 * prior(k) ** 2;
  return Math.min(1.15, 0.02 + 2.4 * odds / (1 + odds));
}

for (const [ratio, weight] of [[0.08, 0], [0.25, 1], [3, 1], [8, 0]]) {
  assert.ok(Math.abs(blend(ratio) - weight) < 1e-10);
}
assert.equal(blend(cn(-20, 8)), 0);
assert.equal(blend(cn(-10, 8)), 1);
assert.equal(blend(cn(0, 8)), 0);
assert.equal(blend(cn(0, 2)), 1);
assert.ok(Math.abs(confidence(cn(-20, 8)) - 0.07323) < 0.0001);
assert.equal(normal(20, 0), 0.055);
assert.equal(soft(13, 0), 0.02);
assert.equal(soft(13, 3), 1.15);

const ratios = [-25, -20, -15, -10, -5, 0, 5, 10];
const byMode = fn => [['Single', db => fn(cn(db, 8))], ['Dual', db => fn(cn(db, 2))]];
const unit = [0, 0.25, 0.5, 0.75, 1];
const ratioAxis = 'Carrier-to-noise power ratio per sample (dB)';
save('speech-gain', 985, 'Speech gain and the weak-carrier blend', [
  plot({ top: 0, title: 'Normal gain', axis: 'Support', xs: [0, 2, 4, 6, 8], ys: unit,
    series: [['470 Hz', s => normal(20, s)], ['2.8 kHz', s => normal(119, s)]] }),
  text(300, 312, 'Minimum gain before the band edges: 0.055', 17),
  plot({ top: 333, title: 'Weak-carrier gain', axis: 'Excess above the noise floor',
    xs: [0, 0.5, 1, 1.5, 2, 2.5, 3], ys: [0, 0.3, 0.6, 0.9, 1.2],
    series: [['305 Hz', z => soft(13, z)], ['844 Hz', z => soft(36, z)], ['2.5 kHz', z => soft(107, z)]] }),
  text(300, 645, 'Gain ranges from 0.02 to 1.15 before edge tapering.', 17),
  plot({ top: 666, title: 'Weight of the weak-carrier curve', axis: ratioAxis,
    xs: ratios, ys: unit, series: byMode(blend),
    corners: [8, 2].flatMap(factor => [0.08, 0.25, 3, 8].map(r => 10 * Math.log10(r / factor))) }),
  text(300, 974, '0 = normal curve only     ·     1 = weak curve only', 17),
]);
save('level-control', 660, 'Gain confidence and the final peak limiter', [
  plot({ top: 0, title: 'Confidence multiplier', axis: ratioAxis, xs: ratios, ys: unit,
    series: byMode(confidence) }),
  text(300, 312, 'Minimum multiplier: 0.04 (−28 dB of gain)', 17),
  plot({ top: 333, title: 'Soft limiter after overlap-add', axis: 'Combined sample before limiting',
    xs: [-3, -2, -1, 0, 1, 2, 3], ys: [-30, -15, 0, 15, 30],
    series: [['PCM / 1,000', x => 29 * Math.tanh(x)]] }),
  text(300, 645, 'The 16-bit output stays within ±29,000.', 17),
]);

const hann = t => (1 - Math.cos(Math.PI * clamp(t))) / 2;
const hop = 1024 / 48;
const windowAt = t => hann(1 - Math.abs(t / hop - 1));
const a = t => hann(t / hop);
const b = t => 1 - a(t);
const divisor = t => a(t) ** 2 + b(t) ** 2;
assert.ok(Math.abs(divisor(hop / 2) - 0.5) < 1e-10);
save('frames', 733, 'Hann windows and weighted overlap-add', [
  plot({ top: 0, title: 'Two frames share one hop', axis: 'Time (ms)',
    xs: [0, 21.33, 42.67, 64], ys: unit,
    series: [['Previous', windowAt], ['New', t => windowAt(t - hop)]] }),
  text(300, 312, 'Each frame lasts 42.7 ms. The hop is 21.3 ms.', 17),
  plot({ top: 333, title: 'Weights inside the shared hop', axis: 'Time since the new frame began (ms)',
    xs: [0, 5.33, 10.67, 16, 21.33], ys: unit,
    series: [['b · previous', b], ['a · new', a], ['a² + b²', divisor]] }),
  text(300, 650, 'Combined sample before limiting', 17),
  text(300, 684, 'a × new × newGain + b × previous × previousGain', 18, ink, true),
  line(43, 694, 557, 694, ink, 1.5),
  text(300, 719, 'a² + b²', 18, ink, true),
]);

const offset = -4852;
const pitch = 750;
assert.equal(Math.round(offset / (48000 / 2048)), -207);
assert.equal(pitch / (48000 / 2048), 32);
function spectrum(top, centered) {
  const x = hz => round(300 + hz * 0.025);
  const base = top + 190;
  const peak = (hz, h, colour) => line(x(hz), base, x(hz), base - h, colour, 5);
  const call = (hz, h, colour) => [
    peak(hz - pitch, h / 3, colour), peak(hz, h, colour), peak(hz + pitch, h / 3, colour),
  ];
  return [
    headline(top + 29, centered ? 'Both calls present' : 'After the centre call ends'),
    rect(x(-1200), top + 48, 60, 142, '#dfedf6'),
    line(50, base, 550, base, ink, 1.5),
    call(offset, 86, centered ? blue : green), peak(6800, 100, rust),
    centered ? call(300, 62, green) : [],
    text(x(offset), base - 99, '−4,852', 17, centered ? blue : green, true),
    centered ? text(x(300), base - 75, '+300', 17, green, true) : [],
    text(x(6800), base - 113, '+6,800', 17, rust, true),
    [-10, -5, 0, 5, 10].map(k => text(x(k * 1000), base + 24, k, 17)),
    text(300, base + 51, 'Offset from the dial (kHz)', 17),
    text(300, base + 82, centered ? 'Choose +300 Hz inside the shaded ±1.2 kHz band.'
      : 'Choose −4,852 Hz. The taller bare peak has no pair.', 18, green, true),
  ];
}
save('carrier-search', 820, 'Following a reply below the dial frequency', [
  spectrum(0, true), spectrum(302, false),
  line(30, 599, 570, 599),
  headline(634, 'Shift the reply by +4,852 Hz'),
  [offset - pitch, offset, offset + pitch].map((hz, i) => {
    const x = 125 + 175 * i;
    return [text(x, 672, `${hz} Hz`, 18), arrow(x, 684),
      text(x, 733, `${hz - offset} Hz`, 19, green, true),
      text(x, 760, ['Lower side', 'Carrier', 'Upper side'][i], 17)];
  }),
  text(300, 802, 'Schematic peaks · labels in Hz · heights not to scale', 17),
]);

function pair(y, title, u, l) {
  const amplitude = (label, value, row, colour) => [
    text(130, row, label, 17), rect(250, row - 15, 240, 16, '#e6edf1'),
    rect(250, row - 15, 240 * value, 16, colour), text(537, row, value, 18, ink, true),
  ];
  return [
    headline(y + 32, title),
    amplitude('Upper side (U)', u, y + 75, blue),
    amplitude('Mirrored lower (L)', l, y + 108, blue),
    line(45, y + 128, 555, y + 128),
    amplitude('Mean: (U + L) / 2', (u + l) / 2, y + 162, green),
    amplitude('Half-difference', Math.abs(u - l) / 2, y + 195, rust),
  ];
}
save('am-symmetry', 534, 'How symmetry helps estimate speech and interference', [
  pair(0, 'Matched tones at +750 and −750 Hz', 1, 1),
  pair(225, 'A whistle on the upper side only', 1, 0),
  text(300, 467, 'Bars show amplitudes. The receiver squares the', 18),
  text(300, 492, 'half-difference to estimate interference power:', 18),
  text(300, 519, '0.5² = 0.25 for the whistle.', 18, rust, true),
]);

function stage(x, y, width, title, detail, fill = '#edf4f8') {
  return [
    rect(x, y, width, 76, fill),
    text(x + width / 2, y + 29, title, 19, ink, true),
    text(x + width / 2, y + 56, detail, 17),
  ];
}
function arrow(x, y) {
  return `<path d="M${x} ${y}v22m-6 -7l6 7 6 -7" fill="none" stroke="${ink}" stroke-width="2"/>`;
}
const split = y => [line(300, y, 300, y + 14, ink, 2), line(155, y + 14, 445, y + 14, ink, 2),
  arrow(155, y + 14), arrow(445, y + 14)];
const join = y => [line(155, y, 155, y + 14, ink, 2), line(445, y, 445, y + 14, ink, 2),
  line(155, y + 14, 445, y + 14, ink, 2), arrow(300, y + 14)];
save('signal-chain', 686, 'From one tuner to two browser audio paths', [
  headline(32, 'Choose one capture mode'),
  stage(16, 52, 278, 'Automatic', '48 kHz IQ · one channel'),
  stage(306, 52, 278, 'Dual', '2.4 MS/s → two channels'),
  join(128),
  rect(16, 170, 568, 202, '#e7f5ee'),
  headline(203, 'For each channel'),
  ['Window the frame and find the carrier', 'Shift to 0 Hz and compare the sidebands',
    'Weight the speech bins and invert the FFT', 'Apply gain and add overlapping frames',
    'Limit peaks in the combined samples'].map((s, i) => text(300, 236 + i * 29, `${i + 1}.  ${s}`)),
  arrow(300, 372),
  stage(16, 400, 568, '12 kHz mono PCM', 'Dual mode averages the two limited outputs.'),
  split(476),
  stage(16, 518, 278, 'Direct PCM', 'No encoder'),
  stage(306, 518, 278, 'FFmpeg', 'MP3 frames in MP4'),
  arrow(155, 594), arrow(445, 594),
  text(155, 645, 'Web Audio', 19, green, true), text(445, 645, 'MP3 or MP4', 19, blue, true),
  text(155, 670, 'Raw samples', 17), text(445, 670, 'Same encoded frames', 17),
]);
save('dual-channel', 623, 'Two independent demodulators share a capture', [
  headline(32, 'One wide capture, two receivers'),
  stage(16, 52, 568, '2.4 MS/s · 8-bit IQ', '51,200 samples every 21.3 ms'),
  split(128),
  ['A', 'B'].map((id, i) => {
    const x = 16 + 290 * i;
    return [
      stage(x, 170, 278, `Centre channel ${id}`, 'Filter and divide by 50'),
      arrow(x + 139, 246),
      stage(x, 274, 278, '48 kHz IQ', 'Filter and divide by 4'),
      arrow(x + 139, 350),
      stage(x, 378, 278, '12 kHz IQ', 'Demodulate and limit', '#e7f5ee'),
    ];
  }),
  join(454),
  stage(16, 496, 568, 'Mono audio = (A + B) / 2', 'Each side has its own gain and filter history.'),
  text(300, 605, '2 kHz spacing: the ±1.3 kHz bands overlap by 600 Hz.', 17, rust, true),
]);
