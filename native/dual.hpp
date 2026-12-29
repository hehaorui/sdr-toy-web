// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

#pragma once

#include "airband.hpp"
#include <complex>

namespace airband {

constexpr int wideRate = 2400000;
constexpr int intermediate = 4 * rate;
constexpr int stride = wideRate / intermediate;
using WideIQ = std::array<uint8_t, 2 * hop * (wideRate / rate)>;
using Complex = std::complex<double>;

template<int radius>
double lowpass(int n, double cutoff) {
    const double x = tau * n;
    const double window = 0.42 + 0.5 * std::cos(x / (2 * radius)) + 0.08 * std::cos(x / radius);
    return window * (n ? 2 * std::sin(cutoff * x) / x : 2 * cutoff);
}

class Channel {
    static constexpr int first = 160, last = 96;
    std::array<Complex, 2 * first + 1> mixer;
    std::array<double, 2 * last + 1> filter;
    std::array<Complex, 2 * last + 4 * hop> baseband{};
    Complex phase{1, 0}, step;
    IQ frame{};
    static constexpr double scale = 128;
    // ADC quantization variance after decimation and Hann weighting limits idle-channel gain.
    Receiver receiver{scale * scale / 12 * rate / wideRate * size * 3 / 8};

public:
    using Samples = std::array<Complex, 2 * first + WideIQ{}.size() / 2>;
    Channel(double offset, double spacing) {
        const double angle = -tau * offset / wideRate;
        step = std::polar(1.0, angle * stride);
        // Mix inside the first decimating filter, so the oscillator advances at 48 kHz.
        for (int n = -first; n <= first; ++n)
            mixer[n + first] = std::polar(1.0, angle * n) * lowpass<first>(n, 24000.0 / wideRate);
        const double cutoff = std::min(4000.0, spacing * 0.65);
        for (int n = -last; n <= last; ++n)
            filter[n + last] = lowpass<last>(n, cutoff / intermediate);
    }

    bool ready() const { return receiver.ready(); }

    PCM process(const Samples& samples) {
        for (int i = 0; i < 4 * hop; ++i) {
            Complex sum{};
            for (int k = 0; k <= 2 * first; ++k)
                sum += samples[i * stride + k] * mixer[k];
            baseband[2 * last + i] = sum * phase;
            phase *= step;
        }
        phase /= std::abs(phase);
        std::copy_n(frame.begin() + size, size, frame.begin());
        for (int i = 0; i < hop; ++i) {
            Complex sum{};
            for (int k = 0; k <= 2 * last; ++k)
                sum += baseband[4 * i + k] * filter[k];
            frame[size + 2 * i] = std::clamp(std::round(scale * sum.real()), -32768.0, 32767.0);
            frame[size + 2 * i + 1] = std::clamp(std::round(scale * sum.imag()), -32768.0, 32767.0);
        }
        std::copy_n(baseband.begin() + 4 * hop, 2 * last, baseband.begin());
        return receiver.process(frame);
    }
};

class DualReceiver {
    Channel a, b;
    Channel::Samples samples{};

public:
    DualReceiver(double left, double right)
        : a(left, std::abs(left - right)), b(right, std::abs(left - right)) {}
    bool ready() const { return a.ready() && b.ready(); }

    PCM process(const WideIQ& iq) {
        constexpr auto count = WideIQ{}.size() / 2;
        constexpr auto history = Channel::Samples{}.size() - count;
        std::copy_n(samples.begin() + count, history, samples.begin());
        for (size_t n = 0; n < count; ++n)
            samples[history + n] = Complex(iq[2 * n] - 127.5, iq[2 * n + 1] - 127.5);
        auto mono = a.process(samples);
        const auto other = b.process(samples);
        for (int i = 0; i < hop; ++i)
            mono[i] = (int(mono[i]) + other[i]) / 2;
        return mono;
    }
};
} // namespace airband
