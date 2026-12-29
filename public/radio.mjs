// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import { LiveStream } from './live-stream.mjs';

export function updateStatus(state, status) {
  const active = status.mode === state.mode;
  const entering = active && state.activeMode !== status.mode;
  state.activeMode = status.mode;
  state.otherMode = !active && status.playing ? status.mode : null;
  state.otherFrequencyMHz = state.otherMode ? status.frequencyMHz : null;
  state.frequencyMHz = active ? status.frequencyMHz : null;
  state.playing = active && Boolean(status.playing);
  state.scanning = Boolean(status.scanning);
  state.error = status.error || null;
  if (state.frequencyMHz != null && !state.scrubbing && (state.playing || entering)) {
    state.selectedMHz = state.frequencyMHz;
    state.secondMHz = status.secondFrequencyMHz ?? null;
    state.userSelected = true;
  }
}

function bindVolume(els, key, output) {
  let lastNonZeroVolume = 0.8;

  function renderVolume() {
    const volume = output.volume;
    els.volume.value = String(volume);
    els.volume.style.setProperty('--pos', `${volume * 100}%`);
    els.volumeLabel.textContent = volume === 0 ? 'Muted' : `${Math.round(volume * 100)}%`;
    els.muteBtn.classList.toggle('is-muted', volume === 0);
    els.muteBtn.setAttribute('aria-label', volume === 0 ? 'Unmute' : 'Mute');
    els.muteBtn.setAttribute('aria-pressed', String(volume === 0));
  }

  function saveVolume() {
    try {
      localStorage.setItem(key, String(output.volume));
    } catch {}
  }

  els.volume.addEventListener('input', () => {
    const volume = Math.max(0, Math.min(1, Number(els.volume.value)));
    output.volume = volume;
    if (volume > 0) lastNonZeroVolume = volume;
    saveVolume();
    renderVolume();
  });

  els.muteBtn.addEventListener('click', () => {
    if (output.volume === 0) {
      output.volume = lastNonZeroVolume || 0.8;
    } else {
      lastNonZeroVolume = output.volume;
      output.volume = 0;
    }
    saveVolume();
    renderVolume();
  });

  output.volume = 0.8;
  try {
    const stored = localStorage.getItem(key);
    const saved = stored == null ? NaN : Number(stored);
    if (Number.isFinite(saved) && saved >= 0 && saved <= 1) {
      output.volume = saved;
      if (saved > 0) lastNonZeroVolume = saved;
    }
  } catch {}
  renderVolume();
}

