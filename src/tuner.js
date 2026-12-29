// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const processes = require('node:child_process');
const { parseScanCsv } = require('./scanner');
const { Airband } = require('./airband');
const { Mp3Fragments } = require('./mp3-fragments');
const { ATC_CHANNELS, MODES, dualCapture, secondChannelHz } = require('./radio-config');
const { RadioProcess, terminate, summarizeError } = require('./radio-process');
const { UsbRecovery } = require('./usb-recovery');

const MAX_STREAM_BUFFER = 512 * 1024;

function matchesTune(res, mode, hz, secondFrequencyHz) {
  return res.streamMode === mode && (
    (res.streamFrequencyHz == null && res.streamSecondFrequencyHz == null) ||
    (Math.abs(res.streamFrequencyHz - hz) <= 1000 &&
      (res.streamSecondFrequencyHz ?? null) === secondFrequencyHz)
  );
}

class Tuner {
  constructor() {
    this.lock = Promise.resolve();
    this.mode = null;
    this.frequencyHz = null;
    this.secondFrequencyHz = null;
    this.playing = false;
    this.scanning = false;
    this.stations = [];
    this.noiseFloorDb = null;
    this.scannedAt = null;
    this.error = null;
    this.audio = null;
    this.radio = new RadioProcess();
    this.recovery = new UsbRecovery();
    this.scanCanceled = false;
    this.clients = new Set();
  }

  status() {
    return {
      mode: this.mode,
      frequencyMHz: this.frequencyHz == null ? null : this.frequencyHz / 1e6,
      secondFrequencyMHz: this.secondFrequencyHz == null ? null : this.secondFrequencyHz / 1e6,
      playing: this.playing,
      scanning: this.scanning,
      stations: this.stations,
      noiseFloorDb: this.noiseFloorDb,
      scannedAt: this.scannedAt,
      error: this.error,
      channels: ATC_CHANNELS,
    };
  }

