// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const FM_MIN_MHZ = 87.5;
const FM_MAX_MHZ = 108.0;
const SNAP_HZ = 100_000;
const DEFAULT_MIN_SNR_DB = 8;

function parseScanCsv(csv, { minSnrDb = DEFAULT_MIN_SNR_DB } = {}) {
  const bins = new Map();
  for (const line of csv.split(/\r?\n/)) {
    const cols = line.split(',');
    if (cols.length < 7) continue;
    const lo = Number(cols[2]);
    const step = Number(cols[4]);
    if (!Number.isFinite(lo) || !Number.isFinite(step) || step <= 0) continue;
    for (let i = 0; i < cols.length - 6; i++) {
      const db = Number(cols[6 + i]);
      if (!Number.isFinite(db)) continue;
      const key = Math.round((lo + i * step) / 1000);
      let bin = bins.get(key);
      if (!bin) {
        bin = { f: key * 1000, sum: 0, n: 0 };
        bins.set(key, bin);
      }
      bin.sum += db;
      bin.n += 1;
    }
  }

  const spectrum = [...bins.values()]
    .map((bin) => ({ f: bin.f, db: bin.sum / bin.n }))
    .sort((a, b) => a.f - b.f);
  if (!spectrum.length) return { noiseFloorDb: null, stations: [] };

  const sorted = spectrum.map((bin) => bin.db).sort((a, b) => a - b);
  const noiseFloorDb = sorted[Math.floor(sorted.length / 2)];
  const cutoff = noiseFloorDb + minSnrDb;

  const groups = [];
  let group = null;
  for (const bin of spectrum) {
    if (bin.db < cutoff) continue;
    if (group && bin.f - group.lastF <= 200_000) {
      group.bins.push(bin);
      group.lastF = bin.f;
    } else {
      group = { bins: [bin], lastF: bin.f };
      groups.push(group);
    }
  }

  const byFrequency = new Map();
  for (const g of groups) {
    const maxDb = Math.max(...g.bins.map((bin) => bin.db));
    const weights = g.bins.map((bin) => 10 ** ((bin.db - maxDb) / 10));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    const centreHz = g.bins.reduce((sum, bin, i) => sum + bin.f * weights[i], 0) / totalWeight;
    const frequencyMHz = Math.round(centreHz / SNAP_HZ) / 10;
    if (frequencyMHz < FM_MIN_MHZ || frequencyMHz > FM_MAX_MHZ) continue;

    const snrDb = maxDb - noiseFloorDb;
    const strength = Math.max(0, Math.min(1, snrDb / 25));
    const existing = byFrequency.get(frequencyMHz);
    if (!existing || maxDb > existing.maxDb) {
      byFrequency.set(frequencyMHz, { frequencyMHz, maxDb, snrDb, strength });
    }
  }

  return {
    noiseFloorDb: Number(noiseFloorDb.toFixed(1)),
    stations: [...byFrequency.values()]
      .sort((a, b) => a.frequencyMHz - b.frequencyMHz)
      .map((station) => ({
        frequencyMHz: station.frequencyMHz,
        strength: Number(station.strength.toFixed(2)),
        snrDb: Number(station.snrDb.toFixed(1)),
      })),
  };
}

module.exports = { parseScanCsv, FM_MIN_MHZ, FM_MAX_MHZ };
