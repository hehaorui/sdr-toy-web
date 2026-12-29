// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const { readFileSync } = require('node:fs');
const path = require('node:path');
const { FM_MIN_MHZ, FM_MAX_MHZ } = require('./scanner');
const { RATE: ATC_AUDIO_RATE, IQ_RATE, WIDE_RATE } = require('./airband');
const { liveMp3Output } = require('./mp3-fragments');

const DEMOD_RATE = 200000;
const AUDIO_RATE = 44100;
const MONO_AUDIO_CUTOFF_HZ = 15000;
const MP3_BITRATE = '128k';
const AUDIO_FILTER = `aresample=${AUDIO_RATE}:filter_size=128:cutoff=${(MONO_AUDIO_CUTOFF_HZ / (AUDIO_RATE / 2)).toFixed(4)}`;
const GAIN_DB = 40;
const SCAN_START_MHZ = 88;
const SCAN_END_MHZ = 108;
const SCAN_STEP_KHZ = 50;
const SCAN_SECONDS = 3;

const ATC_MIN_MHZ = 118;
const ATC_MAX_MHZ = 137;
const ATC_GAIN_DB = 49.6;
const MIN_PAIR_HZ = 2000;
const MAX_PAIR_HZ = 2000000;

const fmRtlArgs = (freqHz) => [
  '-f', String(freqHz),
  '-M', 'fm',
  '-s', String(DEMOD_RATE),
  '-A', 'std',
  '-r', String(DEMOD_RATE),
  '-g', String(GAIN_DB),
  '-l', '0',
  '-E', 'deemp',
];

const fmFfmpegArgs = [
  '-hide_banner', '-loglevel', 'error',
  '-f', 's16le', '-ar', String(DEMOD_RATE), '-ac', '1', '-i', 'pipe:0',
  '-filter_complex', `[0:a]${AUDIO_FILTER},asplit[mobile][radio]`,
  '-map', '[mobile]', '-c:a', 'pcm_s16le', '-f', 's16le', '-flush_packets', '1', 'pipe:3',
  '-map', '[radio]',
  '-c:a', 'libmp3lame', '-b:a', MP3_BITRATE,
  '-ar', String(AUDIO_RATE), '-ac', '1',
  ...liveMp3Output,
];

const atcRtlArgs = (freqHz) => [
  '-f', String(freqHz),
  '-M', 'raw',
  '-s', String(IQ_RATE),
  '-g', String(ATC_GAIN_DB),
  '-l', '0',
  '-F', '9',
  // Inspection measured carriers ~2 ppm low on this dongle.
  '-p', '2',
];

function dualCapture(first, second) {
  const spacing = Math.abs(first - second);
  // Keep DC and the image of either carrier away from both passbands.
  const center = Math.round((first + second) / 2) + (spacing < 160000 ? 150000 : 40000);
  return {
    args: ['-f', String(center), '-s', String(WIDE_RATE), '-g', String(ATC_GAIN_DB), '-p', '2', '-'],
    offsets: [first - center, second - center],
  };
}

function secondChannelHz(firstHz, secondMHz) {
  if (secondMHz == null) return null;
  const hz = Math.round(validateFrequency(secondMHz, ATC_MIN_MHZ, ATC_MAX_MHZ) * 1e6);
  const spacing = Math.abs(hz - firstHz);
  if (!(spacing >= MIN_PAIR_HZ && spacing <= MAX_PAIR_HZ)) {
    throw new InputError('Choose two ATC frequencies 0.002–2.000 MHz apart.');
  }
  return hz;
}

const atcFfmpegArgs = [
  '-hide_banner', '-loglevel', 'error',
  '-f', 's16le', '-ar', String(ATC_AUDIO_RATE), '-ac', '1', '-i', 'pipe:0',
  '-af', 'aresample=44100',
  '-c:a', 'libmp3lame', '-b:a', '64k',
  '-ar', String(AUDIO_RATE), '-ac', '1',
  ...liveMp3Output,
];

const MODES = {
  fm: {
    minMHz: FM_MIN_MHZ,
    maxMHz: FM_MAX_MHZ,
    pcmRate: AUDIO_RATE,
    rtlArgs: fmRtlArgs,
    ffmpegArgs: fmFfmpegArgs,
  },
  atc: {
    minMHz: ATC_MIN_MHZ,
    maxMHz: ATC_MAX_MHZ,
    pcmRate: ATC_AUDIO_RATE,
    rtlArgs: atcRtlArgs,
    ffmpegArgs: atcFfmpegArgs,
  },
};

class InputError extends Error {}

function validateFrequency(value, minMHz, maxMHz) {
  const mhz = typeof value === 'string' ? Number(value) : value;
  if (typeof mhz !== 'number' || !Number.isFinite(mhz)) {
    throw new InputError('Frequency must be a number');
  }
  if (mhz < minMHz || mhz > maxMHz) {
    throw new InputError(`Frequency must be between ${minMHz} and ${maxMHz} MHz`);
  }
  return mhz;
}

function loadAtcChannels(file) {
  let channels;
  try {
    channels = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    if (err instanceof SyntaxError) throw new SyntaxError(`${file}: invalid JSON`, { cause: err });
    throw err;
  }
  if (!Array.isArray(channels)) throw new TypeError(`${file}: expected an array of channels`);
  const seen = new Set();
  return channels.map((entry, index) => {
    const where = `${file}: channel ${index + 1}`;
    if (!Number.isFinite(entry?.frequencyMHz) ||
        entry.frequencyMHz < ATC_MIN_MHZ || entry.frequencyMHz > ATC_MAX_MHZ) {
      throw new RangeError(`${where}: frequencyMHz must be a number from ${ATC_MIN_MHZ} to ${ATC_MAX_MHZ}`);
    }
    const frequencyMHz = Math.round(entry.frequencyMHz * 1e6) / 1e6;
    if (seen.has(frequencyMHz)) throw new RangeError(`${where}: duplicate frequencyMHz`);
    seen.add(frequencyMHz);
    const { type = 'Airband', name = type, heardLive } = entry;
    if (typeof type !== 'string' || !type.trim() || typeof name !== 'string' || !name.trim()) {
      throw new TypeError(`${where}: type and name must be nonempty strings`);
    }
    const channel = { frequencyMHz, type: type.trim(), name: name.trim() };
    if (heardLive !== undefined) {
      if (typeof heardLive !== 'boolean') throw new TypeError(`${where}: heardLive must be a boolean`);
      channel.heardLive = heardLive;
    }
    return channel;
  });
}

module.exports = {
  InputError,
  ATC_CHANNELS: loadAtcChannels(path.join(__dirname, '..', 'atc-channels.json')),
  loadAtcChannels, ATC_MIN_MHZ, ATC_MAX_MHZ, MODES, dualCapture, secondChannelHz, validateFrequency,
  scanArgs: ['-f', `${SCAN_START_MHZ}M:${SCAN_END_MHZ}M:${SCAN_STEP_KHZ}k`,
    '-g', String(GAIN_DB), '-i', '1', '-e', String(SCAN_SECONDS)],
};
