// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadAtcChannels } = require('../src/radio-config');
const { ATC_CHANNELS, ATC_MIN_MHZ, ATC_MAX_MHZ, validateFrequency, createServer, Tuner } = require('../server');
const { Mp3Fragments } = require('../src/mp3-fragments');

test('validates ATC frequencies against the airband range', () => {
  assert.equal(validateFrequency(118, ATC_MIN_MHZ, ATC_MAX_MHZ), 118);
  assert.equal(validateFrequency('130.123', ATC_MIN_MHZ, ATC_MAX_MHZ), 130.123);
  assert.throws(() => validateFrequency(117.975, ATC_MIN_MHZ, ATC_MAX_MHZ), /between 118 and 137 MHz/);
  assert.throws(() => validateFrequency(137.1, ATC_MIN_MHZ, ATC_MAX_MHZ), /between 118 and 137 MHz/);
  assert.throws(() => validateFrequency('abc', ATC_MIN_MHZ, ATC_MAX_MHZ), /must be a number/);
});

function channelFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atc-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  return path.join(dir, 'atc-channels.json');
}

test('a missing or empty preset list supplies no channels', t => {
  const file = channelFile(t);
  assert.deepEqual(loadAtcChannels(file), []);
  fs.writeFileSync(file, '[]');
  assert.deepEqual(loadAtcChannels(file), []);
});

test('local presets retain service labels, order and optional metadata without exposing extra fields', t => {
  const file = channelFile(t);
  const labeled = { frequencyMHz: 130.123, type: 'Test', name: 'A & B', heardLive: true };
  fs.writeFileSync(file, JSON.stringify([
    { ...labeled, notes: 'private' }, { frequencyMHz: 129, heardLive: false }, { frequencyMHz: 137 },
  ]));
  assert.deepEqual(loadAtcChannels(file), [
    labeled,
    { frequencyMHz: 129, type: 'Airband', name: 'Airband', heardLive: false },
    { frequencyMHz: 137, type: 'Airband', name: 'Airband' },
  ]);
});

test('invalid preset files identify the file and reject ambiguous or unusable channels', t => {
  const file = channelFile(t);
  for (const [source, reason] of [
    ['[', /invalid JSON/], ['{}', /array/], ['[null]', /channel 1: frequencyMHz/],
    ['[{"frequencyMHz":138}]', /frequencyMHz/], ['[{"frequencyMHz":"130"}]', /frequencyMHz/],
    ['[{"frequencyMHz":130},{"frequencyMHz":130.0000001}]', /channel 2: duplicate/],
    ['[{"frequencyMHz":130,"name":" "}]', /name/], ['[{"frequencyMHz":130,"type":2}]', /type/],
    ['[{"frequencyMHz":130,"heardLive":1}]', /heardLive/],
  ]) {
    fs.writeFileSync(file, source);
    assert.throws(() => loadAtcChannels(file), err => err.message.includes(file) && reason.test(err.message));
  }
});

test('serves both subpages and validates API input', async (t) => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const atcPage = await fetch(`${base}/atc`);
  assert.equal(atcPage.status, 200);
  assert.match(await atcPage.text(), /id="channelList"/);

  const fmPage = await fetch(`${base}/fm`);
  assert.equal(fmPage.status, 200);
  assert.match(await fmPage.text(), /FM Radio/);

  const root = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get('location'), '/atc');

  const status = await (await fetch(`${base}/api/status`)).json();
  assert.deepEqual(status.channels, ATC_CHANNELS);
  assert.equal((await fetch(`${base}/atc-channels.json`)).status, 404);
  assert.equal(status.playing, false);

  const badTune = await fetch(`${base}/api/atc/tune`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ frequencyMHz: 200 }),
  });
  assert.equal(badTune.status, 400);
  assert.match((await badTune.json()).error, /between 118 and 137 MHz/);

  const badStream = await fetch(`${base}/stream?mode=shortwave`);
  assert.equal(badStream.status, 400);
});

function box(type, payload) {
  const data = Buffer.alloc(8 + payload.length);
  data.writeUInt32BE(data.length);
  data.write(type, 4);
  data.write(payload, 8);
  return data;
}

