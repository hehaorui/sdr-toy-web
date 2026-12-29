// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import { createRadio } from './radio.mjs';

const ATC_MIN = 118;
const ATC_MAX = 137;

const { state, els, tuneTo, showManualError, start } = createRadio('atc', render, status => {
  if (Array.isArray(status.channels)) setChannels(status.channels);
});
state.channels = [];
let channelSignature = '';

function formatMHz(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return n.toFixed(6).replace(/(\.\d{3}\d*?)0+$/, '$1');
}

function selectedChannel(mhz) {
  return mhz === state.selectedMHz || mhz === state.secondMHz;
}

function render() {
  els.freqValue.textContent = formatMHz(state.selectedMHz);
  els.secondValue.hidden = els.pairPlus.hidden = state.secondMHz == null;
  els.secondValue.textContent = state.secondMHz == null ? '' : formatMHz(state.secondMHz);

  const channel = state.channels.find(c => c.frequencyMHz === state.selectedMHz);
  const dual = state.secondMHz != null;
  els.modeLabel.textContent = dual ? 'Dual ATC' : 'Auto ±10 kHz';
  els.channelName.textContent = dual ? 'Mono mix' :
    channel?.name ?? (state.playing ? 'Live on custom frequency' : 'Custom frequency');

  if (!state.editingFrequencies) {
    els.manualInput.value = formatMHz(state.selectedMHz);
    els.secondInput.value = state.secondMHz == null ? '' : formatMHz(state.secondMHz);
  }

  renderChannels();
}

function setChannels(channels) {
  const sig = JSON.stringify(channels);
  if (sig === channelSignature) return;
  channelSignature = sig;
  state.channels = channels;
  if (!state.userSelected && !state.scrubbing && !state.editingFrequencies) {
    state.selectedMHz = channels[0]?.frequencyMHz ?? ATC_MIN;
  }
  els.noPresets.hidden = channels.length > 0;
  for (const list of [els.airportChannels, els.localChannels, els.bandPins, els.atcOptions]) {
    list.replaceChildren();
  }
  const lanes = [];
  for (const c of [...channels].sort((a, b) => a.frequencyMHz - b.frequencyMHz)) {
    const local = c.type === 'Airband';
    const freq = formatMHz(c.frequencyMHz);
    els.atcOptions.append(new Option(c.name, freq));
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'station';
    button.dataset.freq = freq;
    button.setAttribute('aria-label', `${freq} MHz ${c.type} · ${c.name}`);
    button.innerHTML = `<span class="station-freq">${freq}<span class="station-unit">MHz</span></span>`
      + '<span class="onair-dot" hidden><span class="sr-only">On air</span></span>';
    if (!local) {
      const role = document.createElement('span');
      role.className = 'type-tag';
      role.textContent = c.type;
      button.append(role);
    }
    item.append(button);
    (local ? els.localChannels : els.airportChannels).append(item);

    const pin = document.createElement('button');
    pin.type = 'button';
    pin.className = 'pin';
    pin.dataset.freq = freq;
    pin.style.left = `${100 * (c.frequencyMHz - ATC_MIN) / (ATC_MAX - ATC_MIN)}%`;
    // Separate hit targets even when adjacent markers are a pixel apart on phones.
    let lane = 0;
    while (lane < lanes.length && c.frequencyMHz - lanes[lane] < 1.4) lane++;
    lanes[lane] = c.frequencyMHz;
    pin.style.setProperty('--h', `${9 + 12 * lane}px`);
    pin.title = `${freq} MHz · ${c.type}`;
    pin.setAttribute('aria-label', `Tune to ${pin.title}`);
    els.bandPins.append(pin);
  }
  els.airportChannels.hidden = !els.airportChannels.childElementCount;
  els.localChannels.hidden = !els.localChannels.childElementCount;
  els.localHeader.hidden = els.airportChannels.hidden || els.localChannels.hidden;
}

function renderChannels() {
  for (const pin of els.bandPins.children) {
    pin.classList.toggle('active', selectedChannel(Number(pin.dataset.freq)));
  }
  for (const button of els.channelList.querySelectorAll('.station')) {
    const freq = Number(button.dataset.freq);
    const active = selectedChannel(freq);
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
    button.querySelector('.onair-dot').hidden = !state.playing ||
      (freq !== state.frequencyMHz && freq !== state.secondMHz);
  }
}

function readMHz(input) {
  const raw = input.value.trim().replace(',', '.');
  const match = raw.match(/^(\d{2,3}(?:\.\d+)?)\s*(?:mhz)?$/i);
  const freq = match ? Number(match[1]) : NaN;
  if (freq >= ATC_MIN && freq <= ATC_MAX) return Math.round(freq * 1e6) / 1e6;
  showManualError('Enter a frequency between 118 and 137 MHz.', input);
  return null;
}

els.manualForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const first = readMHz(els.manualInput);
  if (first == null) return;
  let second = null;
  if (els.secondInput.value.trim()) {
    second = readMHz(els.secondInput);
    if (second == null) return;
    const gap = Math.round(Math.abs(first - second) * 1e6);
    if (gap < 2000 || gap > 2000000) {
      showManualError('Choose a second frequency 0.002–2.000 MHz from the first.', els.secondInput);
      return;
    }
  }
  tuneTo(first, second);
});

start();
