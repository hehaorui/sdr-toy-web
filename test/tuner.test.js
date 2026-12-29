// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const processes = require('node:child_process');
const { Tuner } = require('../src/tuner');

function fakeProcesses(t) {
  const children = [];
  t.mock.method(processes, 'spawn', (command, args) => {
    const child = Object.assign(new PassThrough(), {
      command, args, signals: [],
      stdio: [null, null, null, new PassThrough()],
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
      exitCode: null, signalCode: null,
      kill(signal) {
        this.signals.push(signal);
        if (command === 'rtl_power' && signal === 'SIGTERM') return true;
        this.signalCode = signal;
        this.emit('exit', null, signal);
        this.emit('close', null, signal);
        return true;
      },
    });
    children.push(child);
    return child;
  });
  return children;
}

const nextTurn = () => new Promise(resolve => setImmediate(resolve));

async function stalledReceiver(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  await tuner.tune('atc', 130, 129.995);
  const device = { fd: 42, close: t.mock.fn() };
  tuner.recovery.openReceiver = async () => device;
  const stall = async () => {
    t.mock.timers.tick(4001);
    await nextTurn();
  };
  const finish = code => {
    const helper = children[2];
    helper.exitCode = code;
    helper.emit('exit', code);
    helper.emit('close', code);
  };
  return { children, tuner, device, stall, finish };
}

test('a stalled pair resets after shutdown, keeps listeners and retries only once', async t => {
  const { children, tuner, device, stall, finish } = await stalledReceiver(t);
  const listener = { end: t.mock.fn() };
  tuner.clients.add(listener);
  await stall();
  assert.equal(children[0].signalCode, 'SIGTERM');
  assert.equal(children[1].signalCode, 'SIGTERM');
  assert.equal(children.length, 3);
  assert.match(children[2].command, /usb-reset$/);
  assert.equal(listener.end.mock.callCount(), 0);
  finish(0);
  await tuner.lock;
  assert.equal(device.close.mock.callCount(), 1);
  assert.equal(children[3].command, 'rtl_sdr');
  assert.deepEqual(children[3].args, children[0].args);
  assert.equal(tuner.status().playing, true);
  assert.equal(tuner.status().error, null);
  assert.equal(listener.end.mock.callCount(), 0);
  await stall();
  assert.equal(children.length, 5);
  assert.equal(tuner.status().playing, false);
  assert.match(tuner.status().error, /samples/);
  assert.equal(listener.end.mock.callCount(), 1);
});

test('a failed USB reset releases the handle and does not retry playback', async t => {
  const { tuner, children, device, stall, finish } = await stalledReceiver(t);
  await stall();
  assert.equal(children.length, 3);
  finish(1);
  await tuner.lock;
  assert.equal(device.close.mock.callCount(), 1);
  assert.equal(tuner.status().playing, false);
  assert.match(tuner.status().error, /reset/i);
  assert.equal(children.length, 3);
});

test('a reset timeout releases the tuner lock', async t => {
  const { tuner, children, device, stall } = await stalledReceiver(t);
  t.mock.method(console, 'error', () => {});
  await stall();
  t.mock.timers.tick(10000);
  await tuner.lock;
  assert.equal(children[2].signalCode, 'SIGKILL');
  assert.equal(tuner.status().playing, false);
  assert.equal(device.close.mock.callCount(), 1);
});

test('an unresponsive capture prevents reset and releases the pinned USB descriptor', async t => {
  const { children, tuner, device, stall } = await stalledReceiver(t);
  children[0].kill = () => true;
  const log = t.mock.method(console, 'error', () => {});
  await stall();
  await stall();
  assert.match(log.mock.calls[0].arguments[1].message, /did not exit/);
  assert.equal(device.close.mock.callCount(), 1);
  assert.equal(tuner.status().playing, false);
  assert.equal(children.length, 2);
});

test('Stop, shutdown and retune during USB recovery supersede the old selection', async t => {
  for (const action of ['stop', 'shutdown', 'tune']) {
    await t.test(action, async sub => {
      const { tuner, children, stall, finish } = await stalledReceiver(sub);
      await stall();
      assert.equal(children.length, 3);
      const next = action === 'tune' ? tuner.tune('fm', 93.8) : tuner[action]();
      finish(0);
      await next;
      if (action === 'tune') {
        assert.equal(children.length, 5);
        assert.equal(children[3].command, 'rtl_fm');
        assert.equal(tuner.status().frequencyMHz, 93.8);
        children[3].stdout.write(Buffer.alloc(16384));
        await tuner.stop();
      } else {
        assert.equal(tuner.status().playing, false);
        assert.equal(children.length, 3);
      }
    });
  }
});

