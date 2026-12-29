// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const processes = require('node:child_process');
const { scanArgs } = require('./radio-config');

function summarizeError(text) {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    lines.find((line) => /fail|error|busy|no supported|not found/i.test(line)) ||
    lines[lines.length - 1] ||
    ''
  );
}

async function terminate(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  return new Promise((resolve, reject) => {
    const done = (error) => {
      clearTimeout(force);
      clearTimeout(deadline);
      child.off('exit', exited);
      child.off('error', done);
      if (error) reject(error);
      else resolve();
    };
    const exited = () => done();
    const force = setTimeout(() => child.kill('SIGKILL'), 1200);
    const deadline = setTimeout(() => done(new Error('Radio process did not exit')), 3000);
    child.once('exit', exited);
    child.once('error', done);
    child.kill('SIGTERM');
  });
}

function watchSamples(rtl, onStall) {
  let timer;
  let finish;
  const ready = new Promise(resolve => {
    const stalled = () => {
      resolve();
      onStall();
    };
    const reset = () => {
      clearTimeout(timer);
      timer = setTimeout(stalled, 4000);
      timer.unref();
    };
    finish = () => {
      clearTimeout(timer);
      rtl.stdout.off('data', reset);
      resolve();
    };
    reset();
    rtl.stdout.once('data', () => resolve());
    rtl.stdout.on('data', reset);
    rtl.once('exit', finish);
    rtl.once('error', finish);
  });

  return async () => {
    // Drain IQ until USB setup finishes, even if the old decoder is blocked.
    rtl.stdout.unpipe();
    rtl.stdout.resume();
    await ready;
    finish();
    await terminate(rtl);
  };
}

class RadioProcess {
  start(command, args, stdio = ['ignore', 'pipe', 'pipe']) {
    if (this.child) throw new Error('Previous receiver has not exited');
    const child = processes.spawn(command, args, { stdio });
    this.child = child;
    child.once('close', () => {
      if (this.child === child) this.child = null;
    });
    child.once('exit', () => { this.child = null; });
    return child;
  }

  async scan(outPath) {
    const proc = this.start('rtl_power', [...scanArgs, outPath], ['ignore', 'ignore', 'pipe']);
    let stderr = '';
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      this.cancelScan();
    }, 10000);
    try {
      await new Promise((resolve, reject) => {
        this.cancelScan = () => {
          this.cancelScan = null;
          clearTimeout(timeout);
          terminate(proc).then(resolve, reject);
        };
        proc.stderr.on('data', (data) => { stderr = (stderr + data).slice(-1200); });
        proc.once('error', reject);
        proc.once('close', (code, signal) => {
          if (signal || code === 0) resolve();
          else reject(new Error(summarizeError(stderr) || `rtl_power exited with code ${code}`));
        });
      });
      if (timedOut) throw new Error('rtl_power timed out');
    } finally {
      clearTimeout(timeout);
      this.cancelScan = null;
    }
  }
}

module.exports = { RadioProcess, watchSamples, terminate, summarizeError };
