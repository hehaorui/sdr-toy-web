// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveStream } from '../public/live-stream.mjs';

function webAudio(t) {
  const contexts = [];
  const buffers = [];
  const outputs = [];
  const previous = globalThis.AudioContext;
  globalThis.AudioContext = class {
    currentTime = 1;
    state = 'suspended';
    constructor() { contexts.push(this); }
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createBuffer(channels, size, rate) {
      const samples = new Float32Array(size);
      return { duration: size / rate, getChannelData: () => samples };
    }
    createBufferSource() {
      return {
        connect(output) { outputs.push(output); },
        start(time) { this.time = time; buffers.push(this); },
        stop() { this.stopped = true; },
      };
    }
  };
  t.after(() => {
    if (previous) globalThis.AudioContext = previous;
    else delete globalThis.AudioContext;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    const body = new ReadableStream({
      start(controller) { requests.push({ url, signal, controller }); },
    });
    return new Response(body, { headers: { 'X-Audio-Sample-Rate': '12000' } });
  });
  const player = {};
  const stream = new LiveStream(player, () => {});
  t.after(() => stream.close());
  return { contexts, buffers, outputs, requests, player, stream };
}

const flushed = () => new Promise(resolve => setImmediate(resolve));

test('PCM retunes keep the unlocked output, cancel queued speech and ignore late samples', async t => {
  const { contexts, buffers, outputs, requests, stream } = webAudio(t);
  stream.volume = 0.25;
  stream.start('/stream?mode=atc&f=130');
  assert.equal(contexts[0]?.state, 'running');
  await flushed();
  assert.match(requests[0].url, /format=pcm/);
  requests[0].controller.enqueue(Uint8Array.of(0));
  requests[0].controller.enqueue(Uint8Array.of(128, 0, 64, 255));
  await flushed();
  assert.deepEqual([...buffers.at(-1).buffer.getChannelData(0)], [-1, 0.5]);
  const old = buffers.at(-1);
  stream.start('/stream?mode=atc&f=131');
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(old.stopped, true);
  await flushed();
  const count = buffers.length;
  requests[0].controller.enqueue(Uint8Array.of(0, 64));
  requests[1].controller.enqueue(Uint8Array.of(0, 32));
  await flushed();
  assert.equal(contexts.length, 1);
  assert.equal(buffers.length, count + 1);
  assert.equal(buffers.at(-1).buffer.getChannelData(0)[0], 0.25);
  assert.equal(outputs.at(-1).gain.value, 0.25);
  stream.volume = 0;
  assert.equal(outputs.at(-1).gain.value, 0);
  stream.close();
  assert.equal(requests[1].signal.aborted, true);
  assert.equal(contexts[0].state, 'closed');
});

test('PCM playback schedules contiguous samples but drops a stale backlog', async t => {
  const { stream, requests, buffers } = webAudio(t);
  stream.start('/stream?mode=atc&f=129');
  await flushed();
  for (let i = 0; i < 12; ++i) requests[0].controller.enqueue(new Uint8Array(2400));
  await flushed();
  const scheduled = buffers.filter(b => b.buffer.duration === 0.1);
  assert.equal(scheduled[1].time, scheduled[0].time + 0.1);
  assert.equal(scheduled[0].stopped, true);
  assert.ok(scheduled.at(-1).time < 1.6);
  const burst = new Uint8Array(48000);
  burst[burst.length - 1] = 64;
  requests[0].controller.enqueue(burst);
  await flushed();
  const latest = buffers.at(-1);
  assert.ok(latest.time + latest.buffer.duration < 1.6);
  assert.equal(latest.buffer.getChannelData(0).at(-1), 0.5);
});

test('a dropped PCM connection retains the unlocked context for reconnection', async t => {
  const { stream, requests, contexts, buffers } = webAudio(t);
  const url = '/stream?mode=atc&f=131';
  stream.start(url);
  await flushed();
  requests[0].controller.enqueue(new Uint8Array(2400));
  await flushed();
  requests[0].controller.error(new TypeError('connection lost'));
  await flushed();
  assert.equal(contexts[0].state, 'running');
  stream.start(url);
  await flushed();
  requests[1].controller.enqueue(Uint8Array.of(0, 64));
  await flushed();
  assert.equal(contexts.length, 1);
  assert.equal(buffers.at(-1).buffer.getChannelData(0)[0], 0.5);
});

function media(t, supportedType = 'audio/mpeg') {
  const previous = globalThis.MediaSource;
  const sources = [];
  globalThis.MediaSource = class extends EventTarget {
    static isTypeSupported(type) { return type === supportedType; }
    buffer = new EventTarget();
    addSourceBuffer() { return this.buffer; }
  };
  t.after(() => {
    if (previous) globalThis.MediaSource = previous;
    else delete globalThis.MediaSource;
  });
  t.mock.method(URL, 'createObjectURL', (source) => `blob:${sources.push(source)}`);
  const player = { currentTime: 0 };
  const played = [];
  const stream = new LiveStream(player, () => played.push(player.src));
  t.after(() => stream.close());
  return { stream, sources, played };
}

test('plays the first live chunk before EOF and waits for the decoder between appends', async (t) => {
  const { stream, sources } = media(t);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(1));
      controller.enqueue(Uint8Array.of(2));
    },
  });
  t.mock.method(globalThis, 'fetch', async () => new Response(body));
  stream.start('/stream?mode=fm&f=93.8');
  const { buffer } = sources[0];
  const received = [];
  buffer.buffered = { length: 0 };
  buffer.appendBuffer = bytes => received.push(...bytes);
  sources[0].dispatchEvent(new Event('sourceopen'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, [1]);
  buffer.dispatchEvent(new Event('updateend'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, [1, 2]);
});

test('a late response from the previous station cannot replace the new audio', async (t) => {
  const { stream, sources, played } = media(t);
  let finish;
  let request;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    request = options.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  stream.start('/stream?mode=atc&f=129');
  sources[0].dispatchEvent(new Event('sourceopen'));
  stream.start('/stream?mode=atc&f=130');
  finish({ ok: false });
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(request.aborted, true);
  assert.deepEqual(played, ['blob:1', 'blob:2']);
});

test('a failed incremental decoder falls back once to the selected MP3 stream', async (t) => {
  const { stream, sources, played } = media(t);
  const url = '/stream?mode=fm&f=93.8';
  stream.start(url);
  sources[0].addSourceBuffer = () => { throw new Error('decoder unavailable'); };
  sources[0].dispatchEvent(new Event('sourceopen'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(played, ['blob:1', url]);
  assert.equal(stream.fallback(), false);
});

test('MP4-only playback starts at the live edge and retains the raw MP3 fallback', async (t) => {
  const { stream, sources, played } = media(t, 'audio/mp4; codecs="mp3"');
  const url = '/stream?mode=atc&f=131';
  let requested;
  t.mock.method(globalThis, 'fetch', async path => {
    requested = path;
    return new Response('legacy stream', { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  stream.start(url);
  sources[0].dispatchEvent(new Event('sourceopen'));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(requested, `${url}&format=mp4`);
  assert.equal(sources[0].buffer.mode, 'sequence');
  assert.deepEqual(played, ['blob:1', url]);
});
