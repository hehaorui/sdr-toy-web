# SPDX-License-Identifier: LicenseRef-MITNC-1.1
# Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE

platform := $(shell node -p process.platform)
arch := $(shell node -p process.arch)
NODE_INCLUDE ?= $(shell node -p "require('path').resolve(process.execPath, '../../include/node')")
target := build/airband-$(platform)-$(arch).node

.PHONY: all clean
all: $(target)

clean:
	rm -rf build

ifeq ($(platform),linux)
all: build/usb-reset

build/usb-reset: native/usb-reset.cpp Makefile
	mkdir -p build
	$(CXX) -std=c++17 -O2 -Wall -Wextra $(CXXFLAGS) $< $(LDFLAGS) -o $@
endif

ifeq ($(platform),darwin)
  flags := -bundle -undefined dynamic_lookup -framework Accelerate
  ifeq ($(arch),arm64)
    flags += -arch arm64
  else
    flags += -arch x86_64
  endif
else
  flags := -shared
  ifeq ($(arch),x64)
    flags += -march=native
  endif
endif

$(target): native/addon.cpp native/airband.hpp native/dual.hpp native/fft.hpp Makefile
	mkdir -p build
	$(CXX) -std=c++17 -O3 -fPIC -fno-math-errno -Wall -Wextra -DNAPI_VERSION=8 \
		-I"$(NODE_INCLUDE)" $(CXXFLAGS) native/addon.cpp $(flags) $(LDFLAGS) -o $@
