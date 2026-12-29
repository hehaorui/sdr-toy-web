// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { watchSamples } = require('./radio-process');

class UsbRecovery {
  retryAfter = 0;

  watch(tuner, handle, command) {
    return watchSamples(handle.rtl, () => {
      if (handle.closing || handle.failed) return;
      tuner.withLock(() => this.recoverLocked(tuner, handle, command));
    });
  }

  async openReceiver(rtl) {
    if (process.platform !== 'linux' || !rtl.pid) return null;
    const dir = `/proc/${rtl.pid}/fd`;
    const matches = [];
    for (const fd of await fs.readdir(dir)) {
      const file = `${dir}/${fd}`;
      if (/^\/dev\/bus\/usb\/\d{3}\/\d{3}$/.test(await fs.readlink(file))) matches.push(file);
    }
    if (matches.length !== 1 || rtl.exitCode !== null || rtl.signalCode !== null) return null;
    return fs.open(matches[0], 'r+');
  }

  async reset(radio, device) {
    this.retryAfter = performance.now() + 60000;
    const helper = radio.start(path.join(__dirname, '..', 'build/usb-reset'), [], [device.fd, 'ignore', 'inherit']);
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort();
      helper.kill('SIGKILL');
    }, 10000);
    try {
      const [code] = await once(helper, 'exit', { signal: deadline.signal });
      return code === 0;
    } finally {
      clearTimeout(timer);
    }
  }

  async attempt(tuner, rtl, wanted) {
    let device;
    try {
      if (!rtl.stdout.isPaused() && performance.now() >= this.retryAfter) {
        device = await this.openReceiver(rtl);
      }
    } catch (err) {
      console.error('Cannot identify the stalled receiver:', err);
    }
    try {
      await tuner.stopAudioLocked();
      if (!device || !wanted()) return false;
      return await this.reset(tuner.radio, device);
    } finally {
      await device?.close();
    }
  }

  async recoverLocked(tuner, handle, command) {
    const wanted = () => tuner.playing && !tuner.scanning && tuner.mode === handle.mode &&
      tuner.frequencyHz === handle.frequencyHz && tuner.secondFrequencyHz === handle.secondFrequencyHz;
    if (tuner.audio !== handle || handle.failed || !wanted()) return;
    tuner.error = 'No radio samples. Trying to recover the USB receiver…';
    try {
      if (await this.attempt(tuner, handle.rtl, wanted) && wanted()) {
        tuner.error = null;
        await tuner.syncLocked();
        return;
      }
    } catch (err) {
      console.error('Receiver recovery failed:', err);
    }
    if (!wanted()) return;
    tuner.playing = false;
    tuner.error = `${command} stopped sending samples. USB reset unavailable or unsuccessful. Check or replug the receiver.`;
    tuner.closeStreamClients();
  }
}

module.exports = { UsbRecovery };
