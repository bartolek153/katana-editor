package expo.modules.katanausb

/** Ponte para o C (katana_audio.c): captura isócrona com libusb no fd do UsbDeviceConnection. */
object KatanaAudio {
  init {
    System.loadLibrary("katana_audio")
  }

  /** Bloqueia até terminar (ou nativeStop). Devolve um JSON com o resumo. */
  @JvmStatic external fun nativeRecord(fd: Int, iface: Int, alt: Int, ep: Int, seconds: Int, path: String): String

  @JvmStatic external fun nativeStop()
}
