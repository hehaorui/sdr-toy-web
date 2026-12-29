// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

const START_LEAD = 0.12;
const MAX_LEAD = 0.45;

export class PcmStream {
  sources = new Set();
  level = 1;

  set volume(value) {
    this.level = value;
    if (this.output) this.output.gain.value = value;
  }

  async start(url) {
    this.controller?.abort();
    this.clearQueue();
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.lastData = Date.now();

    // Keep the same unlocked output across tunes. Resume in the tap, before fetch.
    if (!this.context || this.context.state === 'closed') {
      const session = globalThis.navigator?.audioSession;
      if (session?.type === 'auto') {
        session.type = 'playback';
        this.session = session;
      }
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      this.context = new Context({ latencyHint: 'interactive' });
      this.output = this.context.createGain();
      this.output.gain.value = this.level;
      this.output.connect(this.context.destination);
    }
    this.resume();
    try {
      const response = await fetch(`${url}&format=pcm`, { cache: 'no-store', signal });
      if (signal.aborted) return;
      const rate = Number(response.headers.get('X-Audio-Sample-Rate'));
      if (!response.ok || !response.body || !Number.isInteger(rate) || rate < 8000 || rate > 96000) {
        throw new Error('PCM streaming unavailable');
      }
      const reader = response.body.getReader();
      let lowByte = null;
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (signal.aborted) return;
        if (done) {
          this.lastData = 0;
          return;
        }
        if (!value.length) continue;
        this.lastData = Date.now();
        this.received = true;
        let bytes = value;
        if (lowByte !== null) {
          bytes = new Uint8Array(value.length + 1);
          bytes[0] = lowByte;
          bytes.set(value, 1);
        }
        const end = bytes.length - bytes.length % 2;
        lowByte = end < bytes.length ? bytes[end] : null;
        if (!end || this.context.state !== 'running') continue;
        const count = Math.min(end / 2, Math.floor(rate * (MAX_LEAD - START_LEAD)));
        const data = new DataView(bytes.buffer, bytes.byteOffset + end - count * 2, count * 2);
        const buffer = this.context.createBuffer(1, count, rate);
        const samples = buffer.getChannelData(0);
        for (let i = 0; i < count; i++) samples[i] = data.getInt16(i * 2, true) / 32768;
        this.schedule(buffer);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (!this.received || !(error instanceof TypeError)) throw error;
      this.lastData = 0;
    }
  }

  resume() {
    if (this.context.state === 'running') return;
    this.clearQueue();
    const context = this.context;
    context.resume().catch(() => {
      if (this.context === context) this.lastData = 0;
    });
  }

  schedule(buffer) {
    const now = this.context.currentTime;
    if (this.nextTime + buffer.duration > now + MAX_LEAD) this.clearQueue();
    if (this.nextTime <= now) this.nextTime = now + START_LEAD;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    source.onended = () => this.sources.delete(source);
    this.sources.add(source);
    source.start(this.nextTime);
    this.nextTime += buffer.duration;
  }

  clearQueue() {
    for (const source of this.sources) source.stop();
    this.sources.clear();
    this.nextTime = 0;
  }

  close() {
    this.controller?.abort();
    this.clearQueue();
    if (this.context && this.context.state !== 'closed') this.context.close();
    if (this.session?.type === 'playback') this.session.type = 'auto';
    this.session = null;
    this.received = false;
    this.context = null;
    this.output = null;
  }
}
