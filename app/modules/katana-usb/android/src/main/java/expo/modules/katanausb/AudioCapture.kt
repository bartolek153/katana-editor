package expo.modules.katanausb

import android.app.Activity
import android.content.Context
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbInterface
import android.os.BatteryManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import android.view.WindowManager
import expo.modules.kotlin.exception.CodedException
import org.json.JSONObject
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Captura contínua do áudio USB (interface 2 alt 1, iso IN 0x8E) e gravação em WAV, por cima do
 * KatanaAudio (C). A captura fica ligada enquanto a aba Studio está aberta (ou enquanto grava); gravar só
 * liga/desliga a escrita no C, então começar/parar não corta nem perde quadros.
 *
 * Eventos: onAudioLevel (a cada ~50 ms: nível por canal, tempo gravado, contadores, CPU/bateria a cada 1 s)
 * e onAudioStatus (captura ligou/desligou, gravação começou/terminou, erros).
 */
class AudioCapture(
  private val context: () -> Context,
  private val activity: () -> Activity?,
  private val emit: (String, Map<String, Any?>) -> Unit,
) {
  companion object {
    const val TAG = "KatanaAudio"
    const val AUDIO_IN_INTERFACE = 2
    const val AUDIO_IN_ALT = 1
    const val AUDIO_IN_EP = 0x8E
    const val RATE = 48000.0
    const val LEVEL_MS = 50L
    const val DIR = "gravacoes"
    const val DRY_SUFFIX = "_seco.wav"
    const val MIX_SUFFIX = "_mix.wav" // tomada misturada com a música (katana-player mixTake)
    const val SYNC_SUFFIX = ".sync.json" // alinhamento com a música (escrito pelo JS)
    const val CAM_SUFFIX = "_cam.mp4" // vídeo cru da câmera (com o som do microfone, só para alinhar)
    const val VIDEO_SUFFIX = "_video.mp4" // vídeo + som da tomada/mix, alinhados (katana-player muxVideo)
    const val VIDEO_JSON_SUFFIX = ".video.json" // alinhamento do vídeo (escrito pelo JS)
    private val SIDECARS = listOf(SYNC_SUFFIX, VIDEO_JSON_SUFFIX)
  }

  private val lock = Any()
  private val resultLock = Any()
  private var conn: UsbDeviceConnection? = null
  private var iface: UsbInterface? = null
  @Volatile var capturing = false
    private set
  private var poller: Thread? = null
  @Volatile private var lastSeq = -1.0
  @Volatile private var recPaths: Set<String> = emptySet()
  @Volatile private var recordingNow = false
  @Volatile private var tunerOn = false
  private var tunerSeq = -1.0 // só a thread do medidor mexe
  private val tunerBuf = DoubleArray(KatanaAudio.TUNER_COUNT)

  // CPU / bateria / taxa (janela de ~1 s, só a thread do medidor mexe)
  private var winT = 0L
  private var winCpu = 0L
  private var winUsb = 0.0
  private var winWr = 0.0
  private var winFrames = 0.0
  private var perf: Map<String, Any?> = emptyMap()

  fun dir(): File {
    val ctx = context()
    val d = File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, DIR)
    d.mkdirs()
    return d
  }

  /** Liga a captura no fd da conexão MIDI já aberta (mesmo dispositivo). */
  fun start(dev: UsbDevice, connection: UsbDeviceConnection) {
    synchronized(lock) {
      if (capturing) return
      val i = (0 until dev.interfaceCount).map { dev.getInterface(it) }
        .firstOrNull { it.id == AUDIO_IN_INTERFACE && it.alternateSetting == 0 }
        ?: throw CodedException("NO_AUDIO", "Interface de áudio ($AUDIO_IN_INTERFACE) não encontrada", null)
      // o snd-usb-audio do kernel fica preso às interfaces de áudio: tomar à força solta o driver
      // (mesmo fd → a libusb vê a interface como já tomada por nós)
      if (!connection.claimInterface(i, true)) {
        throw CodedException("CLAIM_FAILED", "Não foi possível tomar a interface de áudio", null)
      }
      val err = KatanaAudio.nativeStartCapture(connection.fileDescriptor, AUDIO_IN_INTERFACE, AUDIO_IN_ALT, AUDIO_IN_EP)
      if (err.isNotEmpty()) {
        runCatching { connection.releaseInterface(i) }
        throw CodedException("CAPTURE_FAILED", "Captura: $err", null)
      }
      conn = connection
      iface = i
      capturing = true
      synchronized(resultLock) { lastSeq = seqNow() }
      winT = 0L
      startPoller()
    }
    emit("onAudioStatus", mapOf("type" to "capture", "capturing" to true))
  }

  /** Desliga a captura (fecha a gravação ativa, se houver). Seguro de chamar de qualquer thread. */
  fun stop(error: String? = null) {
    val p: Thread?
    synchronized(lock) {
      if (!capturing) return
      capturing = false
      KatanaAudio.nativeStopCapture()
      iface?.let { i -> conn?.let { c -> runCatching { c.releaseInterface(i) } } }
      iface = null
      conn = null
      p = poller
      poller = null
    }
    if (p != null && p != Thread.currentThread()) runCatching { p.join(500) }
    checkResult()
    keepScreenOn(false)
    emit("onAudioStatus", mapOf("type" to "capture", "capturing" to false, "error" to error))
  }

  fun startRecording(opts: Map<String, Any?>): Map<String, Any?> {
    if (!capturing) throw CodedException("NOT_CAPTURING", "A captura não está ligada", null)
    val layout = when (opts["layout"] as? String ?: "stereo+dry") {
      "stereo" -> KatanaAudio.LAYOUT_STEREO
      "stereo+dry" -> KatanaAudio.LAYOUT_STEREO_DRY
      "quad" -> KatanaAudio.LAYOUT_QUAD
      else -> throw CodedException("BAD_LAYOUT", "layout deve ser stereo, stereo+dry ou quad", null)
    }
    val fadeMs = ((opts["fadeMs"] as? Number)?.toInt() ?: 3).coerceIn(0, 100)
    val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
    val name = (opts["name"] as? String)?.replace(Regex("[^A-Za-z0-9_-]"), "_")?.take(60)?.ifEmpty { null } ?: "take_$stamp"
    // looper: a tomada vai para a pasta da sessão (gravacoes/loop_…), fora da lista de tomadas
    val sub = (opts["subdir"] as? String)?.takeIf { it.isNotEmpty() }
    if (sub != null && !Regex("loop_[A-Za-z0-9_]{1,60}").matches(sub)) throw CodedException("BAD_PATH", "subdir inválido", null)
    val d = if (sub != null) File(dir(), sub).apply { mkdirs() } else dir()
    var base = name
    var n = 2
    while (File(d, "$base.wav").exists() || File(d, "$base$DRY_SUFFIX").exists()) base = "${name}_${n++}"
    val main = File(d, "$base.wav").absolutePath
    val dry = if (layout == KatanaAudio.LAYOUT_STEREO_DRY) File(d, "$base$DRY_SUFFIX").absolutePath else null
    val err = KatanaAudio.nativeStartRecording(main, dry, layout, fadeMs)
    if (err.isNotEmpty()) throw CodedException("RECORD_FAILED", "Gravar: $err", null)
    recPaths = setOfNotNull(main, dry)
    recordingNow = true
    keepScreenOn(true)
    Log.i(TAG, "gravando em $main${dry?.let { " + $it" } ?: ""}")
    val r = mapOf("path" to main, "dryPath" to dry)
    emit("onAudioStatus", mapOf("type" to "recording", "recording" to true) + r)
    return r
  }

  fun stopRecording(): Map<String, Any?> {
    val json = JSONObject(KatanaAudio.nativeStopRecording(3000))
    val rc = json.getInt("rc")
    if (rc == -1) throw CodedException("STOP_TIMEOUT", "O WAV não fechou a tempo (a captura travou?)", null)
    checkResult()
    keepScreenOn(false)
    return resultMap(json.getJSONObject("result")) + mapOf("wasRecording" to (rc == 0))
  }

  /** Relógio da gravação em andamento (para recortar o WAV enquanto cresce). */
  fun recordingClock(): Map<String, Any?> {
    val o = DoubleArray(3)
    val on = KatanaAudio.nativeRecordingClock(o) == 1
    return mapOf(
      "recording" to on, "startNs" to o[0].takeIf { !it.isNaN() }, "frames" to o[1], "endNs" to o[2].takeIf { !it.isNaN() },
    )
  }

  fun state(): Map<String, Any?> {
    val s = DoubleArray(KatanaAudio.S_TOTAL).also { KatanaAudio.nativeStatus(it) } // zera a janela do medidor: inofensivo
    return mapOf(
      "capturing" to capturing,
      "recording" to (s[KatanaAudio.S_RECORDING] > 0),
      "recSeconds" to s[KatanaAudio.S_REC_FRAMES] / RATE,
      "paths" to recPaths.toList(),
      "error" to KatanaAudio.nativeError().ifEmpty { null },
      "dir" to dir().absolutePath,
    )
  }

  fun list(): List<Map<String, Any?>> {
    val busy = if (capturing && recordingNow) recPaths else emptySet()
    val files = dir().listFiles { f -> f.isFile && f.name.endsWith(".wav") && !f.name.endsWith(DRY_SUFFIX) && !f.name.endsWith(MIX_SUFFIX) } ?: return emptyList()
    return files.sortedByDescending { it.lastModified() }.map { f ->
      val live = f.absolutePath in busy
      val info = JSONObject(KatanaAudio.nativeWavInfo(f.absolutePath, !live))
      val base = f.name.removeSuffix(".wav")
      val dry = File(f.parentFile, base + DRY_SUFFIX).takeIf { it.exists() }
      val mix = File(f.parentFile, base + MIX_SUFFIX).takeIf { it.exists() }
      val sync = File(f.parentFile, base + SYNC_SUFFIX).takeIf { it.exists() }
      val cam = File(f.parentFile, base + CAM_SUFFIX).takeIf { it.exists() }
      val video = File(f.parentFile, base + VIDEO_SUFFIX).takeIf { it.exists() }
      val videoJson = File(f.parentFile, base + VIDEO_JSON_SUFFIX).takeIf { it.exists() }
      if (dry != null && !live) KatanaAudio.nativeWavInfo(dry.absolutePath, true)
      mapOf(
        "path" to f.absolutePath,
        "name" to f.name,
        "dryPath" to dry?.absolutePath,
        "mixPath" to mix?.absolutePath,
        "syncPath" to sync?.absolutePath,
        "camPath" to cam?.absolutePath,
        "videoPath" to video?.absolutePath,
        "videoJsonPath" to videoJson?.absolutePath,
        "bytes" to (f.length() + (dry?.length() ?: 0L)).toDouble(),
        "modified" to f.lastModified().toDouble(),
        "ok" to info.optBoolean("ok"),
        "channels" to info.optInt("channels"),
        "seconds" to info.optDouble("seconds", 0.0),
        "frames" to info.optDouble("frames", 0.0),
        "repaired" to info.optBoolean("repaired"),
        "recording" to live,
        "error" to info.optString("error").ifEmpty { null },
      )
    }
  }

  fun delete(path: String) {
    val d = dir().canonicalFile
    val f = File(path).canonicalFile
    if (f.parentFile != d || !f.name.endsWith(".wav")) throw CodedException("BAD_PATH", "Fora da pasta de gravações", null)
    if (capturing && recordingNow && f.absolutePath in recPaths) {
      throw CodedException("BUSY", "Esta gravação ainda está em andamento", null)
    }
    f.delete()
    if (!f.name.endsWith(DRY_SUFFIX) && !f.name.endsWith(MIX_SUFFIX)) {
      val base = f.name.removeSuffix(".wav")
      for (suf in listOf(DRY_SUFFIX, MIX_SUFFIX, SYNC_SUFFIX, CAM_SUFFIX, VIDEO_SUFFIX, VIDEO_JSON_SUFFIX)) File(d, base + suf).delete()
    }
  }

  /** Arquivo de texto ao lado das gravações (só `<nome>.sync.json` e `<nome>.video.json`). */
  private fun sidecar(path: String): File {
    val d = dir().canonicalFile
    val f = File(path).canonicalFile
    if (f.parentFile != d || SIDECARS.none { f.name.endsWith(it) }) throw CodedException("BAD_PATH", "Fora da pasta de gravações", null)
    return f
  }

  /**
   * Traz o vídeo da câmera (cache do expo-camera, `file://…`) para `<tomada>_cam.mp4` ao lado da tomada
   * (copia e apaga o original: o cache e a pasta de gravações podem estar em partições diferentes).
   */
  fun adoptCameraFile(src: String, takePath: String): String {
    val d = dir().canonicalFile
    val take = File(takePath).canonicalFile
    if (take.parentFile != d || !take.name.endsWith(".wav")) throw CodedException("BAD_PATH", "Fora da pasta de gravações", null)
    val from = File(android.net.Uri.parse(src).path ?: src)
    if (!from.exists()) throw CodedException("NOT_FOUND", "Vídeo da câmera não existe", null)
    val dst = File(d, take.name.removeSuffix(".wav") + CAM_SUFFIX)
    val tmp = File(d, dst.name + ".tmp")
    from.inputStream().use { i -> tmp.outputStream().use { o -> i.copyTo(o, 1 shl 16) } }
    dst.delete()
    if (!tmp.renameTo(dst)) { tmp.delete(); throw CodedException("IO", "Não consegui salvar ${dst.name}", null) }
    from.delete()
    return dst.absolutePath
  }

  fun writeSidecar(path: String, text: String) {
    val f = sidecar(path)
    val tmp = File(f.parentFile, f.name + ".tmp")
    tmp.writeText(text)
    if (!tmp.renameTo(f)) { tmp.delete(); throw CodedException("IO", "Não consegui salvar ${f.name}", null) }
  }

  fun readSidecar(path: String): String = sidecar(path).readText()

  /** Envoltória (pico por bloco de `hop` quadros) do canal `channel` de um WAV da pasta de gravações. */
  fun envelope(path: String, channel: Int, hop: Int): Map<String, Any?> {
    val d = dir().canonicalFile
    val f = File(path).canonicalFile
    if (f.parentFile != d) throw CodedException("BAD_PATH", "Fora da pasta de gravações", null)
    val w = WavFloat(f)
    if (channel !in 0 until w.channels) throw CodedException("BAD_CHANNEL", "Canal $channel não existe (${w.channels})", null)
    return mapOf("rate" to w.rate, "frames" to w.frames.toDouble(), "hop" to hop, "peak" to w.envelope(channel, hop.coerceIn(1, 48000)).toList())
  }

  private fun resultMap(r: JSONObject): Map<String, Any?> = mapOf(
    "path" to r.optString("path").ifEmpty { null },
    "dryPath" to r.optString("dryPath").ifEmpty { null },
    "channels" to r.optInt("channels"),
    "frames" to r.optDouble("frames", 0.0),
    "seconds" to r.optDouble("seconds", 0.0),
    "reason" to r.optString("reason"),
    "error" to r.optString("error").ifEmpty { null },
    "lostFrames" to r.optInt("lostFrames"),
    "pktErrors" to r.optInt("pktErrors"),
    "startIndex" to r.optDouble("startIndex", 0.0),
    "startNs" to (if (r.isNull("startNs")) null else r.optDouble("startNs")),
    "endNs" to (if (r.isNull("endNs")) null else r.optDouble("endNs")),
  )

  /** Uma gravação terminou (pelo usuário, amp desconectado, erro...)? Avisa o JS uma vez por gravação. */
  private fun seqNow(): Double =
    DoubleArray(KatanaAudio.S_TOTAL).also { KatanaAudio.nativeStatus(it) }[KatanaAudio.S_RESULT_SEQ]

  private fun checkResult(seqKnown: Double? = null) {
    val seq = seqKnown ?: seqNow()
    val r: Map<String, Any?>
    synchronized(resultLock) {
      if (seq == lastSeq) return
      lastSeq = seq
      r = resultMap(JSONObject(KatanaAudio.nativeLastResult()))
    }
    recPaths = emptySet()
    recordingNow = false
    keepScreenOn(false)
    Log.i(TAG, "gravação terminou: $r")
    emit("onAudioStatus", mapOf("type" to "recording", "recording" to false, "result" to r))
  }

  private fun keepScreenOn(on: Boolean) {
    val a = activity() ?: return
    a.runOnUiThread {
      if (on) a.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else a.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  /** Liga/desliga o afinador (vale para a captura atual e as próximas). Leituras chegam em onTuner. */
  fun setTuner(on: Boolean, a4: Double, strings: List<Double>, fmin: Double) {
    KatanaAudio.nativeTunerConfig(on, a4.toFloat(), FloatArray(strings.size) { strings[it].toFloat() }, fmin.toFloat())
    tunerOn = on
  }

  /** Manda a leitura do afinador se houve análise nova desde a última (o motor faz ~31/s; aqui ~20/s). */
  private fun tickTuner() {
    if (!tunerOn) return
    val t = tunerBuf
    KatanaAudio.nativeTunerRead(t)
    val seq = t[KatanaAudio.T_SEQ]
    if (seq < 0 || seq == tunerSeq) return
    tunerSeq = seq
    emit("onTuner", mapOf(
      "active" to (t[KatanaAudio.T_ACTIVE] > 0),
      "hz" to t[KatanaAudio.T_HZ],
      "midi" to t[KatanaAudio.T_MIDI].toInt(),
      "cents" to t[KatanaAudio.T_CENTS],
      "confidence" to t[KatanaAudio.T_CONFIDENCE],
      "level_db" to t[KatanaAudio.T_LEVEL_DB],
      "stringIndex" to t[KatanaAudio.T_STRING_INDEX].toInt(),
      "stringCents" to t[KatanaAudio.T_STRING_CENTS],
    ))
  }

  private fun startPoller() {
    poller = Thread({
      val s = DoubleArray(KatanaAudio.S_TOTAL)
      while (capturing) {
        try {
          Thread.sleep(LEVEL_MS)
        } catch (_: InterruptedException) {
          break
        }
        if (!capturing) break
        try {
          tick(s)
          if (capturing) tickTuner()
        } catch (e: Throwable) {
          Log.w(TAG, "medidor", e)
        }
      }
    }, "KatanaAudioLevel").apply {
      isDaemon = true
      start()
    }
  }

  private fun tick(s: DoubleArray) {
    KatanaAudio.nativeStatus(s)
    if (s[KatanaAudio.S_RESULT_SEQ] != lastSeq) checkResult(s[KatanaAudio.S_RESULT_SEQ])
    if (s[KatanaAudio.S_USB_DEAD] > 0) {
      val err = KatanaAudio.nativeError().ifEmpty { "a captura parou" }
      Log.w(TAG, "captura morreu: $err")
      stop(err)
      return
    }
    updatePerf(s)
    fun four(i: Int) = List(4) { s[i + it] }
    emit("onAudioLevel", mapOf(
      "peak" to four(KatanaAudio.S_PEAK),
      "rms" to four(KatanaAudio.S_RMS),
      "clips" to four(KatanaAudio.S_CLIPS),
      "recording" to (s[KatanaAudio.S_RECORDING] > 0),
      "recSeconds" to s[KatanaAudio.S_REC_FRAMES] / RATE,
      "recFrames" to s[KatanaAudio.S_REC_FRAMES],
      "recLostFrames" to s[KatanaAudio.S_REC_LOST],
      "recPktErrors" to s[KatanaAudio.S_REC_PKT_ERRORS],
      "captureSeconds" to s[KatanaAudio.S_FRAMES_IN] / RATE,
      "framesIn" to s[KatanaAudio.S_FRAMES_IN],
      "packets" to s[KatanaAudio.S_PACKETS],
      "emptyPackets" to s[KatanaAudio.S_EMPTY],
      "pktErrors" to s[KatanaAudio.S_PKT_ERRORS],
      "xferErrors" to s[KatanaAudio.S_XFER_ERRORS],
      "lostFrames" to s[KatanaAudio.S_OVERRUN],
      "misaligned" to s[KatanaAudio.S_MISALIGNED],
      "absurd" to s[KatanaAudio.S_ABSURD],
      "bufferMs" to s[KatanaAudio.S_RING_FRAMES] / RATE * 1000,
    ) + perf)
  }

  /** CPU do processo e das threads de áudio (% de um núcleo), bateria e taxa medida, a cada ~1 s. */
  private fun updatePerf(s: DoubleArray) {
    val t = SystemClock.elapsedRealtime()
    val cpu = Process.getElapsedCpuTime()
    val usb = s[KatanaAudio.S_CPU_USB_MS]
    val wr = s[KatanaAudio.S_CPU_WRITER_MS]
    val frames = s[KatanaAudio.S_FRAMES_IN]
    if (winT == 0L) {
      winT = t; winCpu = cpu; winUsb = usb; winWr = wr; winFrames = frames
      return
    }
    val dt = (t - winT).toDouble()
    if (dt < 1000) return
    val bm = context().getSystemService(Context.BATTERY_SERVICE) as? BatteryManager
    val cur = bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW) ?: Int.MIN_VALUE
    perf = mapOf(
      "cpuProcess" to (cpu - winCpu) / dt * 100,
      "cpuUsb" to (usb - winUsb) / dt * 100,
      "cpuWriter" to (wr - winWr) / dt * 100,
      "rate" to (frames - winFrames) / dt * 1000,
      "battery" to bm?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)?.takeIf { it in 0..100 },
      // o padrão é µA (negativo = descarregando, na maioria dos aparelhos); alguns aparelhos já mandam mA
      "batteryCurrentMa" to cur.takeIf { it != Int.MIN_VALUE && it != 0 }?.let { if (kotlin.math.abs(it) < 20000) it.toDouble() else it / 1000.0 },
    )
    winT = t; winCpu = cpu; winUsb = usb; winWr = wr; winFrames = frames
  }
}
