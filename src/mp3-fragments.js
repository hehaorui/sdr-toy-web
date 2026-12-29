// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const liveMp3Output = [
  '-movflags', '+empty_moov+default_base_moof+skip_trailer',
  '-frag_duration', '75000', '-flush_packets', '1',
  '-f', 'mp4', 'pipe:1',
];

// Four ~78 ms fragments bridge the tuner's bursty delivery without adding silence.
const START_FRAGMENTS = 4;

// FFmpeg writes small, length-prefixed MP4 boxes. Pipe reads can split any box.
class Mp3Fragments {
  pending = Buffer.alloc(0);
  ftyp = null;
  init = null;
  moof = null;
  recent = [];

  *push(chunk) {
    this.pending = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
    while (this.pending.length >= 8) {
      const size = this.pending.readUInt32BE(0);
      if (size < 8 || size > 1024 * 1024) throw new Error(`Invalid audio box size: ${size}`);
      if (size > this.pending.length) return;
      const box = this.pending.subarray(0, size);
      this.pending = this.pending.subarray(size);
      switch (box.toString('ascii', 4, 8)) {
        case 'ftyp':
          this.ftyp = box;
          break;
        case 'moov':
          if (!this.ftyp) throw new Error('Missing MP4 file header');
          this.init = Buffer.concat([this.ftyp, box]);
          this.recent = [];
          break;
        case 'moof':
          this.moof = box;
          break;
        case 'mdat':
          if (!this.init || !this.moof) throw new Error('Missing MP4 fragment header');
          this.recent.push([this.moof, box]);
          if (this.recent.length > START_FRAGMENTS) this.recent.shift();
          yield {
            init: this.init,
            moof: this.moof,
            mdat: box,
            startup: this.recent.length === START_FRAGMENTS ? this.recent.slice() : null,
          };
          this.moof = null;
          break;
      }
    }
  }
}

module.exports = { Mp3Fragments, liveMp3Output };
