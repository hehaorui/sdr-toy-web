# sdr-toy-web

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

Stream live air traffic control (ATC) and FM radio from one RTL-SDR
dongle to a browser on your local network.

## Disclaimer

This project was primarily developed using generative AI. Its source code, documentation, and functionality may contain errors, inaccuracies, security vulnerabilities, or unintended behavior.

This project is provided "AS IS", without warranties of any kind, express or implied. Users are solely responsible for reviewing, testing, and validating the software before use.

Users are responsible for ensuring that their use of this project complies with all applicable local laws and regulations in their respective jurisdictions.

By using this project, users assume all associated risks and responsibilities. To the fullest extent permitted by applicable law, the authors, contributors, and maintainers shall not be liable for any damages, losses, legal consequences, or other liabilities arising from the use or misuse of this project.

Use at your own risk.

## Requirements

- `rtl_fm`, `rtl_power` and, for dual ATC, `rtl_sdr` (from `rtl-sdr`)
- `ffmpeg` with `libmp3lame`
- Node.js 18+ with its C headers (`node_api.h`), npm, GNU Make and a C++17
  compiler (GCC or Clang). There are no npm package dependencies.

## Run

Start the server from the `sdr-toy-web` directory:

```bash
npm start
```

Open <http://localhost:8090/atc> for ATC or <http://localhost:8090/fm> for FM.
`/` redirects to `/atc`. Set `PORT` or `HOST` to override the defaults
(`8090`, `0.0.0.0`).

Use this server only on a trusted network. Anyone who can reach it can listen
and control the tuner. Set `HOST=127.0.0.1` for local-only use. Browser POSTs
must come from the same HTTP origin. Clients without an `Origin` header are
still accepted; this check is not authentication.

## Project layout

| Path | Contents |
| --- | --- |
| `server.js` | Entry point, HTTP routes and static file serving |
| `src/` | Tuner, radio configuration, receiver processes, USB recovery, FM scanning and audio streaming |
| `public/` | ATC and FM pages, styles and browser playback code |
| `native/` | C++ airband DSP, Node.js binding and Linux USB reset helper |
| `test/` | Node.js tests for the server, DSP and browser playback |
| `docs/` | Airband processing guide, figure generator and SVGs |
| `build/` | Generated native binaries (ignored by Git) |

## Local ATC presets

No presets ship with the app. To add your own, create `atc-channels.json`
next to `server.js` and restart the server after editing it. The file is
ignored by Git. Copy it separately when moving to a new machine.

Use a JSON array like this one, replacing the synthetic values with your own:

```json
[
  { "frequencyMHz": 130.123, "type": "Test", "name": "Example channel" },
  { "frequencyMHz": 130.456 }
]
```

Each `frequencyMHz` must be a number from 118 to 137, unique to the nearest
hertz. `type` defaults to `Airband`, which groups unclassified channels
separately. `name` defaults to the type. The optional boolean `heardLive`
is metadata for API clients, not a live signal indicator.

The first entry sets the initial dial without starting playback. A missing
file or `[]` leaves the preset list empty and manual tuning available.
Malformed entries stop startup with a configuration error.

The file is outside `public/`, but **anyone who can reach `/api/status`
can see the configured channels**. Do not put secrets in the labels.

## Native DSP build

Run `npm run clean` or `make clean` to remove the entire `build/` directory.
The next `npm start` or `npm test` rebuilds it automatically. Local presets
in `atc-channels.json` are unaffected.

If invoking Node directly, run `npm run build` first.
The build looks for headers in `include/node`
under the Node installation prefix. For a nonstandard installation, set
`NODE_INCLUDE` to the directory containing `node_api.h`.

On **Apple Silicon**, install the Xcode Command Line Tools and use native
arm64 Node, not an x64 process under Rosetta. From the project directory:

```bash
node -p "process.platform + ' ' + process.arch"  # darwin arm64
npm test
npm start
```

The macOS build links Apple's Accelerate framework for complex FFTs (vDSP)
and vector limiting (vForce). On Linux x86-64 the build uses `-march=native`
to vectorize for the local CPU. Build on the target machine, not by copying
`build/` from another computer. Run `make -B` to force a rebuild after
changing CPUs, compilers or build flags. No GPU or CUDA runtime is needed.

