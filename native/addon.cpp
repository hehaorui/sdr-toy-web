// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

#include "dual.hpp"
#if __has_include(<node_api.h>)
#include <node_api.h>
#else
#include <node/node_api.h>
#endif
#include <cstring>
#include <memory>
#include <new>

static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "Expected little-endian IQ and PCM");

namespace {

napi_value fail(napi_env env, const char* message) {
    napi_throw_error(env, nullptr, message);
    return nullptr;
}

template<class Processor, class Input>
napi_value processFrame(napi_env env, napi_callback_info info) {
    size_t argc = 1, bytes;
    napi_value input, output;
    void *state, *data;
    bool buffer;
    if (napi_get_cb_info(env, info, &argc, &input, nullptr, &state) != napi_ok ||
        argc != 1 || napi_is_buffer(env, input, &buffer) != napi_ok || !buffer ||
        napi_get_buffer_info(env, input, &data, &bytes) != napi_ok ||
        bytes != sizeof(Input)) {
        napi_throw_type_error(env, nullptr, "Expected one complete airband IQ frame");
        return nullptr;
    }
    Input frame;
    std::memcpy(frame.data(), data, bytes);
    const auto pcm = static_cast<Processor*>(state)->process(frame);
    if (napi_create_buffer_copy(env, sizeof(pcm), pcm.data(), nullptr, &output) != napi_ok)
        return fail(env, "Cannot allocate airband PCM buffer");
    return output;
}

template<class Processor>
void destroy(napi_env, void* state, void*) {
    delete static_cast<Processor*>(state);
}

template<class Processor, class Input, class... Args>
napi_value makeProcessor(napi_env env, Args... args) {
    std::unique_ptr<Processor> receiver(new (std::nothrow) Processor(args...));
    if (!receiver || !receiver->ready()) return fail(env, "Cannot initialize airband DSP");
    napi_value process;
    if (napi_create_function(env, "processFrame", NAPI_AUTO_LENGTH, processFrame<Processor, Input>,
                             receiver.get(), &process) != napi_ok ||
        napi_add_finalizer(env, process, receiver.get(), destroy<Processor>, nullptr, nullptr) != napi_ok)
        return fail(env, "Cannot create airband processor");
    receiver.release();
    return process;
}

napi_value create(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value offsets[2];
    if (napi_get_cb_info(env, info, &argc, offsets, nullptr, nullptr) != napi_ok)
        return fail(env, "Cannot read airband offsets");
    if (argc == 0) return makeProcessor<airband::AutoReceiver, airband::AutoReceiver::IQ>(env);
    double a, b;
    if (argc != 2 || napi_get_value_double(env, offsets[0], &a) != napi_ok ||
        napi_get_value_double(env, offsets[1], &b) != napi_ok ||
        !(std::abs(a) < airband::wideRate / 2 && std::abs(b) < airband::wideRate / 2 && a != b))
        return fail(env, "Invalid dual airband offsets");
    return makeProcessor<airband::DualReceiver, airband::WideIQ>(env, a, b);
}
} // namespace

NAPI_MODULE_INIT() {
    napi_value factory, rate, iqRate, frameBytes, wideRate, wideBytes;
    if (napi_create_function(env, "create", NAPI_AUTO_LENGTH, create, nullptr, &factory) != napi_ok ||
        napi_create_uint32(env, airband::rate, &rate) != napi_ok ||
        napi_create_uint32(env, airband::AutoReceiver::inputRate, &iqRate) != napi_ok ||
        napi_create_uint32(env, sizeof(airband::AutoReceiver::IQ), &frameBytes) != napi_ok ||
        napi_create_uint32(env, airband::wideRate, &wideRate) != napi_ok ||
        napi_create_uint32(env, sizeof(airband::WideIQ), &wideBytes) != napi_ok ||
        napi_set_named_property(env, exports, "wideRate", wideRate) != napi_ok ||
        napi_set_named_property(env, exports, "wideBytes", wideBytes) != napi_ok ||
        napi_set_named_property(env, exports, "create", factory) != napi_ok ||
        napi_set_named_property(env, exports, "rate", rate) != napi_ok ||
        napi_set_named_property(env, exports, "iqRate", iqRate) != napi_ok ||
        napi_set_named_property(env, exports, "frameBytes", frameBytes) != napi_ok)
        return fail(env, "Cannot load airband DSP");
    return exports;
}
