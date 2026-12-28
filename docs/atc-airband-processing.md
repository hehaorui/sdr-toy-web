# How sdr-toy-web processes ATC airband signals

Imagine a nearby aircraft coming through clearly on the dial. A much
weaker reply arrives several kilohertz lower. How can you hear both without
turning up the hiss between calls?

[sdr-toy-web](../README.md) looks for the transmission, shifts it to the centre, then
decides which parts of the audio to keep and how loudly to play them.
The diagrams and plots below are illustrations, not recordings.

## 1. The chain at a glance

![Single and dual reception produce mono audio. Raw samples go directly to the browser, while FFmpeg supplies the MP3 and MP4 paths.](figures/signal-chain.svg)

| Stage | Where | Size or rate |
| --- | --- | --- |
| Capture, one frequency | `rtl_fm -F 9` | 1.536 MS/s decimated to 48 kHz complex IQ, 16-bit |
| Capture, two frequencies | `rtl_sdr` | 2.4 MS/s complex IQ, 8-bit |
| Framing | `src/airband.js` | 2048-sample frames, half overlapped (51,200-sample blocks in dual mode) |
| Channelizer (dual mode only) | `native/dual.hpp` | 2.4 MHz → 48 kHz → 12 kHz per channel |
| Demodulator | `native/airband.hpp` | 2048-point FFT (512-point per channel in dual mode) |
| Output | `native/airband.hpp` | 256 samples per 21.3 ms, 12 kHz mono, 16-bit |
| Direct playback | `src/tuner.js` | Raw 12 kHz mono PCM (uncompressed samples) straight to Web Audio |
| Compressed playback | `ffmpeg`, `src/mp3-fragments.js` | 64 kbps MP3 frames, sent raw or inside fragmented MP4 |

A *complex IQ* sample is a pair of numbers: the signal's two components
(called I and Q). Together they carry both amplitude and phase, which is what
lets the receiver shift a signal in frequency simply by multiplying it by a
rotating number.

**Follow one reply.** Call the dial frequency 0 Hz and suppose the reply
arrives **4,852 Hz below it** (an offset of **−4,852 Hz**). To make the arithmetic
visible, replace the voice with a single 750 Hz tone. The frequency offset
is where the reply sits on the dial. The tone is what we want to hear.

## 2. Frames: why every block overlaps

![Two 42.7 ms frames share a 21.3 ms interval. Their weights cross at 0.5, where the divisor is also 0.5.](figures/frames.svg)

In automatic mode the receiver examines 2,048 IQ samples at a time. At
48,000 samples per second that is 42.7 ms. It advances by only 1,024 samples
(21.3 ms) between frames. This step is called a *hop*. Each dual-mode
receiver uses 512 samples at 12 kHz, so the timing is the same.

Two details matter:

- **Before analysis**, the receiver multiplies the samples by a smooth
  curve called a Hann window. Fading the ends of the frame reduces the
  spread of a strong signal into nearby frequencies.
- **During reconstruction**, it weights the samples again. The new frame
  fades in with weight `a` as the previous frame fades out with weight `b`.
  Each frame also has its own volume setting, or *gain*, from section 7.

Let `new` and `previous` be the reconstructed samples for the same instant,
before applying the second window. The combined sample before limiting is:

```text
          a × new × newGain + b × previous × previousGain
output = ─────────────────────────────────────────────────
                             a² + b²
```

Why squares? With no filtering and unity gain, a sample of 1 halfway
through the overlap has already become 0.5 in each frame. The second
window makes those contributions 0.25 each. Dividing their sum by
`0.5² + 0.5² = 0.5` restores 1. The receiver emits 256 audio samples
per hop at 12 kHz, with a one-hop delay in the reconstructed stream.

The fast Fourier transform (FFT) turns a frame into a list of frequency
slots called *bins*. In either mode, neighbouring bins are 23.4375 Hz
apart: `48,000 / 2,048 = 12,000 / 512`.

## 3. Finding the carrier

In amplitude modulation (AM), the audio changes the strength of a radio
wave called the *carrier*. A 750 Hz tone produces two smaller peaks
called *sidebands*, 750 Hz either side of that carrier. Their symmetry
helps distinguish a transmission from an unmodulated peak.

