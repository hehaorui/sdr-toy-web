// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Airband, RATE, IQ_RATE, WIDE_RATE } = require('../src/airband');
const native = require(`../build/airband-${process.platform}-${process.arch}.node`);

test('native boundary rejects invalid frames and starts each tuner with silent history', () => {
  const processFrame = native.create();
  assert.throws(() => processFrame('not IQ'), TypeError);
  assert.throws(() => processFrame(Buffer.alloc(native.frameBytes - 1)), TypeError);
  assert.throws(() => processFrame(Buffer.alloc(native.frameBytes + 1)), TypeError);

  const iq = transmission([strong]);
  processFrame(iq.subarray(0, native.frameBytes));
  const silence = Buffer.alloc(native.frameBytes);
  assert.ok(processFrame(silence).some((sample) => sample !== 0));
  assert.deepEqual(native.create()(silence), Buffer.alloc(256 * 2));
});

function transmission(segments) {
  let seed = 71;
  const noise = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 2 ** 32 - 0.5) * 380;
  };
  const iq = Buffer.alloc(segments.length * IQ_RATE * 4);
  let offset = 0;
  for (const { strength, carrier, tone } of segments) {
    for (let i = 0; i < IQ_RATE; i++) {
      const t = 2 * Math.PI * i / IQ_RATE;
      const amplitude = strength * (1 + 0.55 * Math.sin(tone * t));
      iq.writeInt16LE(Math.round(amplitude * Math.cos(carrier * t) + noise()), offset);
      iq.writeInt16LE(Math.round(amplitude * Math.sin(carrier * t) + noise()), offset + 2);
      offset += 4;
    }
  }
  return iq;
}

async function receive(iq, chunkSize = iq.length, offsets) {
  const receiver = new Airband(offsets);
  const chunks = [];
  receiver.on('data', (chunk) => chunks.push(chunk));
  const ended = new Promise((resolve, reject) => {
    receiver.once('end', resolve);
    receiver.once('error', reject);
  });
  for (let i = 0; i < iq.length; i += chunkSize) {
    receiver.write(iq.subarray(i, i + chunkSize));
  }
  receiver.end();
  await ended;
  const pcm = Buffer.concat(chunks);
  return new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2);
}

function toneLevel(samples, hz) {
  let i = 0;
  let q = 0;
  let energy = 0;
  for (const [n, sample] of samples.entries()) {
    const phase = 2 * Math.PI * hz * n / RATE;
    i += sample * Math.cos(phase);
    q += sample * Math.sin(phase);
    energy += sample ** 2;
  }
  const power = 2 * (i * i + q * q) / samples.length;
  return { rms: Math.sqrt(power / samples.length), fraction: power / energy };
}

const weak = { strength: 210, carrier: 211.3, tone: 750 };
const strong = { strength: 10500, carrier: -309.7, tone: 1100 };

test('a single tune follows alternating AM replies out to both 10 kHz edges', async () => {
  const offsets = [-4852, 2220, -4936, 5000, -5000, 6800, -8375, 10000, -10000];
  const turns = offsets.flatMap(carrier => [strong, { ...weak, carrier, tone: 2700 }]);
  const pcm = await receive(transmission(turns), 1031);
  assert.equal(pcm.length, Math.floor(turns.length * RATE / 256) * 256);
  for (const [index, turn] of turns.entries()) {
    const start = index * RATE;
    const level = toneLevel(pcm.subarray(start + 720, start + 3120), turn.tone);
    assert.ok(level.fraction > 0.75 && level.rms > 800, `${turn.carrier} Hz: ${JSON.stringify(level)}`);
  }
});

