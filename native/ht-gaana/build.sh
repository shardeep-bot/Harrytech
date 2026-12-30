#!/bin/sh
# Builds the two native parts for the head unit (x86_64). Needs gcc and musl-tools.
set -e
cd "$(dirname "$0")"
musl-gcc -static -O2 -Wall -Wextra -Werror src/gaana_launch.c -o gaana-launch
gcc -O2 -Wall -Wextra -Werror -ffile-prefix-map="$PWD"=. -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 -Wl,--wrap=__libc_start_main src/audio_bridge.c -Wl,--no-as-needed -l:libdl.so.2 -Wl,--as-needed -o audio-bridge
strip gaana-launch audio-bridge
# nothing newer than the head unit's glibc 2.27
readelf --dyn-syms -W audio-bridge | grep -oE 'GLIBC_[0-9.]+' | sort -uV
