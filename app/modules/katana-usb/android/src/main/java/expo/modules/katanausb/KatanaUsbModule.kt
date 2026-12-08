package expo.modules.katanausb

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.usb.UsbConstants
import android.hardware.usb.UsbDevice
import android.hardware.usb.UsbDeviceConnection
import android.hardware.usb.UsbEndpoint
import android.hardware.usb.UsbInterface
import android.hardware.usb.UsbManager
import android.os.Build
import android.os.SystemClock
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * USB do BOSS Katana Gen 3 (0582:02F0). O amp é classe FF (não é USB-MIDI class compliant), então o
 * Android não o oferece como MIDI: abrimos a interface 3 direto e trocamos pacotes USB-MIDI de 4 bytes
 * nos endpoints bulk 0x03 (OUT) e 0x84 (IN). Empacotar/desempacotar SysEx é feito no JS (usbMidi.ts).
 *
 * Eventos: onData { bytes: number[] } (cada transferência recebida), onStatus { attached, open }.
 */
class KatanaUsbModule : Module() {
  companion object {
    const val VENDOR_ID = 0x0582
    const val PRODUCT_ID = 0x02F0
    const val MIDI_INTERFACE = 3
    const val AUDIO_OUT_INTERFACE = 1 // iso OUT 0x0D (alt 1)
    const val AUDIO_IN_INTERFACE = 2 // iso IN 0x8E (alt 1)
    const val AUDIO_IN_EP = 0x8E
    const val ACTION_PERMISSION = "expo.modules.katanausb.USB_PERMISSION"
    const val TAG = "KatanaUsb"
  }