  withLock(fn) {
    const run = this.lock.then(fn);
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  tune(mode, freqMHz, secondMHz = null) {
    const hz = Math.round(freqMHz * 1e6);
    const secondFrequencyHz = mode === 'atc' ? secondChannelHz(hz, secondMHz) : null;
    const changed = this.mode !== mode || this.frequencyHz !== hz || this.secondFrequencyHz !== secondFrequencyHz;
    this.mode = mode;
    this.frequencyHz = hz;
    this.secondFrequencyHz = secondFrequencyHz;
    this.playing = true;
    this.error = null;
    if (changed) this.closeStreamClients({ mode, hz, secondFrequencyHz });
    this.cancelScan();
    return this.requestSync();
  }

  stop() {
    this.playing = false;
    this.error = null;
    this.closeStreamClients();
    return this.requestSync();
  }

  cancelScan() {
    if (!this.scanning) return;
    this.scanCanceled = true;
    this.radio.cancelScan?.();
  }

  requestSync() {
    return this.withLock(() => this.syncLocked());
  }

  async syncLocked() {
    const current = this.audio;
    if (this.playing && current && !current.failed && current.mode === this.mode &&
        current.frequencyHz === this.frequencyHz && current.secondFrequencyHz === this.secondFrequencyHz) return;
    try {
      await this.stopAudioLocked();
      if (!this.playing) return;
      this.startAudioLocked(this.mode, this.frequencyHz, this.secondFrequencyHz);
    } catch (err) {
      this.playing = false;
      this.error = 'Cannot start audio';
      this.closeStreamClients();
      throw err;
    }
  }

  startAudioLocked(mode, frequencyHz, secondFrequencyHz) {
    const config = MODES[mode];
    const pair = secondFrequencyHz == null ? null : dualCapture(frequencyHz, secondFrequencyHz);
    const command = pair ? 'rtl_sdr' : 'rtl_fm';
    const receiver = mode === 'atc' ? new Airband(pair?.offsets) : null;
    const rtl = this.radio.start(command, pair?.args ?? config.rtlArgs(frequencyHz));
    const stdio = ['pipe', 'pipe', 'pipe'];
    if (mode === 'fm') stdio.push('pipe');
    const ff = processes.spawn('ffmpeg', config.ffmpegArgs, { stdio });
    const pcm = receiver ?? rtl.stdout;
    const handle = { mode, frequencyHz, secondFrequencyHz, rtl, ff, pcm, closing: false, failed: false };
    this.audio = handle;

    let rtlErr = '';
    let ffErr = '';
    rtl.stderr.on('data', (data) => { rtlErr = (rtlErr + data).slice(-1200); });
    ff.stderr.on('data', (data) => { ffErr = (ffErr + data).slice(-1200); });
    ff.stdin.on('error', () => {});

    const fail = (message) => {
      if (handle.closing || handle.failed) return;
      handle.failed = true;
      this.error = message;
      this.playing = false;
      this.closeStreamClients();
      this.withLock(() => this.audio === handle ? this.stopAudioLocked() : undefined)
        .catch(err => { this.error = err.message; });
    };

    handle.stopRadio = this.recovery.watch(this, handle, command);
    const mobile = receiver ?? ff.stdio[3];
    let trailingByte = null;
    mobile.on('data', chunk => {
      if (handle.closing || this.audio !== handle) return;
      // A listener joining mid-stream must start on a whole 16-bit sample.
      const data = trailingByte ? Buffer.concat([trailingByte, chunk]) : chunk;
      trailingByte = data.length % 2 ? data.subarray(-1) : null;
      const samples = trailingByte ? data.subarray(0, -1) : data;
      if (samples.length) this.broadcast({ pcm: samples }, mode, frequencyHz, secondFrequencyHz);
    });
    if (!receiver) mobile.on('error', err => fail(`FM output failed: ${err.message}`));
    const fragments = new Mp3Fragments();
    ff.stdout.on('data', (chunk) => {
      if (handle.closing || this.audio !== handle) return;
      try {
        for (const fragment of fragments.push(chunk)) this.broadcast(fragment, mode, frequencyHz, secondFrequencyHz);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        fail(`Audio streaming failed: ${error.message}`);
      }
    });
    rtl.on('error', (err) => fail(`Cannot start ${command}: ${err.message}`));
    pcm.on('error', (err) => fail(`Audio processing failed: ${err.message}`));
    pcm.pipe(ff.stdin);
    if (mode === 'atc') rtl.stdout.pipe(pcm);
    ff.on('error', (err) => fail(`Cannot start ffmpeg: ${err.message}`));
    rtl.on('exit', (code, signal) => {
      if (!handle.closing) {
        fail(`${command} stopped: ${summarizeError(rtlErr) || `exit ${code ?? signal}`}`);
      }
    });
    ff.on('exit', (code, signal) => {
      if (!handle.closing) {
        fail(`ffmpeg stopped: ${summarizeError(ffErr) || `exit ${code ?? signal}`}`);
      }
    });
  }

  async stopAudioLocked() {
    const handle = this.audio;
    if (!handle) return;
    this.audio = null;
    handle.closing = true;
    const stopping = handle.stopRadio();
    if (handle.pcm !== handle.rtl.stdout) handle.pcm.destroy();
    handle.ff.stdin.end();
    await Promise.all([stopping, terminate(handle.ff)]);
  }

  closeStreamClients(keep = null) {
    for (const res of [...this.clients]) {
      if (keep && matchesTune(res, keep.mode, keep.hz, keep.secondFrequencyHz)) {
        continue;
      }
      this.clients.delete(res);
      try { res.end(); } catch {}
    }
  }

  broadcast({ init, moof, mdat, startup, pcm }, mode, frequencyHz, secondFrequencyHz = null) {
    for (const res of this.clients) {
      if (res.destroyed || res.writableEnded) {
        this.clients.delete(res);
        continue;
      }
      if (Boolean(res.pcm) !== Boolean(pcm) || !matchesTune(res, mode, frequencyHz, secondFrequencyHz)) continue;
      if (res.writableLength > MAX_STREAM_BUFFER) {
        res.destroy();
        this.clients.delete(res);
        continue;
      }
      if (pcm) {
        res.write(pcm);
      } else if (res.fragmented) {
        // Late listeners need the initialization segment before their first complete fragment.
        if (res.streamInit !== init) {
          if (!startup) continue;
          res.write(Buffer.concat([init, ...startup.flat()]));
          res.streamInit = init;
          continue;
        }
        res.write(moof);
        res.write(mdat);
      } else {
        res.write(mdat.subarray(8));
      }
    }
  }

  scan() {
    if (this.scanning) return;
    this.scanning = true;
    this.scanCanceled = false;
    this.error = null;

    this.withLock(async () => {
      let tmpPath;
      try {
        if (this.scanCanceled) return;
        await this.stopAudioLocked();
        if (this.scanCanceled) return;
        tmpPath = path.join(os.tmpdir(), `fm-scan-${process.pid}-${Date.now()}.csv`);
        await this.runRtlPower(tmpPath);
        if (this.scanCanceled) return;
        const csv = await fs.promises.readFile(tmpPath, 'utf8');
        if (this.scanCanceled) return;
        if (!csv.trim()) throw new Error('rtl_power produced no data');
        const result = parseScanCsv(csv);
        this.stations = result.stations;
        this.noiseFloorDb = result.noiseFloorDb;
        this.scannedAt = new Date().toISOString();
      } catch (err) {
        if (!this.scanCanceled) {
          this.error = `Scan failed: ${summarizeError(err.message) || err.message}`;
        }
      } finally {
        this.scanning = false;
        if (tmpPath) fs.promises.unlink(tmpPath).catch(() => {});
      }
      if (!this.scanCanceled) await this.syncLocked();
    }).catch(err => { this.error = `Scan failed: ${err.message}`; });
  }

  runRtlPower(outPath) {
    return this.radio.scan(outPath);
  }

  shutdown() {
    this.cancelScan();
    return this.stop();
  }
}

module.exports = { Tuner };