![A call near the dial wins while both calls are active. Once it ends, the receiver can follow the reply 4,852 Hz lower.](figures/carrier-search.svg)

In automatic mode, every frame is searched within ±10 kHz of the dial:

1. **Measure the noise floor.** Take the median power of all 855 bins in
   the search band, subject to a fixed minimum. A few strong peaks have
   little effect on the median.
2. **List the candidates.** A candidate is a bin that is a local peak and at
   least 16 times the floor.
3. **Score each candidate by its AM evidence.** For every bin `k` between
   211 Hz and 3.3 kHz away from the candidate, the receiver multiplies the
   two sidebands after removing the carrier's phase. The real part of
   that product is `match`. For an ideal aligned AM pair it equals the
   power of one sideband. A one-sided signal has no partner, so its
   product is near zero. Each bin contributes

   `max(0, 2·match − 0.65·(power of both sides) − 2·floor)`

   and the total is capped at the carrier power. A candidate needs a score
   above 6 × floor to count as speech-like.
4. **Choose.** A clearly modulated signal within ±1.2 kHz of the selected
   frequency wins, even if a louder call sits further out. Without one, the
   best-scoring candidate anywhere in the band wins. If no score clears
   the threshold, the strongest peak in the current frame wins.

The first panel shows the end of the aircraft's call. Even as it fades
below the reply, the +300 Hz call wins the centre preference while it
still has clear AM evidence. In the second panel it has ended.
Now the receiver can choose the offset reply even if a bare
carrier at +6.8 kHz is louder. The reply is near bin
`−4,852 / 23.4375 ≈ −207`. Its tone sits 32 bins on either side.

In dual mode the search is only ±1.2 kHz per channel and the AM test is
skipped: the strongest peak is used.

## 4. Aligning the carrier

Bin −207 is centred at −4,851.5625 Hz. Using the peak and its neighbours,
the receiver refines the frequency estimate and estimates the phase. It
rotates the IQ samples to move the estimated carrier to 0 Hz, then takes
another FFT. In the ideal example this shifts all three peaks by +4,852 Hz:

| Peak | Relative to the dial | Relative to the reply |
| --- | ---: | ---: |
| Lower sideband | −5,602 Hz | −750 Hz |
| Carrier | −4,852 Hz | 0 Hz |
| Upper sideband | −4,102 Hz | +750 Hz |

The distances did not change. The receiver can now look for the same
±750 Hz pair it would see if the reply were exactly on the dial.
The jump from +300 Hz exceeds two bins (46.875 Hz), so the receiver
clears the interference and speech history. A carrier amplitude change
by a factor greater than three also clears those two estimates.

## 5. Telling speech from interference

With ideal alignment, the two AM sidebands are *complex conjugates*: their
I values match and their Q values have opposite signs. Flip the sign of
the lower sideband's Q value to compare it with the upper one. Call the
two resulting values `L` and `U`.

![Matching sidebands reinforce each other. A one-sided whistle contributes to both the speech and interference estimates.](figures/am-symmetry.svg)

- **Speech estimate:** `(U + L) / 2` favours what the two sides share.
- **Noise and interference estimate:** `|(U − L) / 2|²` measures the power
  in their disagreement.

This is not perfect separation. A one-sided whistle with `U = 1`, `L = 0`
still contributes 0.5 to the speech estimate. Conversely, a phase error
can make real speech contribute to the noise estimate.

The receiver averages disagreement power from about 211 Hz to just below
3.3 kHz to get a shared noise floor. A fixed minimum limits gain when the
estimate is tiny. A whistle can raise that shared floor, but the bins near
the whistle get an extra penalty. Each bin tracks its disagreement power
relative to the shared floor, retaining 82% of its old estimate per frame.
Above a tracked ratio of 1.6, the bin's own floor rises. The receiver
divides the speech estimate's power by this adjusted floor and caps the
result, called *evidence*, at 16.

## 6. Deciding what to keep

![Normal and weak-carrier gains at different frequencies, followed by the blend weight for each mode.](figures/speech-gain.svg)

The receiver asks two questions about each bin. **Is it strong now?**
`local` averages the evidence in the bin and its two neighbours with
weights 1:4:1. **Has it been strong recently?** `recent` remembers earlier
frames. The normal curve uses `support = 0.56 × local + 0.44 × recent`.
Only after calculating the gain does the receiver update its memory:
`recent = 0.55 × recent + 0.45 × local`.

