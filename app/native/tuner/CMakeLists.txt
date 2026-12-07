# Motor do afinador como biblioteca estática, para ligar ao módulo nativo de captura (Android/NDK):
#   add_subdirectory(<caminho>/app/native/tuner ${CMAKE_CURRENT_BINARY_DIR}/tuner)
#   target_link_libraries(katana_audio katana_tuner)
# Testes no host: make -C app/native/tuner test (Makefile ao lado).
cmake_minimum_required(VERSION 3.22)
project(katana_tuner C)

add_library(katana_tuner STATIC tuner.c)
target_include_directories(katana_tuner PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
target_compile_options(katana_tuner PRIVATE -O2 -std=c99)
target_link_libraries(katana_tuner PUBLIC m)