## Pages

- **ATC (`/atc`)**: select a local preset or tune manually. Any
  frequency from 118 to 137 MHz can be entered, dragged on the dial,
  or stepped in 25 kHz increments. In single mode `rtl_fm` sends 48 kHz IQ to
  `src/airband.js`, which frames the stream for the C++ Node-API module in
  `native/`. The module performs synchronous AM detection, speech filtering
  and adaptive gain, with independent history for each tuning session.
  `ffmpeg` encodes a 64 kbps mono MP3 stream.
- **FM Radio (`/fm`)**: live wideband FM at 200 kHz with a 128 kbps MP3
  stream, auto scan of 88–108 MHz, manual tuning, and station markers.

Both pages share one tuner and one server process. Only one RTL-SDR process
can run at a time, so tuning on one page preempts the other page; the
inactive page shows a notice saying which mode is using the dongle.

## Automatic USB recovery

If FM or ATC playback receives no samples for four seconds, the Linux
server tries to reset the stalled receiver and resume the selected channel
or pair. A quiet frequency still produces samples and does not trigger a
reset. Stop, shutdown and newer selections take precedence over recovery.

`make` builds `build/usb-reset` on Linux. It needs normal read/write access
to the receiver, not sudo. The server identifies one USB device through the
capture process's `/proc` file descriptors before stopping the process.
The helper accepts only `0bda:2838` or `0bda:2832` and must claim every
interface before resetting that device. No browser request can specify
a USB address. The reset has a ten-second timeout and a one-minute cooldown.

If the device is busy, missing, or still stalled after recovery, playback
stops with an error. If the dongle has disappeared from `lsusb`, unplug
and reconnect it before pressing **Play** again. macOS builds retain
normal playback and stall detection without the Linux USB reset helper.

## How ATC reception works

[docs/atc-airband-processing.md](docs/atc-airband-processing.md) explains the
AM demodulator step by step, with figures: carrier search, speech filtering,
weak-signal handling, level control and the two-frequency mode.

## Follow an ATC conversation

Select a preset, or enter a frequency with the second field blank and
press **Tune**. **Auto ±10 kHz** follows one carrier at a time within
10 kHz of the selected frequency. It looks for matching
AM sidebands and prefers a clear transmission within about 1.2 kHz of
the selected frequency over a louder adjacent call. Without clear AM
evidence it uses the strongest peak in the search window. Replies can
alternate between carriers without restarting the stream. There is
no fixed offset list. If two carriers overlap, the stronger one can mask
the weaker one. This does not identify speakers or recover buried signals.

## Mix two fixed ATC frequencies

For simultaneous monitoring, fill in both **Frequency** and **Second (optional)**,
then press **Tune**. Both frequencies are received continuously
and mixed into one mono stream. Stop and Play preserve the pair. Clear the
second field and press Tune, or select a preset, to return to automatic tracking.
All listeners share the same selection.

Both frequencies must be within 118–137 MHz and **2 kHz to 2 MHz apart**.

Dual mode uses one 2.4 MS/s unsigned IQ capture from `rtl_sdr`. The native
receiver filters and decimates each frequency to 48 kHz and then 12 kHz.
Each side has its own AM carrier tracker, noise estimate and gain. The
two PCM outputs are averaged before the existing mono encoder. Very close
pairs use narrower filters and can sound less clear, especially if both
transmitters talk at once.

## Playback latency

Tap **Play** or a station to start audio. If the browser blocks playback
or suspends it after an interruption, tap **Listen** to resume. Changing
channels cancels the old stream and discards its queued audio.

On touch devices and browsers without incremental MP3 support, both pages
prefer Web Audio with streamed mono PCM when available. The first tap opens
one audio context that stays open across channel changes. The player starts
with 120 ms of lead time and drops stale audio rather than letting the queue
grow beyond 450 ms. These are playback buffers, not total startup time: the
receiver still needs to tune. **Stop** closes the audio context.

