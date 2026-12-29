// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import test from 'node:test';
import assert from 'node:assert/strict';
import { updateStatus } from '../public/radio.mjs';

test('stopped FM polling preserves dial edits but follows a live retune', () => {
  const state = { mode: 'fm' };
  const stopped = { mode: 'fm', playing: false, frequencyMHz: 93.8 };
  updateStatus(state, stopped);
  assert.equal(state.selectedMHz, 93.8);
  state.selectedMHz = 93.9;
  updateStatus(state, stopped);
  assert.equal(state.selectedMHz, 93.9);
  updateStatus(state, { ...stopped, playing: true, frequencyMHz: 95 });
  assert.equal(state.selectedMHz, 95);
});

test('ATC preserves a stopped pair and relinquishes playback when FM takes over', () => {
  const state = { mode: 'atc' };
  const pair = { mode: 'atc', playing: true, frequencyMHz: 130.0004, secondFrequencyMHz: 130.0024 };
  updateStatus(state, pair);
  updateStatus(state, { ...pair, playing: false });
  assert.equal(state.selectedMHz, pair.frequencyMHz);
  assert.equal(state.secondMHz, pair.secondFrequencyMHz);
  updateStatus(state, pair);
  updateStatus(state, { mode: 'fm', playing: true, frequencyMHz: 93.8 });
  assert.equal(state.playing, false);
  assert.equal(state.frequencyMHz, null);
  assert.equal(state.otherMode, 'fm');
  assert.equal(state.otherFrequencyMHz, 93.8);
});