test('PCM clients receive only samples for their tune and never MP3 bytes', async t => {
  const tuner = new Tuner();
  const server = createServer(tuner);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { tuner.closeStreamClients(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/stream?mode=atc&f=130&f2=129.995`;
  const mobile = await fetch(`${url}&format=pcm`);
  const desktop = await fetch(url);
  assert.equal(mobile.headers.get('x-audio-sample-rate'), '12000');
  const samples = Buffer.from([0, 128, 255, 127]);
  tuner.broadcast({ pcm: Buffer.from([1, 2]) }, 'atc', 130000000);
  tuner.broadcast({ pcm: samples }, 'atc', 130000000, 129995000);
  tuner.broadcast({ mdat: box('mdat', 'mp3') }, 'atc', 130000000, 129995000);
  tuner.closeStreamClients();
  assert.deepEqual(Buffer.from(await mobile.arrayBuffer()), samples);
  assert.equal(await desktop.text(), 'mp3');
});

test('status preserves a boundary pair for stream requests and mode changes close it', async (t) => {
  const tuner = new Tuner();
  t.mock.method(tuner, 'startAudioLocked', () => {});
  const server = createServer(tuner);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { tuner.closeStreamClients(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const gap of [1999, 2000, 2001, 1999999, 2000000, 2000001]) {
    const pair = { frequencyMHz: 130.0004, secondFrequencyMHz: (130000400 + gap) / 1e6 };
    const response = await fetch(`${base}/api/atc/tune`, { method: 'POST', body: JSON.stringify(pair) });
    if (gap === 1999 || gap === 2000001) {
      assert.equal(response.status, 400);
      continue;
    }
    const status = await response.json();
    assert.equal(status.frequencyMHz, pair.frequencyMHz);
    assert.equal(status.secondFrequencyMHz, pair.secondFrequencyMHz);
    const audio = await fetch(`${base}/stream?mode=atc&f=${status.frequencyMHz}&f2=${status.secondFrequencyMHz}`);
    assert.equal(audio.status, 200);
    tuner.broadcast({ mdat: box('mdat', 'mix') }, 'atc', 130000400, 130000400 + gap);
    await tuner.tune('fm', 93.8);
    assert.equal(tuner.clients.size, 0);
    assert.equal(await audio.text(), 'mix');
  }
});

test('controls reject foreign origins and distinguish client errors from receiver failures', async (t) => {
  const tuner = new Tuner();
  const server = createServer(tuner);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, origin, body) => fetch(base + path, { method: 'POST', headers: { origin }, body });
  for (const origin of ['null', 'https://unrelated.invalid', base.replace('http:', 'https:')]) {
    assert.equal((await post('/api/stop', origin)).status, 403);
  }
  assert.equal((await post('/api/stop', base)).status, 200);
  for (const body of ['null', '{', 'x'.repeat(4097)]) {
    assert.equal((await post('/api/fm/tune', base, body)).status, 400);
  }
  t.mock.method(tuner, 'startAudioLocked', () => { throw new Error('private receiver error'); });
  const log = t.mock.method(console, 'error', () => {});
  const response = await post('/api/fm/tune', base, '{"frequencyMHz":93.8}');
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /private receiver/);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(tuner.status().playing, false);
});

test('changing only the second channel replaces the mix and rejects invalid pairs without retuning', async (t) => {
  const tuner = new Tuner();
  t.mock.method(tuner, 'startAudioLocked', () => {});
  const server = createServer(tuner);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    tuner.closeStreamClients();
    server.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const tune = secondFrequencyMHz => fetch(`${base}/api/atc/tune`, {
    method: 'POST',
    body: JSON.stringify({ frequencyMHz: 130, secondFrequencyMHz }),
  });
  const url = `${base}/stream?mode=atc&f=130.000`;
  assert.equal((await (await tune(129.995)).json()).secondFrequencyMHz, 129.995);
  const previous = await fetch(`${url}&f2=129.995`);
  const next = await fetch(`${url}&f2=130.002`);
  tuner.broadcast({ mdat: box('mdat', 'first') }, 'atc', 130000000, 129995000);
  assert.equal((await tune(130.002)).status, 200);
  for (const invalid of [130, 130.001, 132.001, 138, 'not a frequency']) {
    assert.equal((await tune(invalid)).status, 400);
  }
  assert.equal((await fetch(`${url}&f2=118`)).status, 400);
  const status = await (await fetch(`${base}/api/status`)).json();
  assert.equal(status.secondFrequencyMHz, 130.002);
  tuner.broadcast({ mdat: box('mdat', 'second') }, 'atc', 130000000, 130002000);
  assert.equal((await (await tune()).json()).secondFrequencyMHz, null);
  tuner.broadcast({ mdat: box('mdat', 'single') }, 'atc', 130000000);
  tuner.closeStreamClients();
  assert.equal(await previous.text(), 'first');
  assert.equal(await next.text(), 'second');
});

test('one fragmented encoder serves raw MP3 and a late MP4 listener across split reads', async (t) => {
  const tuner = new Tuner();
  const server = createServer(tuner);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    tuner.closeStreamClients();
    server.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/stream?mode=fm&f=93.8`;
  const raw = await fetch(url);
  const init = Buffer.concat([box('ftyp', 'iso5'), box('moov', 'init')]);
  const parts = Array.from('abcdef', id => Buffer.concat([box('moof', id), box('mdat', id)]));
  const parser = new Mp3Fragments();
  const feed = data => {
    for (const fragment of parser.push(data)) tuner.broadcast(fragment, 'fm', 93800000);
  };
  const first = Buffer.concat([init, ...parts.slice(0, 4)]);
  for (let i = 0; i < first.length; i += 3) feed(first.subarray(i, i + 3));
  const late = await fetch(`${url}&format=mp4`);
  feed(Buffer.concat(parts.slice(4)));
  tuner.closeStreamClients();

  assert.equal(raw.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await raw.text(), 'abcdef');
  assert.equal(late.headers.get('content-type'), 'audio/mp4');
  assert.deepEqual(Buffer.from(await late.arrayBuffer()), Buffer.concat([init, ...parts.slice(1)]));
});

test('rejects malformed encoder output instead of accumulating unbounded input', () => {
  const parser = new Mp3Fragments();
  assert.throws(() => [...parser.push(Buffer.alloc(8, 255))], /Invalid audio box size/);
});