  private var connection: UsbDeviceConnection? = null
  private var midiInterface: UsbInterface? = null
  private var epOut: UsbEndpoint? = null
  private var epIn: UsbEndpoint? = null
  private var readThread: Thread? = null
  @Volatile private var reading = false
  private var attachReceiver: BroadcastReceiver? = null
  private val writeLock = Any()
  private val openLock = Any() // open/close nunca ao mesmo tempo
  @Volatile private var lastRx = 0L // quando chegou o último dado do amp (elapsedRealtime)
  private var device: UsbDevice? = null
  private val audio = AudioCapture({ context }, { appContext.currentActivity }, { name, body -> runCatching { sendEvent(name, body) } })

  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "Contexto do Android indisponível", null)

  private val usb: UsbManager
    get() = context.getSystemService(Context.USB_SERVICE) as UsbManager

  private fun findDevice(): UsbDevice? =
    usb.deviceList.values.firstOrNull { it.vendorId == VENDOR_ID && it.productId == PRODUCT_ID }

  private fun register(receiver: BroadcastReceiver, filter: IntentFilter) {
    if (Build.VERSION.SDK_INT >= 33) {
      context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
    } else {
      @Suppress("UnspecifiedRegisterReceiverFlag")
      context.registerReceiver(receiver, filter)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("KatanaUsb")

    Events("onData", "onStatus", "onAudioLevel", "onAudioStatus", "onTuner")

    OnCreate {
      val r = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
          val dev = deviceFrom(intent) ?: return
          if (dev.vendorId != VENDOR_ID || dev.productId != PRODUCT_ID) return
          when (intent.action) {
            UsbManager.ACTION_USB_DEVICE_ATTACHED -> sendEvent("onStatus", mapOf("attached" to true, "open" to (connection != null)))
            UsbManager.ACTION_USB_DEVICE_DETACHED -> {
              closeInternal()
              sendEvent("onStatus", mapOf("attached" to false, "open" to false))
            }
          }
        }
      }
      attachReceiver = r
      register(r, IntentFilter().apply {
        addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED)
        addAction(UsbManager.ACTION_USB_DEVICE_DETACHED)
      })
    }

    OnDestroy {
      closeInternal()
      attachReceiver?.let { runCatching { context.unregisterReceiver(it) } }
      attachReceiver = null
    }

    /** O amp está ligado no celular (não precisa de permissão para saber). */
    Function("isAttached") {
      findDevice() != null
    }

    Function("isOpen") {
      connection != null
    }

    /** Pede permissão (se precisar), abre a interface 3 e começa a ler. */
    AsyncFunction("open") { promise: Promise ->
      if (connection != null) {
        promise.resolve(info())
        return@AsyncFunction
      }
      val dev = findDevice()
      if (dev == null) {
        promise.reject(CodedException("NOT_FOUND", "Katana não encontrado no USB", null))
        return@AsyncFunction
      }
      if (usb.hasPermission(dev)) {
        openDevice(dev, promise)
        return@AsyncFunction
      }
      val r = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
          if (intent.action != ACTION_PERMISSION) return
          runCatching { context.unregisterReceiver(this) }
          if (intent.getBooleanExtra(UsbManager.EXTRA_PERMISSION_GRANTED, false)) {
            openDevice(dev, promise)
          } else {
            promise.reject(CodedException("PERMISSION_DENIED", "Permissão de USB negada", null))
          }
        }
      }
      register(r, IntentFilter(ACTION_PERMISSION))
      val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
      // Android 14+: PendingIntent mutável precisa de intent explícita (pacote definido)
      val intent = Intent(ACTION_PERMISSION).setPackage(context.packageName)
      usb.requestPermission(dev, PendingIntent.getBroadcast(context, 0, intent, flags))
    }

    /** Escreve bytes já empacotados em USB-MIDI (múltiplos de 4) no endpoint bulk OUT. */
    AsyncFunction("write") { bytes: List<Int> ->
      val conn = connection ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
      val out = epOut ?: throw CodedException("NOT_OPEN", "Endpoint OUT indisponível", null)
      val data = ByteArray(bytes.size) { bytes[it].toByte() }
      synchronized(writeLock) {
        val t0 = SystemClock.elapsedRealtime()
        var sent = conn.bulkTransfer(out, data, data.size, 1000)
        if (sent == data.size) return@synchronized
        // diagnóstico: falha imediata = endpoint travado (halt); ~1000 ms = o amp parou de aceitar dados
        val ms = SystemClock.elapsedRealtime() - t0
        val rx = if (lastRx == 0L) "nunca" else "${SystemClock.elapsedRealtime() - lastRx} ms atrás"
        val diag = "falhou em $ms ms; último dado do amp $rx; leitura ${if (readThread?.isAlive == true) "viva" else "parada"}"
        Log.w(TAG, "bulkTransfer OUT: $sent de ${data.size} ($diag)")
        val fix = recover(conn)
        sent = conn.bulkTransfer(out, data, data.size, 1000)
        Log.w(TAG, "depois de destravar ($fix): $sent de ${data.size}")
        if (sent != data.size) {
          throw CodedException("WRITE_FAILED", "bulkTransfer enviou $sent de ${data.size} bytes ($diag; destravar: $fix)", null)
        }
      }
    }

    AsyncFunction("close") {
      closeInternal()
    }

    /** Etapa 1 do plano de gravação: interfaces/endpoints de áudio e se dá para tomá-las. */
    AsyncFunction("audioInfo") {
      val dev = device ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
      val conn = connection ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
      val ifaces = (0 until dev.interfaceCount).map { dev.getInterface(it) }
      val list = ifaces.map { i ->
        mapOf(
          "id" to i.id, "alt" to i.alternateSetting, "cls" to i.interfaceClass, "sub" to i.interfaceSubclass,
          "endpoints" to (0 until i.endpointCount).map { e ->
            val ep = i.getEndpoint(e)
            mapOf("address" to ep.address, "type" to ep.type, "attributes" to ep.attributes,
                  "maxPacket" to ep.maxPacketSize, "interval" to ep.interval)
          },
        )
      }
      // com a captura ligada não testa (soltar a interface 2 derrubaria a captura)
      val claims = if (audio.capturing) emptyMap() else listOf(AUDIO_OUT_INTERFACE, AUDIO_IN_INTERFACE).associate { id ->
        val i = ifaces.firstOrNull { it.id == id && it.alternateSetting == 0 }
        val ok = i != null && conn.claimInterface(i, true)
        if (ok) conn.releaseInterface(i)
        id.toString() to ok
      }
      mapOf("interfaces" to list, "claims" to claims)
    }

    // ---- áudio (captura contínua + gravação em WAV; ver AudioCapture.kt) ----

    /** Liga a captura do áudio USB (precisa do USB aberto). Enquanto ligada, manda onAudioLevel. */
    AsyncFunction("startCapture") {
      val dev = device ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
      val conn = connection ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
      audio.start(dev, conn)
    }

    AsyncFunction("stopCapture") {
      audio.stop()
    }

    /** Começa a gravar (liga a captura se precisar). Opções: layout, fadeMs, name, subdir (pasta loop_… do looper). */
    AsyncFunction("startRecording") { opts: Map<String, Any?>? ->
      if (!audio.capturing) {
        val dev = device ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
        val conn = connection ?: throw CodedException("NOT_OPEN", "USB não está aberto", null)
        audio.start(dev, conn)
      }
      audio.startRecording(opts ?: emptyMap())
    }

    AsyncFunction("stopRecording") {
      audio.stopRecording()
    }

    Function("audioState") {
      audio.state()
    }

    /** Gravação em andamento: { recording, startNs, frames, endNs } (mesmo relógio do katana-player). */
    Function("recordingClock") {
      audio.recordingClock()
    }

    AsyncFunction("listRecordings") {
      audio.list()
    }

    /**
     * Afinador sobre a guitarra seca (canal 3) da captura: precisa da captura ligada para ter leituras
     * (onTuner, ~20/s). strings = notas MIDI das cordas (grave → aguda; vazio = cromático).
     */
    Function("setTuner") { on: Boolean, a4: Double, strings: List<Double>, fmin: Double ->
      audio.setTuner(on, a4, strings, fmin)
    }

    AsyncFunction("deleteRecording") { path: String ->
      audio.delete(path)
    }

    /** Envoltória de um canal de uma gravação: pico absoluto por bloco de `hop` quadros (calibração). */
    /**
     * `<gravação>.sync.json` (alinhamento com a música) e `<gravação>.video.json` (do vídeo): o expo-file-system
     * não pode escrever nesta pasta.
     */
    AsyncFunction("writeSyncFile") { path: String, text: String -> audio.writeSidecar(path, text) }
    AsyncFunction("readSyncFile") { path: String -> audio.readSidecar(path) }
    /** Vídeo da câmera (uri do expo-camera) → `<tomada>_cam.mp4`. Devolve o caminho. */
    AsyncFunction("adoptCameraFile") { src: String, takePath: String -> audio.adoptCameraFile(src, takePath) }

    AsyncFunction("recordingEnvelope") { path: String, channel: Int, hop: Int ->
      audio.envelope(path, channel, hop)
    }
  }

  /** Tenta destravar sem tirar o cabo: limpa o halt dos endpoints e reinicia a interface (alt 1 → alt 0). */
  private fun recover(conn: UsbDeviceConnection): String {
    val parts = ArrayList<String>()
    for (ep in listOfNotNull(epOut, epIn)) {
      // CLEAR_FEATURE(ENDPOINT_HALT): bmRequestType 0x02 (padrão, para endpoint), bRequest 1, wValue 0
      val r = conn.controlTransfer(0x02, 0x01, 0, ep.address, null, 0, 500)
      parts.add("halt %02X=%d".format(ep.address, r))
    }
    val dev = device
    if (dev != null) {
      val alts = (0 until dev.interfaceCount).map { dev.getInterface(it) }.filter { it.id == MIDI_INTERFACE }
      val alt1 = alts.firstOrNull { it.alternateSetting == 1 }
      val alt0 = alts.firstOrNull { it.alternateSetting == 0 }
      if (alt1 != null) parts.add("alt1=${conn.setInterface(alt1)}")
      if (alt0 != null) parts.add("alt0=${conn.setInterface(alt0)}")
    }
    return parts.joinToString(", ")
  }

  private fun deviceFrom(intent: Intent): UsbDevice? =
    if (Build.VERSION.SDK_INT >= 33) {
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE, UsbDevice::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(UsbManager.EXTRA_DEVICE)
    }

  private fun info(): Map<String, Any?> = mapOf(
    "productName" to findDevice()?.productName,
    "out" to epOut?.address,
    "in" to epIn?.address,
    "maxPacket" to epIn?.maxPacketSize,
  )

  private fun openDevice(dev: UsbDevice, promise: Promise) = synchronized(openLock) {
    if (connection != null) {
      promise.resolve(info())
      return@synchronized
    }
    try {
      // interface 3, alternate setting 0 = endpoints bulk (o alt 1 usa interrupt)
      var iface: UsbInterface? = null
      for (i in 0 until dev.interfaceCount) {
        val candidate = dev.getInterface(i)
        if (candidate.id == MIDI_INTERFACE && candidate.alternateSetting == 0) {
          iface = candidate
          break
        }
      }
      if (iface == null) throw CodedException("NO_INTERFACE", "Interface MIDI (3) não encontrada", null)
      var out: UsbEndpoint? = null
      var inp: UsbEndpoint? = null
      for (i in 0 until iface.endpointCount) {
        val ep = iface.getEndpoint(i)
        if (ep.type != UsbConstants.USB_ENDPOINT_XFER_BULK) continue
        if (ep.direction == UsbConstants.USB_DIR_OUT) out = ep else inp = ep
      }
      if (out == null || inp == null) throw CodedException("NO_ENDPOINTS", "Endpoints bulk não encontrados", null)
      val conn = usb.openDevice(dev) ?: throw CodedException("OPEN_FAILED", "Não foi possível abrir o Katana", null)
      if (!conn.claimInterface(iface, true)) {
        conn.close()
        throw CodedException("CLAIM_FAILED", "Não foi possível tomar a interface MIDI", null)
      }
      conn.setInterface(iface)
      // começa com os endpoints destravados (se uma sessão anterior deixou algum em halt)
      for (ep in listOf(out, inp)) conn.controlTransfer(0x02, 0x01, 0, ep.address, null, 0, 500)
      device = dev
      connection = conn
      midiInterface = iface
      epOut = out
      epIn = inp
      startReading(conn, inp)
      sendEvent("onStatus", mapOf("attached" to true, "open" to true))
      promise.resolve(info())
    } catch (e: CodedException) {
      promise.reject(e)
    } catch (e: Exception) {
      promise.reject(CodedException("OPEN_FAILED", e.message ?: e.toString(), e))
    }
  }

  private fun startReading(conn: UsbDeviceConnection, ep: UsbEndpoint) {
    reading = true
    readThread = Thread({
      val buf = ByteArray(maxOf(ep.maxPacketSize, 64) * 8)
      try {
        while (reading) {
          val n = conn.bulkTransfer(ep, buf, buf.size, 200) // -1 = nada chegou no prazo (ou erro)
          if (n > 0) {
            lastRx = SystemClock.elapsedRealtime()
            val bytes = ArrayList<Int>(n)
            for (i in 0 until n) bytes.add(buf[i].toInt() and 0xFF)
            sendEvent("onData", mapOf("bytes" to bytes))
          }
        }
      } catch (e: Throwable) {
        // a leitura morreu sozinha: avisa o JS (attached && !open → ele reconecta)
        Log.w(TAG, "leitura USB parou", e)
        if (reading) {
          reading = false
          runCatching { sendEvent("onStatus", mapOf("attached" to (findDevice() != null), "open" to false)) }
        }
      }
    }, "KatanaUsbRead").apply {
      isDaemon = true
      start()
    }
  }

  private fun closeInternal() = synchronized(openLock) {
    audio.stop("conexão USB fechada") // antes de fechar o fd que a libusb usa
    reading = false
    readThread?.let { runCatching { it.join(500) } }
    readThread = null
    val conn = connection
    connection = null
    midiInterface?.let { iface -> conn?.let { runCatching { it.releaseInterface(iface) } } }
    runCatching { conn?.close() }
    midiInterface = null
    device = null
    epOut = null
    epIn = null
  }
}
