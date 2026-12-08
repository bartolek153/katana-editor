package expo.modules.katanaplayer

import android.content.Context
import android.content.Intent
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.MimeTypeMap
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Backing track (só Android). Ver a documentação da API em `modules/katana-player/index.ts`.
 *
 * Arquivos: originais importados em `files/music/<id>.<ext>` (ficam até apagar a música); cache
 * decodificado em `cache/music/<id>.wav` (48 kHz estéreo 16 bits; o Android pode apagar o cache, e aí
 * ele é refeito na próxima vez que a música for carregada).
 */
class KatanaPlayerModule : Module() {
  companion object {
    const val TAG = "KatanaPlayer"
    const val CONSUMED = "expo.modules.katanaplayer.CONSUMED"
    private val EXTS = setOf("mp3", "m4a", "aac", "mp4", "ogg", "oga", "opus", "flac", "wav", "webm", "mka", "3gp", "amr")
  }

  private val context: Context
    get() = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "Contexto do Android indisponível", null)

  private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "KatanaPlayerIO") }
  private val decoderExec = Executors.newSingleThreadExecutor { r -> Thread(r, "KatanaPlayerDecode") }
  private val mixExec = Executors.newSingleThreadExecutor { r -> Thread(r, "KatanaPlayerMix") }
  private val loopExec = Executors.newSingleThreadExecutor { r -> Thread(r, "KatanaPlayerLoop") }
  @Volatile private var cancelFlag = AtomicBoolean(false)
  private var engine: PlayerEngine? = null
  private val pendingShares = ArrayList<Map<String, Any?>>()

  private fun musicDir() = File(context.filesDir, "music").apply { mkdirs() }
  private fun cacheDir() = File(context.cacheDir, "music").apply { mkdirs() }
  private fun original(file: String): File {
    require(!file.contains('/') && !file.startsWith(".")) { "nome de arquivo inválido" }
    return File(musicDir(), file)
  }
  private fun cacheFor(file: String) = File(cacheDir(), file.substringBeforeLast('.') + ".wav")

  private fun eng(): PlayerEngine = engine ?: throw CodedException("NO_ENGINE", "Player indisponível", null)

  override fun definition() = ModuleDefinition {
    Name("KatanaPlayer")

    Events("onDecodeProgress", "onPosition", "onState", "onRoute", "onShare", "onError")

    OnCreate {
      engine = PlayerEngine(context, object : PlayerEngine.Listener {
        override fun onPosition(p: Map<String, Any?>) = sendEvent("onPosition", p)
        override fun onState(s: Map<String, Any?>) = sendEvent("onState", s)
        override fun onRoute(r: Map<String, Any?>) = sendEvent("onRoute", r)
        override fun onError(message: String) = sendEvent("onError", mapOf("message" to message))
      }).also { it.registerDevices() }
    }

    OnDestroy {
      engine?.release()
      engine = null
      cancelFlag.set(true)
      io.shutdown()
      decoderExec.shutdown()
      mixExec.shutdown()
      loopExec.shutdown()
    }

    // ---------------- receber de outro app ("Compartilhar" / "Abrir com") ----------------

    OnNewIntent { intent ->
      val items = sharesFrom(intent)
      if (items.isNotEmpty()) {
        synchronized(pendingShares) { pendingShares.addAll(items) }
        sendEvent("onShare", mapOf("count" to items.size))
      }
    }

    /**
     * Arquivos recebidos e ainda não importados (inclusive o que abriu o app). Cada um sai da lista ao
     * ser devolvido: chamar ao abrir a tela e a cada evento onShare.
     */
    Function("getPendingShares") {
      appContext.currentActivity?.intent?.let { i ->
        val items = sharesFrom(i)
        synchronized(pendingShares) { pendingShares.addAll(items) }
      }
      synchronized(pendingShares) { ArrayList(pendingShares).also { pendingShares.clear() } }
    }

    // ---------------- biblioteca ----------------

    /**
     * Copia `uri` (content:// do seletor ou do Compartilhar, ou file://) para files/music/<id>.<ext>,
     * confere que tem áudio e lê os metadados.
     */
    AsyncFunction("importAudio") { uri: String, nameHint: String?, promise: Promise ->
      io.execute {
        try {
          promise.resolve(importAudio(Uri.parse(uri), nameHint))
        } catch (e: CodedException) {
          promise.reject(e)
        } catch (e: Throwable) {
          Log.e(TAG, "importAudio", e)
          promise.reject(CodedException("IMPORT_FAILED", "Não consegui importar: ${e.message}", e))
        }
      }
    }

    /** Apaga o original e o cache de uma música. */
    /**
     * Corta a música decodificada no trecho [a, b) (quadros a 48 kHz) e guarda como uma música nova (WAV 16 bits
     * em files/music, já com o cache pronto). Rampa de 10 ms nas pontas cortadas. A original fica intacta.
     */
    AsyncFunction("trimSong") { file: String, a: Double, b: Double, promise: Promise ->
      io.execute {
        var wr: Wav16Writer? = null
        try {
          val src = cacheFor(file)
          if (!src.exists()) throw CodedException("NOT_DECODED", "Carregue a música antes de cortar", null)
          val w = Wav16(src)
          val from = a.toLong().coerceIn(0L, w.frames)
          val to = b.toLong().coerceIn(from, w.frames)
          if (to - from < PlayerEngine.RATE) throw CodedException("TOO_SHORT", "Trecho curto demais (mínimo 1 s)", null)
          var name = "corte_${System.currentTimeMillis()}.wav"
          while (original(name).exists()) name = "corte_${System.currentTimeMillis() + 1}.wav"
          val dst = original(name)
          val tmp = File(dst.parentFile, "$name.part")
          val writer = Wav16Writer(tmp, PlayerEngine.RATE, 2)
          wr = writer
          val ch = w.channels
          val ramp = PlayerEngine.RATE / 100
          val total = to - from
          val block = 8192
          val buf = FloatArray(block * 2)
          var done = 0L
          while (done < total) {
            val n = minOf(block.toLong(), total - done).toInt()
            for (i in 0 until n) {
              val f = from + done + i
              val base = (f * ch).toInt()
              val l = w.samples.get(base) / 32768f
              val r = if (ch > 1) w.samples.get(base + 1) / 32768f else l
              val pos = done + i
              var g = 1f
              if (from > 0 && pos < ramp) g = pos.toFloat() / ramp
              if (to < w.frames && total - pos <= ramp) g = minOf(g, (total - pos - 1).toFloat() / ramp)
              buf[2 * i] = l * g
              buf[2 * i + 1] = r * g
            }
            writer.write(buf, n)
            done += n
          }
          writer.close()
          wr = null
          if (!tmp.renameTo(dst)) throw CodedException("IO", "Não consegui salvar o corte", null)
          dst.copyTo(cacheFor(name), overwrite = true)
          promise.resolve(mapOf("file" to name, "bytes" to dst.length().toDouble(), "durationMs" to total * 1000.0 / PlayerEngine.RATE))
        } catch (e: Throwable) {
          wr?.abort()
          Log.e(TAG, "trimSong", e)
          promise.reject(e as? CodedException ?: CodedException("TRIM_FAILED", "Não consegui cortar: ${e.message}", e))
        }
      }
    }

    AsyncFunction("deleteSong") { file: String ->
      original(file).delete()
      cacheFor(file).delete()
      true
    }

    /** O cache decodificado existe? */
    Function("isDecoded") { file: String -> cacheFor(file).exists() }

    /** Tamanho do cache decodificado (bytes) e espaço do aparelho. */
    Function("cacheInfo") {
      val files = cacheDir().listFiles() ?: emptyArray()
      mapOf("bytes" to files.sumOf { it.length() }.toDouble(), "count" to files.size, "freeBytes" to context.cacheDir.usableSpace.toDouble())
    }

    /** Decodifica para o cache (se ainda não estiver). Progresso em onDecodeProgress. */
    AsyncFunction("decode") { file: String, promise: Promise ->
      decodeAsync(file, promise) { it }
    }

    /** Cancela a decodificação em andamento (a promessa falha com CANCELLED). */
    Function("cancelDecode") { cancelFlag.set(true) }

    // ---------------- player ----------------

    /** Carrega uma música no player (decodifica antes, se o cache não existir). Fica pausada no início. */
    AsyncFunction("load") { file: String, promise: Promise ->
      decodeAsync(file, promise) { info ->
        eng().load(cacheFor(file))
        info + mapOf("loaded" to true)
      }
    }

    Function("unload") { eng().unload() }

    /**
     * Carrega um WAV 16 bits 48 kHz estéreo qualquer (ex.: `<tomada>_mix.wav` do mixTake) no lugar da música,
     * para ouvir. Fica pausado no início; para voltar à música, `load` de novo.
     */
    AsyncFunction("loadFile") { path: String ->
      val f = File(path)
      if (!f.exists()) throw CodedException("NOT_FOUND", "Arquivo não existe", null)
      try {
        eng().load(f)
      } catch (e: Exception) {
        throw CodedException("BAD_WAV", "Não dá para tocar ${f.name}: ${e.message}", e)
      }
      val frames = eng().durationFrames
      mapOf("file" to f.name, "frames" to frames.toDouble(), "durationMs" to frames * 1000.0 / PlayerEngine.RATE, "decoded" to false, "loaded" to true)
    }
    /** false = o foco de áudio foi negado (ex.: ligação em andamento) ou não há música carregada. */
    Function("play") { eng().play() }
    Function("pause") { eng().pause() }
    Function("seek") { frame: Double -> eng().seek(frame.toLong()) }
    Function("setSpeed") { speed: Double -> eng().setSpeed(speed) }
    Function("setPitch") { semitones: Double -> eng().setPitch(semitones) }
    Function("setVolume") { volume: Double -> eng().setVolume(volume) }
    Function("setLoop") { enabled: Boolean, a: Double, b: Double -> eng().setLoop(enabled, a.toLong(), b.toLong()) }
    Function("setClick") { enabled: Boolean, bpm: Double, beatsPerBar: Int, offsetFrames: Double, volume: Double ->
      eng().setClick(enabled, bpm, beatsPerBar, offsetFrames, volume)
    }
    Function("getState") { eng().state() }

    // ---------------- relógio comum e saída ----------------

    /** System.nanoTime() agora (mesmo relógio que CLOCK_MONOTONIC no C). */
    Function("nowNs") { System.nanoTime().toDouble() }

    /** Última âncora: qual quadro da música estava saindo no fone/alto-falante no instante `ns`. */
    Function("getClock") {
      val c = eng().clock
      mapOf("ns" to c.ns.toDouble(), "frame" to c.frame, "speed" to c.speed, "playing" to c.playing, "precise" to c.precise)
    }

    /** Âncoras desde `sinceNs`: { ns[], frame[], speed[], flags[] } (flags: 1 = timestamp, 2 = salto depois). */
    Function("getClockLog") { sinceNs: Double ->
      val a = eng().log.since(sinceNs.toLong())
      mapOf(
        "ns" to (a[0] as DoubleArray).toList(), "frame" to (a[1] as DoubleArray).toList(),
        "speed" to (a[2] as DoubleArray).toList(), "flags" to (a[3] as IntArray).toList(),
      )
    }

    Function("getOutputInfo") { eng().outputInfo() }

    // ---------------- andamento ----------------

    /** BPM e batida da música decodificada (null se não decodificada ou sem pulso claro). Ver Tempo.kt. */
    AsyncFunction("analyzeTempo") { file: String, promise: Promise ->
      mixExec.execute {
        try {
          val f = cacheFor(file)
          if (!f.exists()) { promise.resolve(null); return@execute }
          val t0 = System.nanoTime()
          val r = Tempo.analyze(Wav16(f))
          Log.i(TAG, "andamento $file: ${r?.bpm} BPM (${r?.minBpm}–${r?.maxBpm}), batida ${r?.beatFrame}, conf ${r?.confidence}, ${(System.nanoTime() - t0) / 1_000_000} ms")
          promise.resolve(r?.let { mapOf("bpm" to it.bpm, "beatFrame" to it.beatFrame.toDouble(), "confidence" to it.confidence, "minBpm" to it.minBpm, "maxBpm" to it.maxBpm) })
        } catch (e: Throwable) {
          Log.e(TAG, "analyzeTempo", e)
          promise.reject(CodedException("TEMPO_FAILED", "Não consegui analisar o andamento: ${e.message}", e))
        }
      }
    }

    // ---------------- exportar ----------------

    /** Pasta dos arquivos exportados (cache; o que está lá some ao limpar o cache). */
    Function("exportDir") { Export.dir(context).path }

    /** Apaga os exportados antigos (mais de `maxAgeMs`). */
    Function("cleanExports") { maxAgeMs: Double ->
      val now = System.currentTimeMillis()
      Export.dir(context).listFiles()?.forEach { if (now - it.lastModified() > maxAgeMs) it.delete() }
    }

    /** WAV 16 bits → M4A (AAC-LC, `kbps`). Devolve o tamanho em bytes. */
    AsyncFunction("encodeM4a") { wavPath: String, outPath: String, kbps: Int, promise: Promise ->
      mixExec.execute {
        try {
          val t0 = System.nanoTime()
          val bytes = Export.encodeM4a(File(wavPath), File(outPath), kbps)
          Log.i(TAG, "m4a ${File(outPath).name}: $bytes bytes, ${(System.nanoTime() - t0) / 1_000_000} ms")
          promise.resolve(bytes.toDouble())
        } catch (e: Throwable) {
          Log.e(TAG, "encodeM4a", e)
          promise.reject(CodedException("ENCODE_FAILED", "Não consegui codificar: ${e.message}", e))
        }
      }
    }

    /** Abre o Compartilhar do Android com um arquivo da pasta de exportação. */
    Function("shareFile") { path: String, mime: String, title: String ->
      val ctx = context
      val f = File(path)
      if (!f.exists()) throw CodedException("NOT_FOUND", "Arquivo não existe", null)
      val uri = Export.uriFor(ctx, f)
      val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
        type = mime
        putExtra(android.content.Intent.EXTRA_STREAM, uri)
        putExtra(android.content.Intent.EXTRA_TITLE, title)
        clipData = android.content.ClipData.newRawUri(title, uri)
        addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val chooser = android.content.Intent.createChooser(send, title)
      val act = appContext.currentActivity
      if (act != null) act.startActivity(chooser)
      else ctx.startActivity(chooser.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }

    /** Copia para a pasta Música/Katana Editor (aparece nos apps de música/arquivos). */
    AsyncFunction("saveToMusic") { path: String, displayName: String, mime: String, promise: Promise ->
      mixExec.execute {
        try {
          promise.resolve(Export.saveToMusic(context, File(path), displayName, mime).toString())
        } catch (e: Throwable) {
          Log.e(TAG, "saveToMusic", e)
          promise.reject(CodedException("SAVE_FAILED", "Não consegui salvar em Música: ${e.message}", e))
        }
      }
    }

    // ---------------- tomada + música ----------------

    /** Forma de onda da música decodificada: `n` picos (0–1, maior dos dois canais), ou vazio se não decodificada. */
    AsyncFunction("songPeaks") { file: String, n: Int ->
      val f = cacheFor(file)
      if (!f.exists()) return@AsyncFunction emptyList<Double>()
      val w = Wav16(f)
      val count = n.coerceIn(1, 4000)
      val per = maxOf(1L, w.frames / count)
      val out = DoubleArray(count)
      // amostra 1 de cada 8 quadros: bom o bastante para desenhar e ~10× mais rápido
      for (k in 0 until count) {
        var mx = 0
        var i = k * per
        val end = minOf(w.frames, i + per)
        while (i < end) {
          val b = (i * w.channels).toInt()
          val a = Math.abs(w.samples.get(b).toInt())
          if (a > mx) mx = a
          if (w.channels > 1) { val c = Math.abs(w.samples.get(b + 1).toInt()); if (c > mx) mx = c }
          i += 8
        }
        out[k] = mx / 32768.0
      }
      out.toList()
    }

    /**
     * Mistura uma tomada (WAV float 32, 48 kHz) com a música `songFile` (precisa estar decodificada) em
     * `outPath` (WAV 16 bits estéreo), seguindo `map` (ver Mix.kt / src/player/takeSync.ts). `music` (opcional):
     * `speeds` = velocidade em cada ponto do mapa (vazio = 1), `semis` = tom: a música passa pelo Sonic como tocou.
     */
    AsyncFunction("mixTake") { takePath: String, songFile: String, map: List<Double>, outPath: String, takeGain: Double, musicGain: Double, music: MixMusic?, promise: Promise ->
      mixExec.execute {
        try {
          val song = if (songFile.isEmpty()) null else cacheFor(songFile)
          if (song != null && !song.exists()) throw CodedException("NOT_DECODED", "A música não está decodificada (toque-a uma vez)", null)
          val take = File(takePath)
          if (!take.exists()) throw CodedException("NOT_FOUND", "Tomada não existe", null)
          val t0 = System.nanoTime()
          val r = Mix.run(take, song, map.toDoubleArray(), File(outPath), takeGain.toFloat(), musicGain.toFloat(), { false }, music?.speeds?.toDoubleArray() ?: DoubleArray(0), music?.semis ?: 0.0)
          val ms = (System.nanoTime() - t0) / 1e6
          Log.i(TAG, "mix ${take.name}: ${r.frames} quadros (${r.musicFrames} com música), ${r.clipped} cortadas, tom ${music?.semis ?: 0.0}, vel ${music?.speeds?.distinct()}, ${ms.toInt()} ms")
          promise.resolve(mapOf("path" to outPath, "frames" to r.frames.toDouble(), "musicFrames" to r.musicFrames.toDouble(), "clipped" to r.clipped.toDouble(), "ms" to ms))
        } catch (e: CodedException) {
          promise.reject(e)
        } catch (e: Throwable) {
          Log.e(TAG, "mixTake", e)
          promise.reject(CodedException("MIX_FAILED", "Não consegui misturar: ${e.message}", e))
        }
      }
    }

    // ---------------- looper (LayerMixer.kt, LoopFiles.kt; JS em src/looper/) ----------------

    /** Modo looper: o player passa a tocar um mixer de camadas de `length` quadros, em loop. Pausado. */
    Function("looperLoad") { length: Int -> eng().loadLooper(length); null }

    /** Põe a camada `path` (WAV float 32 estéreo de `length` quadros) no mixer: entra em rampa de onde o cursor estiver. */
    AsyncFunction("looperAddLayer") { id: String, path: String, gain: Double, promise: Promise ->
      loopExec.execute {
        try {
          val m = eng().looper ?: throw CodedException("NO_LOOPER", "O player não está no modo looper", null)
          val w = Mix.TakeWav(loopFile(path))
          if (w.channels != 2 || w.frames < m.length) throw CodedException("BAD_LAYER", "Camada com ${w.frames} quadros/${w.channels} canais (loop de ${m.length})", null)
          m.add(id, w.samples, gain.toFloat())
          promise.resolve(null)
        } catch (e: CodedException) {
          promise.reject(e)
        } catch (e: Throwable) {
          Log.e(TAG, "looperAddLayer", e)
          promise.reject(CodedException("LAYER_FAILED", "Não consegui pôr a camada: ${e.message}", e))
        }
      }
    }
    Function("looperSetGain") { id: String, gain: Double -> eng().looper?.setGain(id, gain.toFloat()); null }
    Function("looperRemoveLayer") { id: String -> eng().looper?.remove(id); null }
    Function("looperClearLayers") { eng().looper?.clear(); null }
    /** Clique só nas primeiras `n` voltas depois do seek (−1 = sempre): contagem antes da 1ª camada. */
    Function("setClickPasses") { n: Int -> eng().setClickPasses(n); null }

    /** Voltas ouvidas desde o seek, instante (ns) da última, e a posição atual. */
    Function("looperInfo") {
      val e = eng()
      val c = e.clock
      val m = e.looper
      mapOf(
        "active" to (m != null), "length" to (m?.length ?: 0).toDouble(), "layers" to (m?.ids ?: emptyList()),
        "pass" to e.looperPass, "wrapNs" to e.looperWrapNs.toDouble(),
        "frame" to c.frame, "ns" to c.ns.toDouble(), "playing" to c.playing, "precise" to c.precise,
      )
    }

    /**
     * Recorta uma volta da tomada numa camada (WAV float 32 estéreo de `length` quadros). `map` = [posição do
     * loop, quadro da tomada, …] (src/looper/align.ts). `growing` = a tomada ainda está sendo gravada (vale o
     * tamanho do arquivo, até `takeFrames`). Quadros da tomada além de `maxTakeFrame` ficam de fora (Parar).
     */
    AsyncFunction("looperCut") { takePath: String, map: List<Double>, outPath: String, o: LoopCutOptions, promise: Promise ->
      loopExec.execute {
        try {
          val t0 = System.nanoTime()
          val take = Mix.TakeWav(loopFile(takePath), o.growing, if (o.takeFrames >= 0) o.takeFrames.toLong() else -1)
          val r = LoopFiles.cut(take, map.toDoubleArray(), o.length, o.maxTakeFrame, o.fadeFrames, loopFile(outPath))
          val ms = (System.nanoTime() - t0) / 1e6
          Log.i(TAG, "camada ${File(outPath).name}: ${r.validFrames}/${r.frames} quadros com som, emenda ${r.seam}, pico ${r.peak}, ${ms.toInt()} ms")
          promise.resolve(mapOf("path" to outPath, "frames" to r.frames, "validFrames" to r.validFrames, "peak" to r.peak.toDouble(), "seam" to r.seam, "ms" to ms))
        } catch (e: CodedException) {
          promise.reject(e)
        } catch (e: Throwable) {
          Log.e(TAG, "looperCut", e)
          promise.reject(CodedException("CUT_FAILED", "Não consegui recortar a camada: ${e.message}", e))
        }
      }
    }

    /** `n` picos (0–1) de uma camada. */
    AsyncFunction("looperPeaks") { path: String, n: Int, promise: Promise ->
      loopExec.execute {
        try {
          promise.resolve(LoopFiles.peaks(loopFile(path), n).toList())
        } catch (e: Throwable) {
          promise.reject(CodedException("PEAKS_FAILED", "Forma de onda: ${e.message}", e))
        }
      }
    }

    /** Mix das camadas × ganhos, repetido `repeats` vezes, em WAV 16 bits (pasta de exportação). */
    AsyncFunction("looperExport") { paths: List<String>, gains: List<Double>, length: Int, repeats: Int, outPath: String, fadeOutMs: Double, promise: Promise ->
      mixExec.execute {
        try {
          val t0 = System.nanoTime()
          val r = LoopFiles.export(paths.map { loopFile(it) }, gains.map { it.toFloat() }.toFloatArray(), length, repeats, File(outPath), fadeOutMs)
          promise.resolve(mapOf("path" to outPath, "frames" to r.frames.toDouble(), "peak" to r.peak.toDouble(), "gain" to r.gain.toDouble(), "clipped" to r.clipped.toDouble(), "ms" to (System.nanoTime() - t0) / 1e6))
        } catch (e: Throwable) {
          Log.e(TAG, "looperExport", e)
          promise.reject(CodedException("EXPORT_FAILED", "Não consegui exportar o loop: ${e.message}", e))
        }
      }
    }

    /** Pasta das gravações (a mesma do katana-usb); as sessões do looper ficam em pastas loop_... dentro dela. */
    Function("looperRoot") { loopRoot().path }

    /** Cria `loop_AAAAMMDD_HHMMSS` (sessão nova) e devolve o caminho. */
    AsyncFunction("looperNewSession") {
      val stamp = java.text.SimpleDateFormat("yyyyMMdd_HHmmss", java.util.Locale.US).format(java.util.Date())
      var d = File(loopRoot(), "loop_$stamp")
      var n = 2
      while (d.exists()) d = File(loopRoot(), "loop_${stamp}_${n++}")
      if (!d.mkdirs()) throw CodedException("IO", "Não consegui criar ${d.name}", null)
      d.path
    }

    /** Sessões (pastas loop_* com session.json), a mais recente primeiro. */
    AsyncFunction("looperSessions") {
      (loopRoot().listFiles { f -> f.isDirectory && f.name.startsWith("loop_") } ?: emptyArray())
        .mapNotNull { d ->
          val j = File(d, "session.json")
          if (!j.exists()) return@mapNotNull null
          val bytes = d.listFiles()?.sumOf { it.length() } ?: 0L
          mapOf("dir" to d.path, "name" to d.name, "modified" to j.lastModified().toDouble(), "bytes" to bytes.toDouble())
        }
        .sortedByDescending { it["modified"] as Double }
    }

    /** Texto (.json) dentro de uma sessão (troca atômica). */
    AsyncFunction("looperWriteText") { path: String, text: String ->
      val f = loopFile(path)
      if (!f.name.endsWith(".json")) throw CodedException("BAD_PATH", "Só .json", null)
      val tmp = File(f.parentFile, f.name + ".tmp")
      tmp.writeText(text)
      if (!tmp.renameTo(f)) { tmp.delete(); throw CodedException("IO", "Não consegui salvar ${f.name}", null) }
      null
    }
    AsyncFunction("looperReadText") { path: String -> loopFile(path).readText() }

    /** Apaga um arquivo de uma sessão, ou a sessão inteira (caminho da pasta). */
    AsyncFunction("looperDelete") { path: String ->
      val f = File(path).canonicalFile
      if (f.parentFile == loopRoot().canonicalFile && f.isDirectory && f.name.startsWith("loop_")) f.deleteRecursively()
      else loopFile(path).delete()
      null
    }

    // ---------------- vídeo da câmera + tomada (TakeVideo.kt) ----------------

    /** Relógio comum (System.nanoTime = CLOCK_MONOTONIC, ns), o mesmo da captura USB e do player. */
    Function("nowNs") { System.nanoTime().toDouble() }

    /**
     * Acha D (ms: tempo do vídeo em que a tomada começa) pelo som do microfone do vídeo × `refs` (WAVs da
     * tomada), procurando em [minMs, maxMs]. `{ offsetMs | null, confidence 0–1, ref, … }`.
     */
    AsyncFunction("alignVideo") { camPath: String, refs: List<String>, minMs: Double, maxMs: Double, promise: Promise ->
      mixExec.execute {
        try {
          val cam = File(camPath)
          if (!cam.exists()) throw CodedException("NOT_FOUND", "Vídeo não existe", null)
          val t0 = System.nanoTime()
          val r = TakeVideo.align(cam, refs.filter { it.isNotEmpty() }.map { File(it) }, minMs, maxMs, context.cacheDir).toMutableMap()
          r["ms"] = (System.nanoTime() - t0) / 1e6
          promise.resolve(r)
        } catch (e: CodedException) {
          promise.reject(e)
        } catch (e: Throwable) {
          Log.e(TAG, "alignVideo", e)
          promise.reject(CodedException("ALIGN_FAILED", "Não consegui alinhar o vídeo: ${e.message}", e))
        }
      }
    }

    /** MP4 = vídeo de `camPath` (copiado) + `audioPath` (WAV 16 bits 48 kHz) em AAC, começando em D = `offsetMs`. */
    AsyncFunction("muxVideo") { camPath: String, audioPath: String, outPath: String, offsetMs: Double, promise: Promise ->
      mixExec.execute {
        try {
          val t0 = System.nanoTime()
          val r = TakeVideo.mux(File(camPath), File(audioPath), File(outPath), offsetMs).toMutableMap()
          r["ms"] = (System.nanoTime() - t0) / 1e6
          promise.resolve(r)
        } catch (e: Throwable) {
          Log.e(TAG, "muxVideo", e)
          promise.reject(CodedException("MUX_FAILED", "Não consegui montar o vídeo: ${e.message}", e))
        }
      }
    }

    /** Abre um arquivo (exportação ou gravações) no app do Android que souber mostrar (ex.: vídeo). */
    Function("openFile") { path: String, mime: String ->
      val ctx = context
      val f = File(path)
      if (!f.exists()) throw CodedException("NOT_FOUND", "Arquivo não existe", null)
      val view = android.content.Intent(android.content.Intent.ACTION_VIEW).apply {
        setDataAndType(Export.uriFor(ctx, f), mime)
        addFlags(android.content.Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val act = appContext.currentActivity
      if (act != null) act.startActivity(view)
      else ctx.startActivity(view.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    }
  }

  // ---------------- implementação ----------------

  /** Pasta das gravações: a mesma do katana-usb (AudioCapture.dir). */
  private fun loopRoot(): File {
    val ctx = context
    return File(ctx.getExternalFilesDir(null) ?: ctx.filesDir, "gravacoes").apply { mkdirs() }
  }

  /** Arquivo dentro de uma sessão do looper (gravacoes/loop_.../arquivo); outro caminho é recusado. */
  private fun loopFile(path: String): File {
    val f = File(path).canonicalFile
    val d = f.parentFile
    if (d == null || d.parentFile != loopRoot().canonicalFile || !d.name.startsWith("loop_")) {
      throw CodedException("BAD_PATH", "Fora das sessões do looper", null)
    }
    return f
  }

  private fun decodeAsync(file: String, promise: Promise, then: (Map<String, Any?>) -> Map<String, Any?>) {
    val flag = AtomicBoolean(false)
    cancelFlag.set(true) // cancela uma decodificação anterior
    cancelFlag = flag
    decoderExec.execute {
      try {
        val src = original(file)
        if (!src.exists()) throw CodedException("NOT_FOUND", "Arquivo da música não existe mais", null)
        val dst = cacheFor(file)
        val info: Map<String, Any?> = if (dst.exists()) {
          val w = Wav16(dst)
          mapOf("file" to file, "frames" to w.frames.toDouble(), "durationMs" to w.frames * 1000.0 / PlayerEngine.RATE, "decoded" to false)
        } else {
          val r = Decoder(src, dst, { p -> sendEvent("onDecodeProgress", mapOf("file" to file, "progress" to p)) }, { flag.get() }).run()
          Log.i(TAG, "decodificado $file: ${r.frames} quadros de ${r.sourceRate} Hz/${r.sourceChannels} canais em ${r.millis} ms, ${r.clipped} amostras cortadas")
          mapOf(
            "file" to file, "frames" to r.frames.toDouble(), "durationMs" to r.frames * 1000.0 / PlayerEngine.RATE, "decoded" to true,
            "sourceRate" to r.sourceRate, "sourceChannels" to r.sourceChannels, "codec" to r.mime,
            "clipped" to r.clipped.toDouble(), "decodeMs" to r.millis.toDouble(),
          )
        }
        promise.resolve(then(info))
      } catch (e: InterruptedException) {
        promise.reject(CodedException("CANCELLED", "Decodificação cancelada", null))
      } catch (e: CodedException) {
        promise.reject(e)
      } catch (e: Throwable) {
        Log.e(TAG, "decode", e)
        promise.reject(CodedException("DECODE_FAILED", "Não consegui decodificar: ${e.message}", e))
      }
    }
  }

  private fun displayName(uri: Uri): Pair<String?, Long?> {
    if (uri.scheme == "file") return uri.lastPathSegment to uri.path?.let { File(it).length() }
    return runCatching {
      context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
        if (!c.moveToFirst()) return@use null to null
        val n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { if (it >= 0) c.getString(it) else null }
        val s = c.getColumnIndex(OpenableColumns.SIZE).let { if (it >= 0 && !c.isNull(it)) c.getLong(it) else null }
        n to s
      } ?: (null to null)
    }.getOrDefault(null to null)
  }

  private fun importAudio(uri: Uri, nameHint: String?): Map<String, Any?> {
    val (dn, _) = displayName(uri)
    val name = nameHint?.takeIf { it.isNotBlank() } ?: dn ?: uri.lastPathSegment ?: "musica"
    val mime = runCatching { context.contentResolver.getType(uri) }.getOrNull()
    val extFromName = name.substringAfterLast('.', "").lowercase().takeIf { it in EXTS }
    val ext = extFromName ?: mime?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) } ?: "audio"
    val id = java.lang.Long.toString(System.currentTimeMillis(), 36) + java.lang.Long.toString((Math.random() * 1e9).toLong(), 36)
    val dst = File(musicDir(), "$id.$ext")
    val input = context.contentResolver.openInputStream(uri) ?: throw CodedException("OPEN_FAILED", "Não consegui abrir o arquivo", null)
    input.use { inp -> dst.outputStream().use { out -> inp.copyTo(out, 1 shl 16) } }

    // tem áudio que o Android decodifica?
    val ex = MediaExtractor()
    val audioMime = try {
      ex.setDataSource(dst.path)
      (0 until ex.trackCount).map { ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME) }.firstOrNull { it?.startsWith("audio/") == true }
    } catch (e: Exception) {
      null
    } finally {
      ex.release()
    }
    if (audioMime == null) {
      dst.delete()
      throw CodedException("NO_AUDIO", "O arquivo não tem áudio que o Android consiga abrir", null)
    }

    val mmr = MediaMetadataRetriever()
    var title: String? = null
    var artist: String? = null
    var album: String? = null
    var duration: Double? = null
    try {
      mmr.setDataSource(dst.path)
      title = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)?.trim()?.takeIf { it.isNotEmpty() }
      artist = (mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
        ?: mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST))?.trim()?.takeIf { it.isNotEmpty() }
      album = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)?.trim()?.takeIf { it.isNotEmpty() }
      duration = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toDoubleOrNull()
    } catch (e: Exception) {
      Log.w(TAG, "metadados: $e")
    } finally {
      runCatching { mmr.release() }
    }
    return mapOf(
      "file" to dst.name, "sourceName" to name, "mime" to (mime ?: audioMime), "codec" to audioMime,
      "bytes" to dst.length().toDouble(), "title" to title, "artist" to artist, "album" to album, "durationMs" to duration,
    )
  }

  @Suppress("DEPRECATION")
  private fun sharesFrom(i: Intent): List<Map<String, Any?>> {
    if (i.getBooleanExtra(CONSUMED, false)) return emptyList()
    val uris = ArrayList<Uri>()
    when (i.action) {
      Intent.ACTION_SEND -> {
        val u = if (Build.VERSION.SDK_INT >= 33) i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else i.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        u?.let { uris.add(it) }
      }
      Intent.ACTION_SEND_MULTIPLE -> {
        val l = if (Build.VERSION.SDK_INT >= 33) i.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
        else i.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
        l?.let { uris.addAll(it) }
      }
      Intent.ACTION_VIEW -> i.data?.let { if (it.scheme == "content" || it.scheme == "file") uris.add(it) }
      else -> return emptyList()
    }
    if (uris.isEmpty()) i.clipData?.let { c -> for (k in 0 until c.itemCount) c.getItemAt(k).uri?.let { uris.add(it) } }
    i.putExtra(CONSUMED, true)
    return uris.map { u -> mapOf("uri" to u.toString(), "mime" to (runCatching { context.contentResolver.getType(u) }.getOrNull() ?: i.type)) }
  }
}

/** Como a música tocou na tomada (mixTake): velocidade em cada ponto do mapa e tom em semitons. */
class MixMusic : Record {
  @Field val speeds: List<Double>? = null
  @Field val semis: Double = 0.0
}

/** Opções do looperCut (ver index.ts). */
class LoopCutOptions : Record {
  @Field val length: Int = 0
  @Field val maxTakeFrame: Double = Double.MAX_VALUE
  @Field val fadeFrames: Int = 240
  @Field val growing: Boolean = false
  @Field val takeFrames: Double = -1.0
}