test('rapid ATC changes wait for first samples and open only the last requested channel', async t => {
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  await tuner.tune('atc', 130);
  const first = children[0];
  const changes = [tuner.tune('atc', 128)];
  await nextTurn();
  changes.push(tuner.tune('atc', 129), tuner.tune('atc', 131));
  await nextTurn();
  assert.deepEqual(first.signals, []);
  first.stdout.write(Buffer.alloc(16384));
  await Promise.all(changes);
  assert.deepEqual(first.signals, ['SIGTERM']);
  assert.equal(children.length, 4);
  assert.equal(children[2].args[1], '131000000');
  children[2].stdout.write(Buffer.alloc(16384));
  await tuner.stop();
});

test('a receiver without samples cannot leave playback stuck on air', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  for (const started of [false, true]) {
    await tuner.tune('atc', 130, 129.995);
    const radio = children.at(-2);
    if (started) {
      t.mock.timers.tick(2500);
      radio.stdout.write(Buffer.alloc(16384));
      t.mock.timers.tick(2500);
      assert.equal(tuner.status().playing, true);
    }
    t.mock.timers.tick(5000);
    await nextTurn();
    assert.equal(tuner.status().playing, false);
    assert.match(tuner.status().error, /rtl_sdr.*samples/i);
    assert.equal(radio.signalCode, 'SIGTERM');
  }
  await tuner.tune('atc', 131);
  children.at(-2).stdout.write(Buffer.alloc(16384));
  await tuner.stop();
});

test('a silent startup cannot hold a retune forever or reopen a still-owned device', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  await tuner.tune('atc', 130);
  const radio = children[0];
  radio.kill = () => true;
  const retune = assert.rejects(tuner.tune('atc', 128), /did not exit/);
  await nextTurn();
  t.mock.timers.tick(5000);
  await nextTurn();
  t.mock.timers.tick(5000);
  await retune;
  await assert.rejects(tuner.tune('atc', 129), /not exited/);
  assert.equal(children.length, 2);
  radio.signalCode = 'SIGKILL';
  radio.emit('exit', null, 'SIGKILL');
  await tuner.tune('atc', 131);
  children[2].stdout.write(Buffer.alloc(16384));
  await tuner.stop();
});

test('a scan ignoring cancellation cannot block the next ATC channel', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  tuner.scan();
  await nextTurn();
  const next = tuner.tune('atc', 130);
  t.mock.timers.tick(5000);
  await nextTurn();
  assert.equal(tuner.status().scanning, false);
  await next;
  assert.equal(children[0].signalCode, 'SIGKILL');
  assert.equal(children[1].command, 'rtl_fm');
  children[1].stdout.write(Buffer.alloc(16384));
  await tuner.stop();
});

test('a timed out FM scan releases USB before resuming the previous channel', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  await tuner.tune('atc', 131);
  children[0].stdout.write(Buffer.alloc(16384));
  tuner.scan();
  await nextTurn();
  t.mock.timers.tick(10000);
  await nextTurn();
  t.mock.timers.tick(3000);
  await nextTurn();
  assert.equal(tuner.status().playing, true);
  assert.match(tuner.status().error, /timed out/);
  assert.equal(children[3].command, 'rtl_fm');
  children[3].stdout.write(Buffer.alloc(16384));
  await tuner.stop();
});

test('a tune cancels a queued or starting scan without blocking the next scan', async (t) => {
  for (const duringStop of [false, true]) {
    const tuner = new Tuner();
    t.mock.method(tuner, 'startAudioLocked', () => {});
    const scan = t.mock.method(tuner, 'runRtlPower', async () => {});
    tuner.scan();
    if (duringStop) await Promise.resolve();
    await tuner.tune('fm', 93.8);
    assert.equal(tuner.status().scanning, false);
    assert.equal(scan.mock.callCount(), 0);
    tuner.scan();
    await tuner.lock;
    assert.equal(scan.mock.callCount(), 1);
  }
});

test('a retune waits for the radio to exit after an encoder failure', async (t) => {
  const children = fakeProcesses(t);
  const tuner = new Tuner();
  await tuner.tune('fm', 93.8);
  const [radio, encoder] = children;
  radio.kill = () => true;
  encoder.exitCode = 1;
  encoder.emit('exit', 1);
  assert.equal(tuner.status().playing, false);
  const next = tuner.tune('fm', 95);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(children.length, 2);
  radio.signalCode = 'SIGTERM';
  radio.emit('exit', null, 'SIGTERM');
  await next;
  assert.equal(children.length, 4);
  assert.equal(tuner.status().playing, true);
});
