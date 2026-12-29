// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

#pragma once

#include "fft.hpp"
#include <algorithm>
#include <cstdint>

namespace airband {

constexpr int rate = 12000;
constexpr int bin(int hz) { return (hz * size + rate / 2) / rate; }
constexpr double square(double x) { return x * x; }
using PCM = std::array<int16_t, hop>;

// Keep the same 43 ms window and 21 ms hop for both IQ rates.
template<int bits, int searchHz>
class Demodulator {
    static constexpr int size = 1 << bits;
    static constexpr int hop = size / 2;
    static constexpr int decimation = size / airband::size;
    using Frame = std::array<double, size>;
    using Spectrum = std::array<double, hop>;
    const double noiseFloor;
    Fourier<bits> fft;
    Frame window{}, re{}, im{};
    Spectrum interference{}, recent{}, tail{};
    double previousCarrier = 0;
    double previousStep = 0;

    double power(int k) const { return square(re[k]) + square(im[k]); }

    double sidebandScore(int peak, double floor) const {
        // For AM, opposite sidebands are conjugates after removing the carrier phase.
        const double c = (square(re[peak]) - square(im[peak])) / power(peak);
        const double s = 2 * re[peak] * im[peak] / power(peak);
        double score = 0;
        for (int k = bin(200); k <= bin(3300); ++k) {
            const int l = (peak + size - k) % size, r = (peak + k) % size;
            const double match = c * (re[l] * re[r] - im[l] * im[r]) +
                                 s * (re[l] * im[r] + im[l] * re[r]);
            // Penalize one-sided energy so a loud neighboring carrier can't win on its own.
            score += std::max(0.0, 2 * match - 0.65 * (power(l) + power(r)) - 2 * floor);
        }
        return std::min(score, power(peak));
    }

    int findCarrier() const {
        constexpr int radius = bin(searchHz);
        int peak = 0;
        for (int k = -radius; k <= radius; ++k) {
            const int index = (k + size) % size;
            if (power(index) > power(peak)) peak = index;
        }
        if constexpr (decimation == 1) return peak;

        std::array<double, 2 * radius + 1> levels;
        for (int k = -radius; k <= radius; ++k) levels[k + radius] = power((k + size) % size);
        std::nth_element(levels.begin(), levels.begin() + radius, levels.end());
        const double floor = std::max(noiseFloor, levels[radius]);
        // Keep the strongest carrier during pauses unless another peak has clear AM support.
        double best = 6 * floor;
        double bestCentered = best;
        int centered = -1;
        for (int k = -radius; k <= radius; ++k) {
            const int index = (k + size) % size;
            const double p = power(index);
            if (p < 16 * floor || p < power((index + size - 1) % size) ||
                p < power((index + 1) % size)) continue;
            const double score = sidebandScore(index, floor);
            // Prefer a modulated signal on the selected channel over a louder adjacent call.
            if (std::abs(k) <= bin(1200) && score > bestCentered) {
                centered = index;
                bestCentered = score;
            }
            if (score > best) {
                peak = index;
                best = score;
            }
        }
        return centered >= 0 ? centered : peak;
    }

    void alignCarrier(const Frame& i, const Frame& q, int peak) {
        const double left = std::sqrt(power((peak + size - 1) % size));
        const double right = std::sqrt(power((peak + 1) % size));
        const double center = std::sqrt(power(peak));
        const double delta = 2 * (right - left) / std::max(1.0, left + 2 * center + right);
        const double frequency = (peak > hop ? peak - size : peak) + delta;
        const double step = tau * frequency / size;
        const double phase = std::atan2(im[peak], re[peak]) - tau / 2 * delta;

        // Restart the oscillator each frame to bound phase drift.
        double c = std::cos(phase), s = std::sin(phase);
        const double dc = std::cos(step), ds = std::sin(step);
        for (int n = 0; n < size; ++n) {
            re[n] = i[n] * c + q[n] * s;
            im[n] = q[n] * c - i[n] * s;
            const double next = c * dc - s * ds;
            s = s * dc + c * ds;
            c = next;
        }
        fft.forward(re, im);
        const double carrier = std::abs(re[0]);
        if (std::abs(step - previousStep) > 2 * tau / size ||
            carrier > 3 * previousCarrier || previousCarrier > 3 * carrier) {
            interference.fill(1);
            recent.fill(0);
        }
        previousCarrier = carrier;
        previousStep = step;
    }