PCM trades bandwidth for faster startup. Per listener, ATC uses 192 kbps
(12 kHz) and FM uses 705.6 kbps (44.1 kHz), before network overhead.
ATC uses the demodulator output directly; FM shares FFmpeg's resampler.
Neither needs a second tuner or encoder. If using a reverse proxy, disable
response buffering for `/stream`.

Non-touch browsers with Media Source Extensions keep incremental MP3
or the same frames in fragmented MP4. These are also the fallback if PCM
is unavailable. The server retains about 0.3 seconds of fragments per tune
for late MP4 listeners. Browsers without a working incremental decoder fall
back to the ordinary `/stream` MP3 URL, which may start more slowly.

## Weak airband reception

Start at low playback volume. A continuous broadcast, if available, can
help you compare antenna positions before trying intermittent calls.

The test setup used a dipole antenna mounted vertically on a window.

<a href="antenna.jpg"><img src="antenna.jpg" width="180" alt="Two telescopic antenna rods extending up and down from a suction cup on the window"></a>

The tuner stays at 49.6 dB with the existing 2 ppm correction. On the test
dongle `rtl_fm -F 9` samples at 1.536 MS/s and decimates 32:1 to 48 kHz
complex IQ. A carrier at ±10 kHz still has room for both 3.4 kHz speech
sidebands. After carrier alignment and speech filtering, the receiver
decimates to 12 kHz mono PCM for the unchanged FFmpeg encoder.

Every 21 ms the receiver estimates carrier frequency and phase from an
overlapping 43 ms window, searching ±10 kHz in automatic mode or about
±1.2 kHz per channel in the manual mix. The same filter
runs on ATIS, approach and custom channels. It estimates interference at
each audio frequency from the quadrature signal, then favors energy that
persists across nearby frequencies and recent frames. When evidence is
weak, a smooth speech prior favors low-to-mid audio bins over high-frequency
noise; strong evidence can still pass across the speech band. A sudden
change in carrier level or frequency clears the filter history. The filter
only reweights received audio and never inserts audio from previous messages.

For weak carriers, the filter puts more weight on speech energy that
persists across frames and reduces hiss between syllables. It fades back
to the original filter when the carrier is strong or absent. The decision
uses the measured carrier-to-noise ratio, not a presumed speaker or a
particular frequency.

Gain follows the carrier with a limit for sudden bursts. This is digital
gain, not tuner AGC. Filtering can soften very faint consonants; less hiss
does not prove better intelligibility. It cannot undo RF overload or recover
speech buried below the noise. If strong stations distort, try reducing `ATC_GAIN_DB` in
`src/radio-config.js`; if the ground side is absent, try a higher, clearer antenna
position. Restart the server after changing the gain.

## API

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/status` | Mode, `frequencyMHz`, `secondFrequencyMHz` (null for single), play/scan state, stations, channels, errors |
| POST | `/api/atc/tune` | `{ "frequencyMHz": 130.123 }` — tune ATC and start playing |
| POST | `/api/atc/tune` | `{ "frequencyMHz": 130.123, "secondFrequencyMHz": 130.456 }` for a pair; omit the second value or send `null` to tune one |
| POST | `/api/fm/tune` | `{ "frequencyMHz": 93.8 }` — tune FM and start playing |
| POST | `/api/stop` | Stop the audio pipeline |
| POST | `/api/fm/scan` | Start a background FM scan (202) |
| GET | `/stream?mode=atc&f=130.123` | Live MP3 stream for ATC |
| GET | `/stream?mode=atc&f=130.123&f2=130.456` | Mono mix for the matching pair; use `format=mp4` for fragmented MP4 |
| GET | `/stream?mode=fm&f=93.8` | Live MP3 stream for FM |
| GET | `/stream?mode=fm&f=93.8&format=mp4` | MP3 inside fragmented MP4; available for both modes |
| GET | `/stream?mode=atc&f=130.123&format=pcm` | Headerless signed 16-bit little-endian mono audio for ATC or FM; `X-Audio-Sample-Rate` gives the rate in Hz |

## Test

```bash
npm test
```

## License

sdr-toy-web is available under the [MIT + No Capture License (MITNC-1.1)](LICENSE).
This is a source-available license, not the standard MIT License. See
Section 2 for the exclusions and restrictions.
