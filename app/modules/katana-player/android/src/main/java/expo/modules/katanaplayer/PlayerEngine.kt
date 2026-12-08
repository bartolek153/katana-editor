package expo.modules.katanaplayer

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRouting
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.util.Log
import expo.modules.katanaplayer.sonic.Sonic
import java.io.File
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

/**
 * Motor do backing track: uma thread de áudio própria escreve float estéreo 48 kHz num AudioTrack
 * (modo stream, escrita não bloqueante para atender comandos em ≤ 10 ms).
 *
 * Cadeia por bloco de 10 ms: WAV 16 bits mapeado (cache) → loop A–B → [Sonic] (só quando velocidade ≠ 1
 * ou tom ≠ 0; senão passa direto, bit a bit) → volume (rampa) → clique → AudioTrack.
 *
 * **Modo looper** ([loadLooper]): no lugar do WAV, um [LayerMixer] (camadas do mesmo tamanho somadas na
 * hora), sempre em loop [0, tamanho), sem Sonic. O relógio é o mesmo (a posição é a do loop e cada volta é
 * um salto no registro); [looperPass]/[looperWrapNs] contam as voltas ouvidas. O clique pode tocar só nas
 * primeiras voltas depois do seek ([setClickPasses]: contagem antes da 1ª camada).
 *
 * Relógio comum (ver [Clock] e o README do módulo em index.ts): a cada ~33 ms a thread calcula qual
 * quadro da música está saindo no alto-falante/fone agora (`AudioTrack.getTimestamp` + [Timeline]) e
 * guarda uma âncora (System.nanoTime, quadro) em [log].
 */
class PlayerEngine(private val context: Context, private val listener: Listener) {
  interface Listener {
    fun onPosition(p: Map<String, Any?>)
    fun onState(s: Map<String, Any?>)
    fun onRoute(r: Map<String, Any?>)
    fun onError(message: String)
  }

  companion object {
    const val TAG = "KatanaPlayer"
    const val RATE = 48000
    const val BLOCK = 480 // 10 ms
    const val TICK_NS = 33_333_333L // posição ~30 Hz
    const val TS_POLL_NS = 500_000_000L // getTimestamp a cada 0,5 s depois de estável
    const val CLICK_LEN = RATE / 20 // 50 ms
    const val MIN_LOOP = RATE / 10 // loop A–B de pelo menos 100 ms
  }

  /** Âncoras do relógio comum (para alinhar a gravação). */
  val log = AnchorLog()

  /** Looper: voltas completadas (ouvidas) desde o último seek/carga e o instante (ns) da última volta. */
  @Volatile var looperPass = 0
    private set
  @Volatile var looperWrapNs = 0L
    private set

  /** Última posição conhecida (lida pela UI e por getClock). */
  data class Clock(
    val ns: Long, val frame: Double, val speed: Double, val playing: Boolean, val precise: Boolean,
  )
  @Volatile var clock = Clock(System.nanoTime(), 0.0, 0.0, false, false)
    private set

  // ---------------- estado pedido pelo JS (protegido por lock) ----------------
  private val lock = Object()
  private var wav: Wav16? = null
  private var wavFile: String? = null
  private var mixer: LayerMixer? = null // modo looper
  private var clickPasses = -1 // clique só nas primeiras N voltas depois do seek (−1 = sempre)
  private var gen = 0 // muda a cada load/unload
  private var wantPlay = false
  private var seekReq = -1L
  private var speed = 1.0
  private var semis = 0.0
  private var volume = 1.0f
  private var loopOn = false
  private var loopA = 0L
  private var loopB = 0L
  private var clickOn = false
  private var clickBpm = 120.0
  private var clickBeats = 4
  private var clickOffset = 0.0 // quadro da fonte de uma batida 1 (início de compasso)
  private var clickVol = 0.7f
  private var resumeOnFocus = false

  @Volatile private var running = true
  private lateinit var thread: Thread // criada no fim do construtor (init lá embaixo)

  private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val main = Handler(Looper.getMainLooper())
  private val attrs = AudioAttributes.Builder()
    .setUsage(AudioAttributes.USAGE_MEDIA)
    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
    .build()

  // ---------------- comandos (qualquer thread) ----------------

