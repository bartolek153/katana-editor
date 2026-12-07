#!/bin/sh
# Compila e roda os testes do núcleo da gravação no PC (gcc ou clang, com sanitizers).
# Uso: sh run.sh            (KATANA_RAW=captura.raw sh run.sh também testa com uma captura real)
set -e
here=$(cd "$(dirname "$0")" && pwd)
out=${TMPDIR:-/tmp}/katana_audio_test_bin
cc=${CC:-cc}
$cc -std=c11 -D_GNU_SOURCE -O1 -g -Wall -Wextra -Wno-unused-parameter -pthread \
  -fsanitize=address,undefined -fno-omit-frame-pointer \
  -o "$out" "$here/test_audio_core.c" "$here/../audio_core.c" -lm
"$out"
