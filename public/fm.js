// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import { createRadio } from './radio.mjs';

const FM_MIN = 87.5;
const FM_MAX = 108.0;

const { state, els, tuneTo, showManualError, start } = createRadio('fm', render, status => {
  state.stations = Array.isArray(status.stations) ? status.stations : [];
  state.scannedAt = status.scannedAt || null;
  if (!state.userSelected && !state.scrubbing && state.stations.length) {
    state.selectedMHz = strongestStation().frequencyMHz;
    state.userSelected = true;
  }
});
state.stations = [];
let lastPinsSig = '';
let lastListSig = '';

function formatMHz(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  let s = n.toFixed(6).replace(/0+$/, '');
  if (s.endsWith('.')) s += '0';
  return s;
}

function stationAt(mhz) {
  return state.stations.find((s) => Math.abs(s.frequencyMHz - mhz) < 0.05) || null;
}

function strongestStation() {
  return state.stations.reduce((best, s) => (!best || s.strength > best.strength ? s : best), null);
}

function signalBars(strength) {
  return Math.max(1, Math.min(5, Math.ceil((Number(strength) || 0) * 5)));
}

function signalWord(strength) {
  if (strength >= 0.75) return 'Strong';
  if (strength >= 0.45) return 'Good';
  return 'Weak';
}

function barsHtml(strength) {
  const n = signalBars(strength);
  const bars = Array.from({ length: 5 }, (_, i) => `<i class="${i < n ? 'on' : ''}"></i>`).join('');
  return `<span class="bars" role="img" aria-label="Signal strength ${n} of 5">${bars}</span>`;
}

function render() {
  els.freqValue.textContent = formatMHz(state.selectedMHz);

  const station = stationAt(state.selectedMHz);
  if (station) {
    els.signalInfo.innerHTML = `${barsHtml(station.strength)}<span>${signalWord(station.strength)} signal</span>`;
  } else {
    els.signalInfo.innerHTML = `<span>${state.playing ? 'Tuned' : 'Manual frequency'}</span>`;
  }

  if (!state.editingFrequencies) {
    els.manualInput.value = formatMHz(state.selectedMHz);
  }

  renderPins();
  renderStations();
}

function renderPins() {
  const sig = state.stations.map((s) => `${s.frequencyMHz}:${s.strength}`).join('|')
    + `#${state.selectedMHz.toFixed(2)}`;
  if (sig === lastPinsSig) return;
  lastPinsSig = sig;
  els.bandPins.innerHTML = state.stations.map((s) => {
    const pct = ((s.frequencyMHz - FM_MIN) / (FM_MAX - FM_MIN)) * 100;
    const active = Math.abs(s.frequencyMHz - state.selectedMHz) < 0.05;
    const height = 7 + Math.round(s.strength * 13);
    return `<button type="button" class="pin${active ? ' active' : ''}" data-freq="${s.frequencyMHz}"`
      + ` style="left:${pct.toFixed(2)}%;--h:${height}px"`
      + ` title="${formatMHz(s.frequencyMHz)} MHz" aria-label="Tune to ${formatMHz(s.frequencyMHz)} MHz"></button>`;
  }).join('');
}

function renderStations() {
  const sig = state.stations.map((s) => `${s.frequencyMHz}:${s.strength}`).join('|')
    + `#${state.selectedMHz.toFixed(2)}#${state.playing}#${state.frequencyMHz}`;
  if (sig !== lastListSig) {
    lastListSig = sig;
    els.stationList.innerHTML = state.stations.map((s) => {
      const active = Math.abs(s.frequencyMHz - state.selectedMHz) < 0.05;
      const onAir = state.playing && state.frequencyMHz != null
        && Math.abs(s.frequencyMHz - state.frequencyMHz) < 0.05;
      return `<li><button type="button" class="station${active ? ' active' : ''}" data-freq="${s.frequencyMHz}" aria-pressed="${active}">`
        + `<span class="station-main"><span class="station-freq">${formatMHz(s.frequencyMHz)}<span class="station-unit">MHz</span></span>`
        + `${onAir ? '<span class="onair-tag"><span class="onair-dot"></span>On air</span>' : ''}</span>`
        + `${barsHtml(s.strength)}</button></li>`;
    }).join('');
  }

  els.emptyStations.hidden = state.stations.length > 0;
  els.emptyStations.textContent = state.scanning
    ? 'Scanning the FM band…'
    : 'No stations yet. Run Auto Scan to find active FM channels.';

  if (state.scanning) {
    els.scanMeta.textContent = 'Scanning 88–108 MHz…';
  } else if (state.stations.length) {
    const time = state.scannedAt
      ? new Date(state.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';
    els.scanMeta.textContent = `${state.stations.length} station${state.stations.length === 1 ? '' : 's'}${time ? ` · ${time}` : ''}`;
  } else {
    els.scanMeta.textContent = 'Scan the FM dial';
  }
  els.scanBtn.disabled = state.scanning;
  els.scanBtn.classList.toggle('is-scanning', state.scanning);
  els.scanLabel.textContent = state.scanning ? 'Scanning…' : 'Auto Scan';
}

els.manualForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const raw = els.manualInput.value.trim().replace(',', '.');
  const match = raw.match(/^(\d{2,3}(?:\.\d+)?)\s*(?:mhz)?$/i);
  const freq = match ? Number(match[1]) : NaN;
  if (!Number.isFinite(freq) || freq < FM_MIN || freq > FM_MAX) {
    showManualError(`Enter a frequency between ${FM_MIN} and ${FM_MAX} MHz, e.g. 93.8`);
    return;
  }
  tuneTo(freq);
});

start();
