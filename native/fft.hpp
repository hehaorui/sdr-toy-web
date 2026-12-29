// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

#pragma once

#include <array>
#include <cmath>
#include <utility>

#ifdef __APPLE__
#include <Accelerate/Accelerate.h>
#endif

namespace airband {

constexpr int logSize = 9;
constexpr int size = 1 << logSize;
constexpr int hop = size / 2;
constexpr double tau = 6.28318530717958647692;
template<int bits>
class Fourier {
    static constexpr int size = 1 << bits;
    static constexpr int hop = size / 2;
    using Frame = std::array<double, size>;
#ifdef __APPLE__
    FFTSetupD setup = vDSP_create_fftsetupD(bits, kFFTRadix2);

public:
    Fourier() = default;
    ~Fourier() { if (setup) vDSP_destroy_fftsetupD(setup); }
    bool ready() const { return setup != nullptr; }

    void forward(Frame& re, Frame& im) const {
        DSPDoubleSplitComplex data{re.data(), im.data()};
        vDSP_fft_zipD(setup, &data, 1, bits, kFFTDirection_Forward);
    }
#else
    Frame cosine{}, sine{};
    std::array<int, size> reversed{};

    // Contiguous twiddles and fixed stage widths let the compiler vectorize butterflies.
    template<int half>
    void stage(Frame& re, Frame& im) const {
        for (int start = 0; start < size; start += 2 * half) {
            for (int n = 0; n < half; ++n) {
                const int i = start + n, j = i + half;
                const double c = cosine[half + n], s = sine[half + n];
                const double r = re[j] * c + im[j] * s;
                const double q = im[j] * c - re[j] * s;
                re[j] = re[i] - r;
                im[j] = im[i] - q;
                re[i] += r;
                im[i] += q;
            }
        }
        if constexpr (half < hop) stage<half * 2>(re, im);
    }

public:
    Fourier() {
        for (int i = 1; i < size; ++i)
            reversed[i] = (reversed[i / 2] >> 1) | ((i & 1) * hop);
        for (int half = 1; half <= hop; half *= 2) {
            for (int n = 0; n < half; ++n) {
                const double angle = tau * n / (2 * half);
                cosine[half + n] = std::cos(angle);
                sine[half + n] = std::sin(angle);
            }
        }
    }
    bool ready() const { return true; }

    void forward(Frame& re, Frame& im) const {
        for (int i = 1; i < size; ++i) {
            if (i < reversed[i]) {
                std::swap(re[i], re[reversed[i]]);
                std::swap(im[i], im[reversed[i]]);
            }
        }
        stage<1>(re, im);
    }
#endif
    Fourier(const Fourier&) = delete;
    Fourier& operator=(const Fourier&) = delete;
};

} // namespace airband
