// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

import { PcmStream } from './pcm-stream.mjs';

const mp4 = 'audio/mp4; codecs="mp3"';

export class LiveStream {
  constructor(player, play) {
    this.player = player;
    this.play = play;
    if (typeof ReadableStream !== 'undefined' && typeof AbortController !== 'undefined') {
      this.type = ['audio/mpeg', mp4].find(type => globalThis.MediaSource?.isTypeSupported?.(type));
      if ((!this.type || globalThis.navigator?.maxTouchPoints > 0) &&
          (globalThis.AudioContext || globalThis.webkitAudioContext)) {
        this.pcm = new PcmStream();
      }
    }
  }

  get volume() {
    return this.pcm ? this.pcm.level : this.player.volume;
  }

  set volume(value) {
    if (this.pcm) this.pcm.volume = value;
    else this.player.volume = value;
  }

  start(url) {
    this.url = url;
    if (this.pcm) {
      const pending = this.pcm.start(url);
      const controller = this.pcm.controller;
      pending.catch(() => {
        if (controller.signal.aborted) return;
        const volume = this.volume;
        this.pcm.close();
        this.pcm = null;
        this.volume = volume;
        this.start(url);
      });
      return;
    }
    this.close();
    if (this.type) {
      this.controller = new AbortController();
      const { signal } = this.controller;
      const fail = () => {
        if (!signal.aborted) this.fallback();
      };
      try {
        const source = new MediaSource();
        source.addEventListener('sourceopen', () => {
          this.feed(source, signal, fail).catch(fail);
        }, { once: true, signal });
        this.objectUrl = URL.createObjectURL(source);
        this.player.src = this.objectUrl;
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        fail();
        return;
      }
    } else {
      this.player.src = url;
    }
    // Keep play() in the click handler, before any fetch or decoder awaits.
    this.play();
  }

  close() {
    this.pcm?.close();
    this.controller?.abort();
    this.controller = null;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  fallback() {
    if (!this.controller) return false;
    this.type = null;
    this.start(this.url);
    return true;
  }

  async feed(source, signal, fail) {
    const buffer = source.addSourceBuffer(this.type);
    const fragmented = this.type === mp4;
    // A late joiner's first MP4 timestamp can be minutes into the broadcast.
    if (fragmented) buffer.mode = 'sequence';
    const url = fragmented ? `${this.url}&format=mp4` : this.url;
    const response = await fetch(url, { cache: 'no-store', signal });
    if (signal.aborted) return;
    if (!response.ok || !response.body ||
        (fragmented && !response.headers.get('content-type')?.startsWith('audio/mp4'))) return fail();
    const reader = response.body.getReader();
    const pump = async () => {
      const ranges = buffer.buffered;
      if (ranges.length && this.player.currentTime - ranges.start(0) > 30) {
        buffer.remove(0, this.player.currentTime - 10);
        return;
      }
      const { value, done } = await reader.read();
      if (signal.aborted) return;
      if (done) source.endOfStream();
      else buffer.appendBuffer(value);
    };
    // Read the next chunk only after the previous append or trim completes.
    buffer.addEventListener('error', fail, { once: true, signal });
    buffer.addEventListener('updateend', () => pump().catch(fail), { signal });
    await pump();
  }
}