  fun load(file: File) {
    val w = Wav16(file)
    require(w.rate == RATE && w.channels == 2) { "cache fora do formato (${w.rate} Hz, ${w.channels} canais)" }
    synchronized(lock) {
      wav = w
      wavFile = file.name
      mixer = null
      gen++
      wantPlay = false
      seekReq = -1
      loopOn = false
      lock.notifyAll()
    }
  }

  fun unload() {
    synchronized(lock) {
      wav = null
      wavFile = null
      mixer = null
      gen++
      wantPlay = false
      lock.notifyAll()
    }
    abandonFocus()
  }

  /**
   * Modo looper: troca a música por um mixer de camadas de `length` quadros, em loop. Pausado no início.
   * Devolve o mixer (camadas entram/saem por ele enquanto toca).
   */
  fun loadLooper(length: Int): LayerMixer {
    val m = LayerMixer(length)
    synchronized(lock) {
      wav = null
      wavFile = null
      mixer = m
      gen++
      wantPlay = false
      seekReq = -1
      loopOn = true
      loopA = 0
      loopB = length.toLong()
      clickPasses = -1
      lock.notifyAll()
    }
    return m
  }

  val looper: LayerMixer? get() = synchronized(lock) { mixer }

  /** Clique só nas primeiras `n` voltas do loop depois do seek (−1 = sempre). Só no modo looper. */
  fun setClickPasses(n: Int) = synchronized(lock) { clickPasses = n }

  val loaded: Boolean get() = synchronized(lock) { wav != null }
  val durationFrames: Long get() = synchronized(lock) { wav?.frames ?: mixer?.length?.toLong() ?: 0L }

  /** Começa a tocar (pede o foco de áudio). Devolve false se o foco foi negado (ex.: ligação). */
  fun play(): Boolean {
    synchronized(lock) { if (wav == null && mixer == null) return false }
    if (!requestFocus()) return false
    registerNoisy()
    setWant(true)
    return true
  }

  fun pause() {
    setWant(false)
    synchronized(lock) { resumeOnFocus = false }
  }

  private fun setWant(on: Boolean) = synchronized(lock) {
    wantPlay = on
    lock.notifyAll()
  }

  fun seek(frame: Long) = synchronized(lock) {
    seekReq = max(0L, frame)
    lock.notifyAll()
  }

  fun setSpeed(s: Double) = synchronized(lock) { speed = s.coerceIn(0.5, 1.5) }
  fun setPitch(semitones: Double) = synchronized(lock) { semis = semitones.coerceIn(-6.0, 6.0) }
  fun setVolume(v: Double) = synchronized(lock) { volume = v.toFloat().coerceIn(0f, 1f) }

  fun setLoop(enabled: Boolean, a: Long, b: Long) = synchronized(lock) {
    loopA = max(0L, min(a, b))
    loopB = max(a, b)
    loopOn = enabled && loopB - loopA >= MIN_LOOP
    lock.notifyAll()
  }

  fun setClick(enabled: Boolean, bpm: Double, beatsPerBar: Int, offsetFrames: Double, vol: Double) = synchronized(lock) {
    clickOn = enabled
    clickBpm = bpm.coerceIn(20.0, 300.0)
    clickBeats = beatsPerBar.coerceIn(1, 16)
    clickOffset = offsetFrames
    clickVol = vol.toFloat().coerceIn(0f, 1f)
  }

  fun state(): Map<String, Any?> = synchronized(lock) {
    mapOf(
      "loaded" to (wav != null), "file" to wavFile, "playing" to wantPlay,
      "durationFrames" to (wav?.frames ?: mixer?.length?.toLong() ?: 0L).toDouble(), "speed" to speed, "pitch" to semis,
      "looper" to mixer?.let { mapOf("length" to it.length.toDouble(), "layers" to it.ids) },
      "volume" to volume.toDouble(), "loop" to mapOf("enabled" to loopOn, "a" to loopA.toDouble(), "b" to loopB.toDouble()),
      "click" to mapOf("enabled" to clickOn, "bpm" to clickBpm, "beatsPerBar" to clickBeats, "offsetFrames" to clickOffset, "volume" to clickVol.toDouble()),
    )
  }

  fun release() {
    running = false
    synchronized(lock) { lock.notifyAll() }
    runCatching { thread.join(1000) }
    abandonFocus()
    unregisterNoisy()
    unregisterDevices()
  }

  // ---------------- foco de áudio e fone desconectado ----------------