Persistence helps, but it is not required. If `local = 16` and the history
is empty, support is already 8.96. A burst near 470 Hz can pass with a
gain of about 0.93 on its very first frame.

The normal gain starts at 0.055 and approaches 1 as support grows. The
filter favours lower frequencies when evidence is marginal. **850 Hz is
not a cutoff**: it is roughly where that preference falls to half its
maximum. Strong evidence can still pass at 2.8 kHz. A separate taper
brings the gain to zero at the band edges, about 94 Hz and 3.4 kHz.

### Weak carriers

The receiver divides aligned carrier power by its scaled noise estimate.
Call this internal ratio `cn`. The weak-curve weight rises linearly from
0 to 1 as `cn` goes from 0.08 to 0.25, stays at 1 through 3, then falls
linearly to 0 at 8. Outside that range the normal curve applies.

To read the plots, assume a steady, aligned carrier with equal white noise
in I and Q, above the minimum noise floor. Under this model `cn` is
approximately 8 times the per-sample carrier-to-noise **power** ratio in
automatic mode and 2 times that ratio at each dual demodulator's input.
Convert decibels to power with `10^(dB / 10)` before applying either factor.
These are approximate reference points, not calibrated signal readings:

| Mode | Curve fully in | Fades to zero |
| --- | --- | --- |
| Single frequency | −15.05 to −4.26 dB | at −20 and 0 dB |
| Each dual channel | −9.03 to +1.76 dB | at −13.98 and +6.02 dB |

The weak curve gives history more weight. Its horizontal axis is
`excess = max(0, (0.42 × local + 0.58 × recent − 1) / 3)`.
It starts at 0.02 to reduce hiss in pauses and can boost a well-supported
bin to 1.15. The receiver blends the two curves **before** the edge taper.

For our reply, suppose the per-sample power ratio is −10 dB. In automatic
mode `cn ≈ 8 × 0.1 = 0.8`, so the weak curve applies in full. The aligned
750 Hz tone is in bin 32, well inside the passband.

## 7. Setting the level

![Confidence approaches 0.04 as carrier power tends to zero. After overlap-add, a soft limiter keeps the output within ±29,000.](figures/level-control.svg)

Digital gain follows the carrier, with two safeguards:

- **Confidence.** The volume multiplier is
  `0.04 + 0.96 × (cn / (cn + 0.35))²`. At zero estimated carrier power,
  it is 0.04. That reduces amplitude by `20 × log₁₀(0.04) ≈ −28 dB`
  compared with a multiplier of 1, all else equal. It does **not** predict
  a fixed gap between hiss and speech. The input noise, modulation and
  speech filter also affect what you hear.
- **A check for sudden bursts.** A loud transmission starting near a frame
  edge can be hidden by the Hann window. The receiver also measures the
  unwindowed signal within ±3.4 kHz of the selected peak bin, or across
  the entire 12 kHz input in dual mode. If `0.7 × hop × RMS` exceeds
  `√(carrier power + noise power)`, the larger estimate sets the level
  and reduces the gain. Here RMS is the root mean square amplitude and
  `hop` counts input samples per step.

The inverse FFT turns the filtered frequencies back into samples. The
receiver applies each frame's gain and **combines the overlapping halves
before limiting**. A smooth `tanh` curve rounds off large peaks in the
combined signal. The result is signed 16-bit PCM bounded by ±29,000.
In the synthetic 34 dB handoff test, the two steady tones end up within
4 dB of each other and every sample has magnitude below 26,000. That is
a test result, not a second limiter threshold.

**What comes out?** The two sidebands now describe one real 750 Hz tone.
At 12,000 samples per second a cycle lasts 16 samples, so each 256-sample
output hop carries 16 cycles of that steady tone. The −4,852 Hz offset
has disappeared from the audio without moving the dial.

## 8. Two frequencies at once

![One wide capture feeds two filters and two demodulators. Their separate 12 kHz audio outputs are averaged.](figures/dual-channel.svg)

With two selections 2 kHz to 2 MHz apart, the dongle captures one 2.4 MHz
slice containing both. Each channel is then:

