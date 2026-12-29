// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseScanCsv } = require('../src/scanner');

function scanRow(loHz, stepHz, values) {
  const hiHz = loHz + stepHz * values.length;
  return `2026-01-01, 00:00:00, ${loHz}, ${hiHz}, ${stepHz}, 2048, ${values.join(', ')}`;
}

test('finds snapped stations sorted by frequency and ignores noise', () => {
  const lo = 88_000_000;
  const step = 100_000;
  const bin = (mhz) => Math.round((mhz * 1_000_000 - lo) / step);
  const values = new Array(200).fill(-22);
  values[bin(93.8)] = -2;
  values[bin(93.8) + 1] = -7;
  values[bin(100.1)] = -8;
  values[bin(103.0)] = -11;

  const result = parseScanCsv(`${scanRow(lo, step, values)}\n`);

  assert.equal(result.noiseFloorDb, -22);
  assert.deepEqual(
    result.stations.map((station) => station.frequencyMHz),
    [93.8, 100.1, 103.0],
  );
  for (const station of result.stations) {
    assert.ok(station.strength > 0 && station.strength <= 1);
    assert.ok(station.snrDb >= 8);
  }
  assert.ok(result.stations[0].strength > result.stations[1].strength);
});

test('averages repeated sweeps before detecting peaks', () => {
  const lo = 88_000_000;
  const step = 100_000;
  const spike = new Array(40).fill(-30);
  spike[10] = -10;
  const steady = new Array(40).fill(-30);
  steady[20] = 0;

  const result = parseScanCsv(
    [
      scanRow(lo, step, spike),
      scanRow(lo, step, steady),
      scanRow(lo, step, steady),
    ].join('\n'),
  );

  assert.deepEqual(
    result.stations.map((station) => station.frequencyMHz),
    [90],
  );
});

test('returns an empty list for empty or malformed input', () => {
  assert.deepEqual(parseScanCsv(''), { noiseFloorDb: null, stations: [] });
  assert.deepEqual(parseScanCsv('not,a,scan\nrow,with,text'), { noiseFloorDb: null, stations: [] });
});
