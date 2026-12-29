// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

'use strict';

const { Transform } = require('node:stream');
const native = require(`../build/airband-${process.platform}-${process.arch}.node`);

class Airband extends Transform {
  #frame;
  #overlap;
  #filled;
  #process;

  constructor(offsets = []) {
    super();
    this.#process = native.create(...offsets);
    this.#frame = Buffer.alloc(offsets.length ? native.wideBytes : native.frameBytes);
    this.#overlap = offsets.length ? 0 : native.frameBytes / 2;
    this.#filled = this.#overlap;
  }

  _transform(chunk, encoding, done) {
    try {
      for (let offset = 0; offset < chunk.length;) {
        const count = chunk.copy(this.#frame, this.#filled, offset);
        offset += count;
        this.#filled += count;
        if (this.#filled === this.#frame.length) {
          this.push(this.#process(this.#frame));
          if (this.#overlap) this.#frame.copyWithin(0, this.#overlap);
          this.#filled = this.#overlap;
        }
      }
    } catch (error) {
      if (error instanceof Error) return done(error);
      throw error;
    }
    done();
  }
}

module.exports = { Airband, RATE: native.rate, IQ_RATE: native.iqRate, WIDE_RATE: native.wideRate };