  private var focusReq: AudioFocusRequest? = null
  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    when (change) {
      AudioManager.AUDIOFOCUS_LOSS -> {
        setWant(false); abandonFocus(); emitState("focus")
      }
      AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
        val was = synchronized(lock) { wantPlay }
        setWant(false)
        synchronized(lock) { resumeOnFocus = was }
        emitState("focus")
      }
      AudioManager.AUDIOFOCUS_GAIN -> {
        val resume = synchronized(lock) { resumeOnFocus.also { resumeOnFocus = false } }
        if (resume) { setWant(true); emitState("focus") }
      }
      // LOSS_TRANSIENT_CAN_DUCK: o sistema abaixa o volume sozinho (API 26+, willPauseWhenDucked = false)
    }
  }

  private fun requestFocus(): Boolean {
    val r = if (Build.VERSION.SDK_INT >= 26) {
      val req = focusReq ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attrs)
        .setWillPauseWhenDucked(false)
        .setOnAudioFocusChangeListener(focusListener, main)
        .build().also { focusReq = it }
      audio.requestAudioFocus(req)
    } else {
      @Suppress("DEPRECATION")
      audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
    }
    return r == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
  }

  private fun abandonFocus() {
    if (Build.VERSION.SDK_INT >= 26) focusReq?.let { audio.abandonAudioFocusRequest(it) }
    else @Suppress("DEPRECATION") audio.abandonAudioFocus(focusListener)
  }

  private var noisy: BroadcastReceiver? = null
  private fun registerNoisy() {
    if (noisy != null) return
    val r = object : BroadcastReceiver() {
      override fun onReceive(c: Context, i: Intent) {
        if (i.action != AudioManager.ACTION_AUDIO_BECOMING_NOISY) return
        // fone/Bluetooth desconectou: o som iria para o alto-falante → pausa
        setWant(false)
        emitState("noisy")
      }
    }
    noisy = r
    val f = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
    if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED)
    else @Suppress("UnspecifiedRegisterReceiverFlag") context.registerReceiver(r, f)
  }

  private fun unregisterNoisy() {
    noisy?.let { runCatching { context.unregisterReceiver(it) } }
    noisy = null
  }

  // ---------------- saída: tipo de aparelho e atraso ----------------

  @Volatile private var track: AudioTrack? = null
  @Volatile private var bufferFrames = 0
  /** Atraso depois do buffer do app, medido pelos timestamps: frames lidos pelo mixer − apresentados. */
  @Volatile private var measuredLatencyMs: Double? = null

  private val deviceCallback = object : AudioDeviceCallback() {
    override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = listener.onRoute(outputInfo())
    override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = listener.onRoute(outputInfo())
  }
  private var devicesRegistered = false

  fun registerDevices() {
    if (devicesRegistered) return
    devicesRegistered = true
    audio.registerAudioDeviceCallback(deviceCallback, main)
  }

  private fun unregisterDevices() {
    if (!devicesRegistered) return
    devicesRegistered = false
    audio.unregisterAudioDeviceCallback(deviceCallback)
  }

  private fun kind(type: Int): String = when (type) {
    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_HEARING_AID,
    26 /* BLE_HEADSET */, 27 /* BLE_SPEAKER */, 30 /* BLE_BROADCAST */ -> "bluetooth"
    AudioDeviceInfo.TYPE_BUILTIN_SPEAKER, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "speaker"
    AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_LINE_ANALOG -> "wired"
    AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_ACCESSORY -> "usb"
    else -> "other"
  }

  /** Saída atual: o aparelho em que o AudioTrack está tocando; antes de tocar, um palpite. */
  fun outputInfo(): Map<String, Any?> {
    val t = track
    var dev: AudioDeviceInfo? = if (Build.VERSION.SDK_INT >= 24) t?.routedDevice else null
    var guessed = false
    if (dev == null) {
      guessed = true
      val outs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
      // a mídia vai para o Bluetooth se houver um conectado; senão fone com fio; senão alto-falante
      val order = listOf("bluetooth", "wired", "usb", "speaker")
      dev = order.firstNotNullOfOrNull { k -> outs.firstOrNull { kind(it.type) == k && it.type != AudioDeviceInfo.TYPE_BLUETOOTH_SCO } }
    }
    val reported = reportedLatencyMs(t)
    val bufMs = bufferFrames * 1000.0 / RATE
    return mapOf(
      "type" to (dev?.let { kind(it.type) } ?: "other"),
      "bluetooth" to (dev?.let { kind(it.type) == "bluetooth" } ?: false),
      "deviceType" to (dev?.type ?: 0),
      "name" to dev?.productName?.toString(),
      "guessed" to guessed,
      "bufferMs" to bufMs,
      // AudioTrack.getLatency() (escondido; inclui o buffer do app) − buffer = atraso do mixer/HAL/Bluetooth
      "reportedLatencyMs" to reported?.let { max(0.0, it - bufMs) },
      "measuredLatencyMs" to measuredLatencyMs,
    )
  }

  private val getLatency = runCatching { AudioTrack::class.java.getMethod("getLatency") }.getOrNull()
  private fun reportedLatencyMs(t: AudioTrack?): Double? {
    val m = getLatency
    if (t == null || m == null) return null
    return runCatching { (m.invoke(t) as Int).toDouble() }.getOrNull()
  }

  // ---------------- thread de áudio ----------------

  private fun emitState(reason: String? = null) {
    val s = state().toMutableMap()
    if (reason != null) s["reason"] = reason
    listener.onState(s)
  }

  private fun newTrack(): AudioTrack {
    val min = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_FLOAT)
    val bytes = max(min * 2, RATE / 10 * 8) // ≥ 100 ms
    val t = AudioTrack.Builder()
      .setAudioAttributes(attrs)
      .setAudioFormat(
        AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_FLOAT).setSampleRate(RATE)
          .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build(),
      )
      .setTransferMode(AudioTrack.MODE_STREAM)
      .setBufferSizeInBytes(bytes)
      .build()
    bufferFrames = t.bufferSizeInFrames
    if (Build.VERSION.SDK_INT >= 24) {
      t.addOnRoutingChangedListener(AudioRouting.OnRoutingChangedListener { listener.onRoute(outputInfo()) }, main)
    }
    Log.i(TAG, "AudioTrack: buffer $bufferFrames quadros, latência informada ${reportedLatencyMs(t)} ms")
    return t
  }

  private fun runLoop() {
    Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO)
    val tl = Timeline()
    var myGen = -1
    var w: Wav16? = null
    var mx: LayerMixer? = null
    var prodWraps = 0 // voltas do loop produzidas desde o seek (clique só nas primeiras)
    var srcPos = 0L
    var sonic: Sonic? = null
    var sonicSpeed = 1.0
    var shorts = ShortArray(BLOCK * 2)
    var out = FloatArray(BLOCK * 2 * 4)
    var pendLen = 0 // floats pendentes em out
    var pendOff = 0
    var trackPlaying = false
    var draining = false // fim da música: tudo escrito, esperando tocar
    var ended = false // tocou até o fim (play recomeça do início)
    var drainDoneNs = 0L // quando a cabeça de leitura chegou ao fim (sem timestamp)
    var base = 0L // contador de quadros do AudioTrack no último flush
    var resetNs = 0L // timestamps anteriores a isto não valem
    var tsFrame = -1L // último timestamp válido (relativo a base)
    var tsNs = 0L
    var tsPolled = 0L
    var lastTick = 0L
    var lastIn = 0.0 // posição de entrada na última âncora
    var lastAnchorNs = 0L
    var gain = 1f
    var clickT = -1 // amostra atual do clique (−1 = nenhum)
    var clickAccent = false
    val ts = AudioTimestamp()

    fun head(t: AudioTrack): Long = (t.playbackHeadPosition.toLong() and 0xFFFFFFFFL) - base

    /** Quadro de saída sendo apresentado agora, e se veio do timestamp. */
    fun presented(t: AudioTrack, now: Long): Pair<Double, Boolean> {
      // nos 2 s depois de começar o timestamp ainda está se acertando: consulta a cada chamada
      val warm = now - resetNs < 2_000_000_000L
      if (trackPlaying && (tsFrame < 0 || warm || now - tsPolled >= TS_POLL_NS)) {
        tsPolled = now
        if (t.getTimestamp(ts)) {
          val rel = ts.framePosition - base
          // só vale um timestamp posterior ao play/flush e que já andou
          if (ts.nanoTime >= resetNs && rel > 0 && rel <= tl.outCum) {
            tsFrame = rel; tsNs = ts.nanoTime
            val h = head(t)
            measuredLatencyMs = max(0.0, (h - (rel + (now - tsNs) * RATE / 1e9)) * 1000.0 / RATE)
          }
        }
      }
      if (tsFrame >= 0) {
        val p = if (trackPlaying) tsFrame + (now - tsNs) * RATE / 1e9 else tsFrame.toDouble()
        return min(p, tl.outCum.toDouble()) to true
      }
      // sem timestamp ainda: cabeça de leitura − atraso informado
      val rep = reportedLatencyMs(t)
      val lat = if (rep != null) max(0.0, rep - bufferFrames * 1000.0 / RATE) * RATE / 1000 else 0.0
      return max(0.0, head(t) - lat) to false
    }

    fun resetPipeline(pos: Long) {
      val t = track
      if (t != null) {
        runCatching { t.pause(); t.flush() }
        base = t.playbackHeadPosition.toLong() and 0xFFFFFFFFL
      }
      trackPlaying = false
      srcPos = pos
      tl.reset(pos)
      sonic = null
      pendLen = 0; pendOff = 0
      draining = false
      ended = false
      drainDoneNs = 0L
      tsFrame = -1
      resetNs = System.nanoTime()
      lastIn = 0.0
      clickT = -1
      prodWraps = 0
      looperPass = 0
      looperWrapNs = 0L
      clock = Clock(System.nanoTime(), pos.toDouble(), 0.0, false, false)
    }

    fun publish(now: Long, frame: Double, sp: Double, playing: Boolean, precise: Boolean, dur: Long) {
      clock = Clock(now, frame, sp, playing, precise)
      listener.onPosition(
        mapOf(
          "frame" to frame, "ns" to now.toDouble(), "speed" to sp, "playing" to playing, "precise" to precise,
          "positionMs" to frame * 1000.0 / RATE, "durationMs" to dur * 1000.0 / RATE,
        ),
      )
    }

    while (running) {
      // ---- 1. comandos ----
      var doSeek = -1L
      var want = false
      var sp = 1.0
      var pitch = 0.0
      var vol = 1f
      var lOn = false
      var la = 0L
      var lb = 0L
      var cOn = false
      var cPeriod = 0.0
      var cBeats = 4
      var cOff = 0.0
      var cVol = 0f
      var cPasses = -1
      var newGen = false
      synchronized(lock) {
        if (gen != myGen) {
          myGen = gen
          w = wav
          mx = mixer
          newGen = true
        }
        if (seekReq >= 0) { doSeek = seekReq; seekReq = -1 }
        // tocar de novo depois do fim: volta para o começo (ou para o A do loop)
        if (wantPlay && !trackPlaying && ended && doSeek < 0) doSeek = if (loopOn) loopA else 0L
        want = wantPlay && (w != null || mx != null)
        sp = speed; pitch = semis; vol = volume
        lOn = loopOn; la = loopA; lb = loopB
        cOn = clickOn; cPeriod = RATE * 60.0 / clickBpm; cBeats = clickBeats; cOff = clickOffset; cVol = clickVol
        cPasses = clickPasses
        if (!want && !trackPlaying && doSeek < 0 && !newGen) {
          lock.wait(100)
          return@synchronized
        }
      }
      if (!running) break
      val wv = w
      val mxr = mx
      if (newGen) {
        resetPipeline(0)
        log.markJump()
        publish(System.nanoTime(), 0.0, 0.0, false, false, wv?.frames ?: mxr?.length?.toLong() ?: 0)
        if (wv == null && mxr == null) {
          track?.let { runCatching { it.release() } }
          track = null
        }
        continue
      }
      if (wv == null && mxr == null) continue
      val total = wv?.frames ?: mxr!!.length.toLong()
      if (mxr != null) {
        // looper: sempre em loop no tamanho do mixer, sem Sonic
        lOn = true; la = 0; lb = total; sp = 1.0; pitch = 0.0
      } else cPasses = -1
      if (doSeek >= 0) {
        val now = System.nanoTime()
        log.markJump()
        val pos = min(doSeek, total)
        resetPipeline(pos)
        log.add(now, pos.toDouble(), 0.0, AnchorLog.JUMP)
        publish(now, pos.toDouble(), 0.0, false, false, total)
      }

      // ---- 2. tocar / pausar ----
      if (want && !trackPlaying) {
        val t = track ?: try { newTrack().also { track = it; base = 0 } } catch (e: Exception) {
          Log.e(TAG, "AudioTrack", e)
          listener.onError("Não consegui abrir a saída de áudio: ${e.message}")
          synchronized(lock) { wantPlay = false }
          emitState("error")
          continue
        }
        t.play()
        trackPlaying = true
        tsFrame = -1 // timestamp de antes da pausa não vale (o relógio parou)
        resetNs = System.nanoTime()
        lastTick = 0
        listener.onRoute(outputInfo())
        emitState()
      } else if (!want && trackPlaying) {
        val t = track!!
        val now = System.nanoTime()
        val (p, precise) = presented(t, now)
        val f = tl.srcAtOut(p)
        t.pause()
        trackPlaying = false
        tsFrame = -1
        log.add(now, f, 0.0, if (precise) AnchorLog.PRECISE else 0)
        publish(now, f, 0.0, false, precise, total)
        emitState()
        continue
      }
      if (!trackPlaying) continue
      val t = track!!

      // ---- 3. produzir e escrever ----
      var wrote = false
      if (pendLen == 0 && !draining) {
        val useSonic = sp != 1.0 || pitch != 0.0
        var n = 0 // quadros produzidos neste bloco
        var range: DoubleArray? = null
        val o0 = tl.outCum
        // sai do Sonic: esvazia o que ficou dentro dele (continua de onde parou, sem buraco)
        if (!useSonic && sonic != null) {
          val s = sonic!!
          s.flushStream()
          val m = s.samplesAvailable()
          if (out.size < m * 2) out = FloatArray(m * 2)
          s.readFloatFromStream(out, m)
          range = tl.produced(m, 0.0, sonicSpeed)
          n = m
          sonic = null
        } else {
          // loop A–B: chegou no B (ou passou dele) → volta para o A
          if (lOn && lb <= total && srcPos >= lb) { srcPos = la; prodWraps++ }
          val end = if (lOn && lb <= total && srcPos < lb) lb else total
          val k = min(BLOCK.toLong(), end - srcPos).toInt()
          if (k <= 0) {
            // fim da música
            draining = true
            sonic?.let { s ->
              s.flushStream()
              val m = s.samplesAvailable()
              if (out.size < m * 2) out = FloatArray(m * 2)
              s.readFloatFromStream(out, m)
              range = tl.produced(m, 0.0, sonicSpeed)
              n = m
            }
            sonic = null
          } else if (mxr != null) {
            if (out.size < k * 2) out = FloatArray(k * 2)
            mxr.render(srcPos, k, out)
            tl.fed(srcPos, k)
            srcPos += k
            range = tl.produced(k, 0.0, 1.0)
            n = k
          } else {
            wv!!
            if (shorts.size < k * 2) shorts = ShortArray(k * 2)
            wv.samples.position((srcPos * 2).toInt())
            wv.samples.get(shorts, 0, k * 2)
            tl.fed(srcPos, k)
            srcPos += k
            if (useSonic) {
              val s = sonic ?: Sonic(RATE, 2).also { sonic = it }
              val pr = 2.0.pow(pitch / 12.0)
              if (s.speed.toDouble() != sp) s.speed = sp.toFloat()
              if (s.pitch.toDouble() != pr) s.pitch = pr.toFloat()
              sonicSpeed = sp
              s.writeShortToStream(shorts, k)
              val m = s.samplesAvailable()
              if (out.size < m * 2) out = FloatArray(m * 2)
              s.readFloatFromStream(out, m)
              range = tl.produced(m, s.bufferedInputFrames().toDouble(), sp)
              n = m
            } else {
              if (out.size < k * 2) out = FloatArray(k * 2)
              for (i in 0 until k * 2) out[i] = shorts[i] / 32768f
              range = tl.produced(k, 0.0, 1.0)
              n = k
            }
          }
        }
        if (n > 0) {
          // volume com rampa (sem estalo ao mexer)
          val g1 = vol
          val step = (g1 - gain) / n
          for (i in 0 until n) {
            gain += step
            out[2 * i] *= gain
            out[2 * i + 1] *= gain
          }
          gain = g1
          // clique: batidas na escala da música, sintetizadas na saída (não passam pelo Sonic)
          if (cOn && range != null && (cPasses < 0 || prodWraps < cPasses)) {
            val beats = tl.beatsInBlock(o0, n, range!![0], range!![1], cOff, cPeriod)
            var bi = 0
            for (i in 0 until n) {
              if (bi < beats.size && beats[bi][0] == i.toLong()) {
                clickT = 0
                clickAccent = Math.floorMod(beats[bi][1], cBeats.toLong()) == 0L
                bi++
              }
              if (clickT >= 0) {
                val f = if (clickAccent) 1760.0 else 1175.0
                val env = exp(-clickT / (0.010 * RATE)) * min(1.0, clickT / 24.0)
                val v = (sin(2 * PI * f * clickT / RATE) * env).toFloat() * cVol * (if (clickAccent) 0.9f else 0.6f)
                out[2 * i] += v
                out[2 * i + 1] += v
                clickT++
                if (clickT >= CLICK_LEN) clickT = -1
              }
            }
          } else clickT = -1
          pendOff = 0
          pendLen = n * 2
        }
      }
      if (pendLen > 0) {
        val r = t.write(out, pendOff, pendLen, AudioTrack.WRITE_NON_BLOCKING)
        if (r < 0) {
          // saída morreu (troca de aparelho, servidor de áudio reiniciou): recria e continua daqui
          Log.w(TAG, "AudioTrack.write = $r; recriando")
          val now = System.nanoTime()
          val f = tl.srcAtOut(presented(t, now).first)
          runCatching { t.release() }
          track = null
          resetPipeline(f.toLong())
          log.markJump()
          continue
        }
        pendOff += r
        pendLen -= r
        wrote = r > 0
      }

      // ---- 4. relógio (~30 Hz) ----
      val now = System.nanoTime()
      if (now - lastTick >= TICK_NS) {
        lastTick = now
        val (p, precise) = presented(t, now)
        val inNow = tl.inAtOut(p)
        // saltos do loop desde a última âncora: instante exato pela interpolação
        if (lastAnchorNs > 0 && inNow > lastIn) {
          for (j in tl.jumpsBetween(lastIn, inNow)) {
            val fr = (j[0] - lastIn) / (inNow - lastIn)
            val at = lastAnchorNs + ((now - lastAnchorNs) * fr).toLong()
            log.add(at, j[1], 0.0, AnchorLog.JUMP or (if (precise) AnchorLog.PRECISE else 0))
            log.add(at, j[2], tl.speedAtOut(p), if (precise) AnchorLog.PRECISE else 0)
            if (mxr != null) { looperWrapNs = at; looperPass++ }
          }
        }
        val f = tl.srcAtIn(inNow)
        val s = tl.speedAtOut(p)
        lastIn = inNow
        lastAnchorNs = now
        log.add(now, f, s, if (precise) AnchorLog.PRECISE else 0)
        publish(now, f, s, true, precise, total)
        tl.prune(p - RATE) // guarda 1 s para trás

        // terminou de tocar o que foi escrito (sem timestamp: cabeça no fim + atraso informado, máx. 3 s)
        if (draining && pendLen == 0 && !precise && drainDoneNs == 0L && head(t) >= tl.outCum) drainDoneNs = now
        val lat = max(0.0, (reportedLatencyMs(t) ?: 0.0) - bufferFrames * 1000.0 / RATE)
        val headDone = drainDoneNs > 0 && (now - drainDoneNs > lat * 1e6 || now - drainDoneNs > 3_000_000_000L)
        if (draining && pendLen == 0 && ((precise && p >= tl.outCum - 1) || (!precise && headDone))) {
          t.pause()
          trackPlaying = false
          ended = true
          synchronized(lock) { wantPlay = false }
          log.add(now, total.toDouble(), 0.0, 0)
          publish(now, total.toDouble(), 0.0, false, precise, total)
          val s2 = state().toMutableMap()
          s2["reason"] = "ended"
          listener.onState(s2)
          continue
        }
      }
      if (!wrote && (pendLen > 0 || draining)) {
        // buffer cheio (ou só esperando o fim tocar): dorme um pouco
        Thread.sleep(4)
      }
    }
    track?.let { runCatching { it.pause(); it.flush(); it.release() } }
    track = null
  }

  init {
    // por último: a thread usa propriedades declaradas acima
    thread = Thread({ runLoop() }, "KatanaPlayer").apply { start() }
  }
}
