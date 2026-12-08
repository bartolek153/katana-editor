package expo.modules.katanausb

/** Ponte para o C (katana_audio.c + audio_core.c): captura isócrona com libusb no fd do UsbDeviceConnection. */
object KatanaAudio {
  init {
    System.loadLibrary("katana_audio")
  }

  // índices do vetor de status (audio_core.h AC_S_* e katana_audio.c S_*)
  const val S_RECORDING = 0
  const val S_REC_FRAMES = 1
  const val S_FRAMES_IN = 2
  const val S_PACKETS = 3
  const val S_EMPTY = 4
  const val S_PKT_ERRORS = 5
  const val S_XFER_ERRORS = 6
  const val S_OVERRUN = 7
  const val S_MISALIGNED = 8
  const val S_ABSURD = 9
  const val S_RING_FRAMES = 10
  const val S_REC_LOST = 11
  const val S_REC_PKT_ERRORS = 12
  const val S_USB_DEAD = 13
  const val S_RESULT_SEQ = 14
  const val S_PEAK = 15 // 4 canais
  const val S_RMS = 19 // 4 canais
  const val S_CLIPS = 23 // 4 canais
  const val S_RUNNING = 27
  const val S_CPU_USB_MS = 28
  const val S_CPU_WRITER_MS = 29
  const val S_TOTAL = 30

  // layouts do WAV (AC_LAYOUT_*)
  const val LAYOUT_STEREO = 0
  const val LAYOUT_STEREO_DRY = 1
  const val LAYOUT_QUAD = 2

  /** Liga a captura contínua (interface/alt/endpoint isócrono). "" = ok, senão a mensagem de erro. */
  @JvmStatic external fun nativeStartCapture(fd: Int, iface: Int, alt: Int, ep: Int): String

  /** Desliga a captura; uma gravação ativa é fechada (WAV válido). */
  @JvmStatic external fun nativeStopCapture()

  /** "" = ok. dryPath só no LAYOUT_STEREO_DRY. */
  @JvmStatic external fun nativeStartRecording(path: String, dryPath: String?, layout: Int, fadeMs: Int): String

  /** JSON {"rc":0|1|-1,"result":{...}}. */
  @JvmStatic external fun nativeStopRecording(timeoutMs: Int): String

  /** JSON da última gravação fechada. */
  @JvmStatic external fun nativeLastResult(): String

  /** Preenche out (S_TOTAL) e zera a janela do medidor. */
  @JvmStatic external fun nativeStatus(out: DoubleArray)

  /** Relógio da gravação em andamento: out = [início ns, quadros escritos, fim ns]. 1 = gravando. */
  @JvmStatic external fun nativeRecordingClock(out: DoubleArray): Int

  /** Último erro da thread USB ("" se nenhum). */
  @JvmStatic external fun nativeError(): String

  /**
   * Afinador (canal 3, na thread de escrita): liga/desliga e configura. strings = notas MIDI das cordas
   * (grave → aguda; vazio = cromático); fmin = menor frequência procurada (0 = padrão).
   */
  @JvmStatic external fun nativeTunerConfig(on: Boolean, a4: Float, strings: FloatArray, fmin: Float)

  /** Último resultado do afinador em out (TUNER_COUNT valores; ver T_*). seq = −1: nada ainda. */
  @JvmStatic external fun nativeTunerRead(out: DoubleArray)

  const val T_ACTIVE = 0
  const val T_HZ = 1
  const val T_MIDI = 2
  const val T_CENTS = 3
  const val T_CONFIDENCE = 4
  const val T_LEVEL_DB = 5
  const val T_STRING_INDEX = 6
  const val T_STRING_CENTS = 7
  const val T_SEQ = 8
  const val TUNER_COUNT = 9

  /** Cabeçalho de um WAV (repair = corrige um nosso com cabeçalho velho). JSON. */
  @JvmStatic external fun nativeWavInfo(path: String, repair: Boolean): String
}
