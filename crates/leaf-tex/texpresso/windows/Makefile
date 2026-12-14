# Run from the patched source root in an MSYS2 UCRT64 shell.
CC = gcc
CXX = g++
PKGS = freetype2 harfbuzz graphite2 fontconfig libpng icu-uc icu-i18n
CPPFLAGS := -D_WIN32_WINNT=0x0a00 -DWIN32_LEAN_AND_MEAN -DNOMINMAX \
           -DSDL_MAIN_HANDLED -D__USE_MINGW_ANSI_STDIO=1 \
           -Isrc/include -Isrc/frontend -Isrc/dvi -Isrc/engine/include \
           -Isrc/engine/main -Isrc/engine/layout -Isrc/engine/dpx -Iwindows
CPPFLAGS += $(shell pkg-config --cflags-only-I $(PKGS) sdl2 mupdf)
CFLAGS = -O2 -std=gnu17 -fno-common -fno-data-sections
CXXFLAGS = -O2 -std=c++17
LDFLAGS = -Wl,--stack,16777216

COMMON = src/common/utils.c src/common/texlive_provider.c windows/provider.c
FRONT = windows/worker.c $(filter-out src/frontend/loader.c src/frontend/proxy.c \
        %.re2c.c,$(wildcard src/frontend/*.c src/dvi/*.c))
STATE = $(wildcard src/engine/engine/*.c) src/engine/main/main.c
ENGINE = windows/snapshot.c $(STATE) $(wildcard src/engine/dpx/*.c) \
         src/engine/main/formats.c src/engine/main/texpresso_protocol.c src/engine/main/zlib_md5.c
LAYOUT = $(wildcard src/engine/engine/*.cpp src/engine/layout/*.cpp)

.PHONY: all
all: texpresso.exe texpresso-xetex.exe

texpresso.exe: $(FRONT:.c=.o) $(COMMON:.c=.o) windows/app.o
	$(CXX) $(LDFLAGS) -o $@ $^ -lmupdf -lSDL2 -lfreetype -lharfbuzz -lxxhash -lz -lwinpthread

texpresso-xetex.exe: $(ENGINE:.c=.o) $(LAYOUT:.cpp=.o) $(COMMON:.c=.o) windows/app.o
	$(CXX) $(LDFLAGS) -o $@ $^ $(shell pkg-config --libs $(PKGS)) -lxxhash -lz -lwinpthread

# Keep the protocol, C++ resources and snapshot manager outside the saved sections.
$(STATE:.c=.o): %.o: %.c
	$(CC) $(CPPFLAGS) $(CFLAGS) -include windows/tracked.h -c $< -o $@
	objcopy --rename-section .data=.txpd --rename-section .bss=.txpb $@

windows/app.o: windows/app.rc windows/app.manifest
	windres $< -O coff -o $@