export function createRadio(mode, renderPage, onStatus) {
  const els = Object.fromEntries([...document.querySelectorAll('[id]')].map(el => [el.id, el]));
  const tuner = els.freqValue.closest('.tuner');
  const min = Number(els.bandSlider.min);
  const max = Number(els.bandSlider.max);
  const step = Number(els.bandSlider.step);
  const state = {
    mode, selectedMHz: Number(els.bandSlider.value), secondMHz: null,
    playing: false, scanning: false, frequencyMHz: null,
  };
  const stream = new LiveStream(els.player, attemptPlay);
  let streamAttached = false;
  let needsGesture = false;
  let offline = false;
  let localError = null;
  let actionEpoch = 0;
  let actionInFlight = 0;
  let pendingTune = null;
  let pollInFlight = false;
  let reconnectTimer = null;
  let streamFrequencyMHz = null;
  let streamSecondMHz = null;
  let playbackProgressAt = 0;
  let lastPlaybackTime = 0;

  function render() {
    els.playBtn.classList.toggle('is-playing', state.playing);
    els.playBtn.setAttribute('aria-label', `${state.playing ? 'Stop' : 'Play'} ${mode === 'atc' ? 'ATC' : 'radio'}`);
    els.playLabel.textContent = state.playing ? 'Stop' : 'Play';

    let pillState = 'idle';
    let pillText = 'Idle';
    if (offline) {
      pillState = 'offline';
      pillText = 'Offline';
    } else if (state.scanning) {
      pillState = 'scanning';
      pillText = mode === 'atc' ? 'Scanning FM…' : 'Scanning…';
    } else if (state.playing) {
      pillState = 'live';
      pillText = 'On Air';
    }
    els.statusPill.dataset.state = pillState;
    els.statusText.textContent = pillText;

    const message = localError || (offline ? 'Lost connection to the radio server. Retrying…' : state.error);
    els.errorBanner.hidden = !message;
    els.errorBanner.textContent = message || '';

    const otherMessage = state.otherMode && state.otherFrequencyMHz != null
      ? `${state.otherMode === 'fm' ? 'FM Radio' : 'ATC'} is using the shared tuner at ${Number(state.otherFrequencyMHz).toFixed(3)} MHz. Tuning here switches the dongle to ${mode.toUpperCase()}.`
      : '';
    els.otherBanner.hidden = !otherMessage;
    els.otherBanner.textContent = otherMessage;

    els.listenBanner.hidden = !(needsGesture && state.playing);

    const clamped = Math.min(max, Math.max(min, state.selectedMHz));
    els.bandSlider.value = String(clamped);
    els.bandSlider.style.setProperty('--pos', `${((clamped - min) / (max - min)) * 100}%`);
    renderPage();
    tuner.classList.toggle('precise', els.freqValue.textContent.length > 7 || els.secondValue?.textContent.length > 7);
  }

  function attemptPlay() {
    const src = els.player.src;
    const result = els.player.play();
    if (result && typeof result.catch === 'function') {
      result.catch((err) => {
        if (src !== els.player.src || err?.name === 'AbortError') return;
        if (state.playing) {
          needsGesture = true;
          render();
        }
      });
    }
  }

  function startFreshStream(frequencyMHz = state.frequencyMHz) {
    clearTimeout(reconnectTimer);
    streamAttached = true;
    streamFrequencyMHz = frequencyMHz;
    streamSecondMHz = state.secondMHz;
    needsGesture = false;
    playbackProgressAt = Date.now();
    lastPlaybackTime = 0;
    const second = state.secondMHz == null ? '' : `&f2=${state.secondMHz}`;
    stream.start(`/stream?mode=${mode}&f=${streamFrequencyMHz}${second}&t=${Date.now()}`);
  }

  function stopLocalPlayback() {
    streamAttached = false;
    streamFrequencyMHz = null;
    streamSecondMHz = null;
    needsGesture = false;
    playbackProgressAt = 0;
    lastPlaybackTime = 0;
    clearTimeout(reconnectTimer);
    stream.close();
    els.player.pause();
    els.player.removeAttribute('src');
    els.player.load();
  }

  function applyStatus(status) {
    updateStatus(state, status);
    onStatus(status);
    if (state.playing) {
      if (!streamAttached || els.player.error || streamFrequencyMHz !== state.frequencyMHz ||
          streamSecondMHz !== state.secondMHz) startFreshStream();
    } else if (streamAttached) {
      stopLocalPlayback();
    }
    render();
  }

  async function request(url, body, rollback) {
    const epoch = ++actionEpoch;
    pendingTune?.abort();
    pendingTune = body && typeof AbortController !== 'undefined' ? new AbortController() : null;
    actionInFlight++;
    localError = null;
    render();
    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: pendingTune?.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const status = await response.json();
      if (!response.ok) throw new Error(status.error || `Request failed (${response.status})`);
      if (epoch === actionEpoch) applyStatus(status);
    } catch (err) {
      if (epoch !== actionEpoch) return;
      rollback?.();
      localError = err.message;
      render();
    } finally {
      if (epoch === actionEpoch) pendingTune = null;
      actionInFlight--;
    }
  }

  function tuneTo(freqMHz, second = null) {
    const freq = Number(freqMHz);
    if (!Number.isFinite(freq) || freq < min || freq > max) return;
    const previousFrequency = state.frequencyMHz;
    const previousSecond = state.secondMHz;
    const wasPlaying = state.playing;
    clearManualError();
    state.editingFrequencies = false;
    state.secondMHz = second;
    state.selectedMHz = freq;
    state.userSelected = true;
    state.scrubbing = false;
    state.playing = true;
    state.frequencyMHz = freq;
    state.otherMode = null;
    state.otherFrequencyMHz = null;
    if (!streamAttached || streamFrequencyMHz !== freq || streamSecondMHz !== second ||
        (stream.pcm ? stream.pcm.context?.state !== 'running' : els.player.paused || els.player.error)) {
      startFreshStream(freq);
    }
    return request(`/api/${mode}/tune`, { frequencyMHz: freq, secondFrequencyMHz: second }, () => {
      stopLocalPlayback();
      state.frequencyMHz = previousFrequency;
      state.secondMHz = previousSecond;
      state.editingFrequencies = mode === 'atc';
      if (previousFrequency != null) state.selectedMHz = previousFrequency;
      state.playing = wasPlaying;
      if (wasPlaying) startFreshStream();
    });
  }

  function togglePlay() {
    if (!state.playing) {
      if (state.editingFrequencies) els.manualForm.requestSubmit();
      else tuneTo(state.selectedMHz, state.secondMHz);
      return;
    }
    state.playing = false;
    stopLocalPlayback();
    return request('/api/stop');
  }

  async function poll() {
    if (pollInFlight || actionInFlight > 0) return;
    pollInFlight = true;
    const epoch = actionEpoch;
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) throw new Error('Bad status');
      const status = await res.json();
      if (epoch !== actionEpoch || actionInFlight > 0) return;
      offline = false;
      applyStatus(status);
    } catch {
      if (epoch !== actionEpoch) return;
      offline = true;
      render();
    } finally {
      pollInFlight = false;
    }
  }

  function showManualError(text, input = els.manualInput) {
    els.manualError.textContent = text;
    els.manualError.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }

  function clearManualError() {
    els.manualError.hidden = true;
    els.manualError.textContent = '';
    els.manualInput.removeAttribute('aria-invalid');
    els.secondInput?.removeAttribute('aria-invalid');
  }

  function select(value) {
    state.scrubbing = false;
    state.editingFrequencies = false;
    clearManualError();
    if (state.playing) return tuneTo(value);
    state.userSelected = true;
    state.selectedMHz = value;
    state.secondMHz = null;
    render();
  }

  function nudge(delta) {
    select(Math.min(max, Math.max(min, Number((state.selectedMHz + delta).toFixed(mode === 'fm' ? 1 : 3)))));
  }

  els.playBtn.addEventListener('click', togglePlay);
  els.tuneDown.addEventListener('click', () => nudge(-step));
  els.tuneUp.addEventListener('click', () => nudge(step));

  els.scanBtn?.addEventListener('click', () => {
    if (!state.scanning) request('/api/fm/scan');
  });
  for (const list of [els.channelList ?? els.stationList, els.bandPins]) {
    list.addEventListener('click', event => {
      const button = event.target.closest('button[data-freq]');
      if (button) tuneTo(Number(button.dataset.freq));
    });
  }

  els.bandSlider.addEventListener('input', () => {
    state.scrubbing = true;
    state.editingFrequencies = false;
    clearManualError();
    state.selectedMHz = Number(els.bandSlider.value);
    render();
  });

  els.bandSlider.addEventListener('change', () => select(Number(els.bandSlider.value)));
  els.manualForm.addEventListener('input', () => {
    state.editingFrequencies = true;
    clearManualError();
  });

  els.listenBtn.addEventListener('click', () => {
    needsGesture = false;
    if (!streamAttached || els.player.error || els.player.readyState === 0) {
      startFreshStream();
    } else {
      attemptPlay();
    }
    render();
  });

  els.player.addEventListener('playing', () => {
    playbackProgressAt = Date.now();
    lastPlaybackTime = els.player.currentTime;
    if (needsGesture) {
      needsGesture = false;
      render();
    }
  });

  els.player.addEventListener('error', () => {
    if (!state.playing || !streamAttached) return;
    if (stream.fallback()) return;
    streamAttached = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (state.playing && !streamAttached) startFreshStream();
    }, 1000);
  });

  els.player.addEventListener('ended', () => {
    if (!state.playing || !streamAttached) return;
    stream.close();
    streamAttached = false;
    if (!actionInFlight) poll();
  });

  function checkPlayback() {
    if (!state.playing || !streamAttached || state.scanning || document.hidden) return;
    const now = Date.now();
    if (stream.pcm) {
      const blocked = stream.pcm.context.state !== 'running';
      if (needsGesture !== blocked) {
        needsGesture = blocked;
        render();
      }
      if (!blocked && now - stream.pcm.lastData > 5000) startFreshStream();
      return;
    }
    const player = els.player;
    if (player.currentTime > lastPlaybackTime + 0.05) {
      lastPlaybackTime = player.currentTime;
      playbackProgressAt = now;
      return;
    }
    if (needsGesture) return;
    if (player.ended || player.error) {
      startFreshStream();
      return;
    }
    if (player.paused) {
      attemptPlay();
      return;
    }
    const grace = player.readyState < 2 && !stream.type ? 12000 : 5000;
    if (playbackProgressAt > 0 && now - playbackProgressAt > grace) {
      playbackProgressAt = now;
      startFreshStream();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      playbackProgressAt = Date.now();
      if (stream.pcm?.context) stream.pcm.resume();
      poll();
    }
  });

  function start() {
    bindVolume(els, `${mode}-volume`, stream);
    render();
    poll();
    setInterval(poll, 1000);
    setInterval(checkPlayback, 1000);
  }

  return { state, els, tuneTo, showManualError, start };
}