1. **shifted** so its selected frequency sits at 0 Hz. A 321-tap filter
   combines this shift with a 50:1 reduction in sample rate to 48 kHz;
2. **filtered** again with 193 taps and reduced to 12 kHz. The cutoff on
   either side of 0 Hz is the smaller of 4 kHz and `0.65 × spacing`;
3. **demodulated** by its own copy of the same receiver described above,
   with its own carrier tracking, interference memory and gain.

The two receivers adjust their gains separately, then average their
limited audio samples into one mono stream. **Separate gain controls do
not isolate overlapping signals.** At 2 kHz spacing, each filter reaches
1.3 kHz on either side of its centre. The nominal passbands overlap by
600 Hz. A strong transmission can therefore mask a weak one even before
the mix, and both lose some high-frequency speech detail.

For example, if two frequencies are 5 kHz apart, the cutoff is
3.25 kHz per side. The tuner centres the capture 150 kHz above the
midpoint for gaps below 160 kHz and 40 kHz above it otherwise. That keeps
the tuner's centre spike and mirror images away from both selected carriers.

## 9. What this cannot do

- **It cannot guarantee intelligible speech.** Filtering can reveal a
  pattern in noise, but it cannot reconstruct missing words.
- **It does not adjust the hardware gain.** The dongle's gain is fixed
  at 49.6 dB. A strong
  signal that overloads the front end will still distort.
- **It does not identify speakers or channels.** The ±1.2 kHz preference is
  a heuristic that favours the selected frequency, not a guarantee about who
  is talking.
- **The weak-carrier curve trades clarity for quiet.** Very faint consonants
  can be softened along with the hiss.

## 10. Where each step lives

| Step | File | Function or class |
| --- | --- | --- |
| Capture arguments and pair geometry | `src/radio-config.js` | `atcRtlArgs`, `dualCapture` |
| Stream framing | `src/airband.js` | `Airband._transform` |
| Mixing and decimation | `native/dual.hpp` | `Channel::process` |
| Carrier search | `native/airband.hpp` | `findCarrier`, `sidebandScore` |
| Carrier alignment | `native/airband.hpp` | `alignCarrier` |
| Speech filter and weak-carrier curve | `native/airband.hpp` | `filterSpeech` |
| Level, overlap-add, limiter | `native/airband.hpp` | `render` |
| FFT (vDSP on Apple, vectorized C++ elsewhere) | `native/fft.hpp` | `Fourier::forward` |
| Node-API binding | `native/addon.cpp` | `create`, `processFrame` |
| Direct PCM and compressed streams | `src/tuner.js` | `startAudioLocked`, `broadcast` |

## 11. What the tests pin down

These tests in [`test/airband.test.js`](../test/airband.test.js) use
synthetic signals. They check tone recovery and signal levels, not whether
a listener can understand a particular speaker.

| Behaviour | Test |
| --- | --- |
| Follows replies out to both 10 kHz edges | `a single tune follows alternating AM replies out to both 10 kHz edges` |
| AM evidence and the ±1.2 kHz preference | `a stronger bare carrier or an adjacent AM sideband cannot hide a weak reply` |
| Two channels from one capture, mixed to mono | `one wide capture delivers a loud call and weak reply in mono at close and wide spacing` |
| Framing that tolerates split reads | `recovers a weak off-frequency AM tone above noise even with split IQ pairs` |
| Level control across a 34 dB jump | `levels a 34 dB handoff and recovers the weak reply within 60 ms` |
| Empty channels stay quiet | `does not raise empty-channel noise to speech volume` |
| Weak-carrier curve: tone retained, hiss reduced | `keeps weak offset speech clear of hiss during pauses on the same carrier` |
| Interference memory and its reset | `rejects a one-sided whistle without suppressing that pitch in the next AM reply` |
| Time smoothing of evidence | `recovers changing weak AM modulation instead of amplifying uncorrelated noise` |

## Reproducing the figures

From the project root, run `node docs/figures.mjs` to regenerate all seven
SVGs, or `node docs/figures.mjs --check` to verify them without writing.
The [generator](figures.mjs) checks the four blend thresholds, selected
decibel conversions, gain limits, overlap midpoint and example frequencies.
The plots illustrate the formulas in [the demodulator](../native/airband.hpp);
update both together if the filter changes.