test('a stronger bare carrier or an adjacent AM sideband cannot hide a weak reply', async () => {
  for (const [carrier, blocker, strength, pitch] of [
    [-4852, -100, 400, 0],
    [0, 6800, 5000, 2000],
    [-8375, 11800, 5000, 2000],
  ]) {
    const iq = transmission([{ ...weak, carrier }]);
    for (let n = 0; n < IQ_RATE; n++) {
      const t = 2 * Math.PI * n / IQ_RATE;
      const level = strength * (1 + 0.5 * Math.sin(pitch * t));
      iq.writeInt16LE(iq.readInt16LE(4 * n) + Math.round(level * Math.cos(blocker * t)), 4 * n);
      iq.writeInt16LE(iq.readInt16LE(4 * n + 2) + Math.round(level * Math.sin(blocker * t)), 4 * n + 2);
    }
    const pcm = await receive(iq);
    const reply = toneLevel(pcm.subarray(1200, 10800), weak.tone);
    assert.ok(reply.fraction > 0.75 && reply.rms > 800, `${blocker} Hz: ${JSON.stringify(reply)}`);
  }
});

function wideSignal([a, b]) {
  const period = WIDE_RATE / 100;
  const iq = Buffer.alloc(2 * WIDE_RATE * 1.5);
  for (let part = 0; part < 3; part++) {
    const cycle = Buffer.alloc(2 * period);
    for (let i = 0; i < period; i++) {
      const t = 2 * Math.PI * i / WIDE_RATE;
      const first = part === 1 ? 0 : 42 * (1 + 0.55 * Math.sin(600 * t));
      const second = part === 0 ? 0 : 3 * (1 + 0.55 * Math.sin(900 * t));
      const x = (a - 100) * t;
      const y = (b + 200) * t;
      cycle[2 * i] = Math.round(127.5 + first * Math.cos(x) + second * Math.cos(y));
      cycle[2 * i + 1] = Math.round(127.5 + first * Math.sin(x) + second * Math.sin(y));
    }
    iq.fill(cycle, part * WIDE_RATE, (part + 1) * WIDE_RATE);
  }
  return iq;
}

test('one wide capture delivers a loud call and weak reply in mono at close and wide spacing', async () => {
  for (const offsets of [[-151000, -149000], [-147500, -152500], [-1040000, 960000]]) {
    const pcm = await receive(wideSignal(offsets), 32767, offsets);
    assert.equal(pcm.length, 70 * 256);
    const call = toneLevel(pcm.subarray(1200, 5400), 600);
    const reply = toneLevel(pcm.subarray(6720, 11400), 900);
    assert.ok(call.fraction > 0.8 && reply.fraction > 0.8, `${offsets}: ${call.fraction}, ${reply.fraction}`);
    assert.ok(reply.rms > call.rms / 3, 'weak reply suppressed');
    if (Math.abs(offsets[1] - offsets[0]) > 10000) {
      const both = pcm.subarray(13800, 16800);
      assert.ok(toneLevel(both, 600).fraction > 0.15 && toneLevel(both, 900).fraction > 0.15);
    }
  }
});

test('recovers a weak off-frequency AM tone above noise even with split IQ pairs', async () => {
  const iq = transmission([weak]);
  const pcm = await receive(iq, 317);
  assert.deepEqual(pcm, await receive(iq));
  const level = toneLevel(pcm.subarray(RATE / 10, RATE * 0.9), weak.tone);
  assert.ok(level.fraction > 0.8, `tone power fraction ${level.fraction}`);
});

test('levels a 34 dB handoff and recovers the weak reply within 60 ms', async () => {
  const pcm = await receive(transmission([weak, strong, weak]));
  const first = toneLevel(pcm.subarray(1200, 10800), weak.tone);
  const loud = toneLevel(pcm.subarray(12720, 13920), strong.tone);
  const reply = toneLevel(pcm.subarray(24720, 25920), weak.tone);
  assert.ok(loud.fraction > 0.95 && reply.fraction > 0.75);
  assert.ok(Math.abs(20 * Math.log10(loud.rms / first.rms)) < 4);
  assert.ok(Math.abs(20 * Math.log10(reply.rms / first.rms)) < 2);
  assert.ok(pcm.every((x) => Math.abs(x) < 26000), 'transient overload');
});

