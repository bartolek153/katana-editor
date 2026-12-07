cmake_minimum_required(VERSION 3.22)
project(katana_audio C)

# libusb 1.0.30 (src/main/cpp/libusb), compilada junto: só o backend Linux/usbfs, sem descoberta de
# dispositivos (o fd vem do UsbManager e entra por libusb_wrap_sys_device).
set(LIBUSB ${CMAKE_CURRENT_SOURCE_DIR}/src/main/cpp/libusb)

add_library(katana_audio SHARED
  src/main/cpp/katana_audio.c
  src/main/cpp/audio_core.c
  ${LIBUSB}/libusb/core.c
  ${LIBUSB}/libusb/descriptor.c
  ${LIBUSB}/libusb/hotplug.c
  ${LIBUSB}/libusb/io.c
  ${LIBUSB}/libusb/sync.c
  ${LIBUSB}/libusb/strerror.c
  ${LIBUSB}/libusb/os/linux_usbfs.c
  ${LIBUSB}/libusb/os/events_posix.c
  ${LIBUSB}/libusb/os/threads_posix.c
  ${LIBUSB}/libusb/os/linux_netlink.c
)
target_include_directories(katana_audio PRIVATE ${LIBUSB}/android ${LIBUSB}/libusb ${LIBUSB}/libusb/os)
target_compile_options(katana_audio PRIVATE -pthread -O2 -Wall -Wno-unused-parameter)
# afinador (app/native/tuner): roda na thread de escrita da captura, sobre o canal 3 (guitarra seca)
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../../../native/tuner ${CMAKE_CURRENT_BINARY_DIR}/tuner)
target_link_libraries(katana_audio log m katana_tuner)