    double filterSpeech() {
        constexpr int low = bin(100), high = bin(3400);
        Spectrum quadrature, evidence;
        for (int k = low; k <= high; ++k) {
            const int mirror = size - k;
            quadrature[k] = (square(re[k] - re[mirror]) + square(im[k] + im[mirror])) / 4;
            re[k] = (re[k] + re[mirror]) / 2;
            im[k] = (im[k] - im[mirror]) / 2;
        }
        double noise = 0;
        for (int k = bin(200); k < bin(3300); ++k) noise += quadrature[k];
        noise = std::max(noiseFloor, noise / (bin(3300) - bin(200)));
        // One-sided interference also appears in quadrature, unlike aligned AM.
        for (int k = low; k <= high; ++k) {
            interference[k] = 0.82 * interference[k] + 0.18 * quadrature[k] / noise;
            const double floor = noise * (1 + std::max(0.0, interference[k] - 1.6));
            evidence[k] = std::min(16.0, (square(re[k]) + square(im[k])) / floor);
        }
        for (auto* channel : {&re, &im}) {
            std::fill_n(channel->begin(), low + 1, 0);
            std::fill(channel->begin() + high, channel->end(), 0);
        }
        // Blend only on weak carriers, not empty spectrum or strong aircraft.
        const double noisePower = noise * airband::size * 2 / 3;
        const double cn = square(previousCarrier) / noisePower;
        const double weak = std::clamp((8 - cn) / 5, 0.0, 1.0)
                          * std::clamp((cn - 0.08) / 0.17, 0.0, 1.0);
        for (int k = low + 1; k < high; ++k) {
            const double local = (evidence[k - 1] + 4 * evidence[k] + evidence[k + 1]) / 6;
            const double support = 0.56 * local + 0.44 * recent[k];
            const double threshold = 5.8 + std::clamp((k - 45) / 60.0, 0.0, 1.0);
            const double speechPrior = 1 / (1 + square(k / double(bin(850))));
            const double absenceLogOdds = threshold + 1.5 - 2.7 * speechPrior - 1.4 * support;
            const double presence = 1 / (1 + std::exp(absenceLogOdds));
            double gain = 0.055 + 0.945 * presence * support / (support + 0.7);
            if (weak > 0) {
                // Only sustained energy above the normalized noise floor earns extra gain.
                const double excess = std::max(0.0, (0.42 * local + 0.58 * recent[k] - 1) / 3);
                const double odds = excess * square(excess * speechPrior);
                const double softGain = std::min(1.15, 0.02 + 2.4 * odds / (1 + odds));
                gain += weak * (softGain - gain);
            }
            recent[k] = 0.55 * recent[k] + 0.45 * local;
            const double pass = std::min({1.0, (k - low) / 3.0, (high - k) / 12.0});
            re[k] *= pass * gain;
            im[k] *= pass * gain;
            re[size - k] = re[k];
            im[size - k] = -im[k];
        }
        return noisePower;
    }

    PCM render(double noisePower, double rms) {
        const double power = square(previousCarrier);
        const double confidence = 0.04 + 0.96 * square(power / (power + 0.35 * noisePower));
        const double level = std::max(std::sqrt(power + noisePower), 0.7 * hop * rms);
        const double gain = 0.65 * confidence * hop / (level * size);
        // filterSpeech has already removed everything above 3.4 kHz.
        std::array<double, airband::hop> samples;
        for (int j = 0; j < airband::hop; ++j) {
            const int n = j * decimation;
            const double a = window[n], b = window[n + hop];
            samples[j] = (tail[j] + a * re[n] * gain) / (a * a + b * b);
            tail[j] = b * re[n + hop] * gain;
        }
        decltype(samples) limited;
#ifdef __APPLE__
        const int count = airband::hop;
        vvtanh(limited.data(), samples.data(), &count);
#else
        for (int n = 0; n < airband::hop; ++n) limited[n] = std::tanh(samples[n]);
#endif
        PCM pcm;
        for (int n = 0; n < airband::hop; ++n)
            pcm[n] = static_cast<int16_t>(std::floor(29000 * limited[n] + 0.5));
        return pcm;
    }

public:
    using IQ = std::array<int16_t, 2 * size>;
    static constexpr int inputRate = rate * decimation;

    explicit Demodulator(double minimumNoise = 1.0) : noiseFloor(minimumNoise) {
        interference.fill(1);
        for (int n = 0; n < size; ++n) window[n] = (1 - std::cos(tau * n / size)) / 2;
    }

    bool ready() const { return fft.ready(); }

    PCM process(const IQ& frame) {
        double energy = 0;
        Frame i, q;
        for (int n = 0; n < size; ++n) {
            const double x = frame[2 * n], y = frame[2 * n + 1];
            if constexpr (decimation == 1) energy += x * x + y * y;
            i[n] = x * window[n];
            q[n] = y * window[n];
        }
        re = i;
        im = q;
        fft.forward(re, im);
        const int peak = findCarrier();
        alignCarrier(i, q, peak);
        if constexpr (decimation > 1) {
            // The limiter must see loud frame edges hidden by the Hann window, not adjacent channels.
            for (int n = 0; n < size; ++n) {
                i[n] = frame[2 * n];
                q[n] = frame[2 * n + 1];
            }
            fft.forward(i, q);
            for (int k = -bin(3400); k <= bin(3400); ++k) {
                const int index = (peak + k + size) % size;
                energy += square(i[index]) + square(q[index]);
            }
            energy /= size;
        }
        const double noisePower = filterSpeech();
        // Swapping the components makes this an unscaled inverse.
        fft.forward(im, re);
        return render(noisePower, std::sqrt(energy / size));
    }
};

using Receiver = Demodulator<logSize, 1200>;
using IQ = Receiver::IQ;
constexpr int autoRangeHz = 10000;
using AutoReceiver = Demodulator<logSize + 2, autoRangeHz>;
static_assert(AutoReceiver::inputRate / 2 > autoRangeHz + 3400);

} // namespace airband