test('does not raise empty-channel noise to speech volume', async () => {
  const pcm = await receive(transmission([{ strength: 0, carrier: 0, tone: 0 }]));
  const rms = Math.sqrt(pcm.reduce((sum, x) => sum + x * x, 0) / pcm.length);
  assert.ok(rms < 250, `noise RMS ${rms}`);
});

test('keeps weak offset speech clear of hiss during pauses on the same carrier', async () => {
  const pause = { strength: 85, carrier: -4715, tone: 0 };
  const pcm = await receive(transmission([pause, { ...pause, tone: 700 }, pause]));
  const middle = index => pcm.subarray(index * RATE + 1200, index * RATE + 10800);
  const rms = samples => Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
  const tone = toneLevel(middle(1), 700);
  assert.ok(tone.rms > 2800 && tone.fraction > 0.9, 'lost the weak modulation');
  assert.ok(tone.rms > 8 * Math.max(rms(middle(0)), rms(middle(2))), 'hiss too close to speech');
});

test('rejects a one-sided whistle without suppressing that pitch in the next AM reply', async () => {
  const pitch = 2000;
  const iq = transmission([weak, { ...weak, carrier: -310, tone: pitch }]);
  for (let n = 0; n < IQ_RATE; n++) {
    const phase = 2 * Math.PI * (weak.carrier + pitch) * n / IQ_RATE;
    iq.writeInt16LE(iq.readInt16LE(4 * n) + Math.round(145 * Math.cos(phase)), 4 * n);
    iq.writeInt16LE(iq.readInt16LE(4 * n + 2) + Math.round(145 * Math.sin(phase)), 4 * n + 2);
  }

  const pcm = await receive(iq);
  const first = pcm.subarray(RATE / 4, RATE * 0.9);
  const reply = pcm.subarray(RATE * 1.06, RATE * 1.16);
  const settled = pcm.subarray(RATE * 1.5, RATE * 1.9);
  const desired = toneLevel(first, weak.tone).rms;
  assert.ok(toneLevel(first, pitch).rms < desired / 8, 'insufficient whistle rejection');
  assert.ok(toneLevel(reply, pitch).rms > toneLevel(settled, pitch).rms * 0.8, 'stale suppression on reply');
});

test('recovers changing weak AM modulation instead of amplifying uncorrelated noise', async () => {
  const silent = { strength: 0, carrier: 0, tone: 0 };
  const iq = transmission([silent, silent, silent]);
  const reference = new Float64Array(3 * RATE);
  const hop = 256;
  for (let n = 0; n < iq.length / 4; n++) {
    const second = Math.floor(n / IQ_RATE);
    const t = (n % IQ_RATE) / IQ_RATE;
    const syllable = Math.sin(Math.PI * ((3 * t) % 1)) ** 2;
    const pitch = 2 * Math.PI * (RATE / 62 * t + 24 * t * t);
    const modulation = syllable * (0.28 * Math.sin(2 * pitch) +
      0.16 * Math.sin(3 * pitch) + 0.09 * Math.sin(6 * pitch));
    if (n % (IQ_RATE / RATE) === 0) reference[n * RATE / IQ_RATE] = modulation;
    const carrier = 2 * Math.PI * (second - 1.25) * RATE / 29 * t;
    const level = 65 * (1 + modulation);
    const offset = 4 * n;
    iq.writeInt16LE(Math.round(iq.readInt16LE(offset) + level * Math.cos(carrier)), offset);
    iq.writeInt16LE(Math.round(iq.readInt16LE(offset + 2) + level * Math.sin(carrier)), offset + 2);
  }

  const pcm = await receive(iq);
  let dot = 0, signal = 0, output = 0;
  for (let n = hop; n < pcm.length - hop; n++) {
    const sample = pcm[n + hop];
    dot += sample * reference[n];
    signal += reference[n] ** 2;
    output += sample ** 2;
  }
  const recovered = dot * dot / (signal * output);
  assert.ok(recovered > 0.057, `recovered modulation power fraction ${recovered}`);
});
