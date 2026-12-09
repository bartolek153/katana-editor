package expo.modules.katanaplayer

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.SystemClock
import android.util.Log
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Decodifica qualquer áudio que o Android abre (MP3, AAC/M4A, OGG/Opus, FLAC, WAV, e o áudio de MP4/WebM)
 * com MediaExtractor + MediaCodec, converte para float estéreo, passa pelo [Resampler] para 48 kHz e
 * grava `dst` (WAV 16 bits 48 kHz estéreo). Grava primeiro num .part e renomeia no fim (um cache pela
 * metade nunca é usado).
 */
class Decoder(
  private val src: File,
  private val dst: File,
  private val onProgress: (Double) -> Unit,
  private val cancelled: () -> Boolean,
) {
  data class Result(
    val frames: Long, val sourceRate: Int, val sourceChannels: Int, val mime: String,
    val clipped: Long, val millis: Long,
  )

  companion object {
    const val TAG = "KatanaPlayer"
    const val OUT_RATE = 48000
    private const val TIMEOUT_US = 10_000L
    // constantes de AudioFormat que só existem em APIs novas
    private const val PCM_24BIT_PACKED = 21
    private const val PCM_32BIT = 22
  }

  fun run(): Result {
    val t0 = SystemClock.elapsedRealtime()
    val ex = MediaExtractor()
    var codec: MediaCodec? = null
    val tmp = File(dst.path + ".part")
    var writer: Wav16Writer? = null
    try {
      ex.setDataSource(src.path)
      val track = (0 until ex.trackCount).firstOrNull {
        ex.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
      } ?: throw IOException("O arquivo não tem faixa de áudio")
      ex.selectTrack(track)
      val inFmt = ex.getTrackFormat(track)
      val mime = inFmt.getString(MediaFormat.KEY_MIME)!!
      val durationUs = if (inFmt.containsKey(MediaFormat.KEY_DURATION)) inFmt.getLong(MediaFormat.KEY_DURATION) else 0L

      codec = MediaCodec.createDecoderByType(mime)
      // Pede saída em float (sem quantizar em 16 bits antes do resampler nem cortar o overshoot do MP3).
      // Nem todo decodificador aceita: aí configura sem pedir e a saída vem em 16 bits.
      // WAV (audio/raw): o "decodificador" só repassa os bytes; pedir float faz o formato de saída dizer float com
      // os bytes ainda em 16 bits (lidos como float = lixo/NaN). Para ele, usa o formato do próprio arquivo.
      try {
        if (mime == "audio/raw") throw IllegalStateException("PCM: sem conversão")
        val f = MediaFormat(inFmt).apply { setInteger(MediaFormat.KEY_PCM_ENCODING, AudioFormat.ENCODING_PCM_FLOAT) }
        codec.configure(f, null, null, 0)
      } catch (e: Exception) {
        Log.i(TAG, "decodificador não aceitou saída float ($e); usando o padrão")
        codec.reset()
        codec.configure(inFmt, null, null, 0)
      }
      codec.start()

      val w = Wav16Writer(tmp, OUT_RATE, 2)
      writer = w
      val sink: (FloatArray, Int) -> Unit = { data, n -> w.write(data, n) }
      var resampler: Resampler? = null
      var rate = 0
      var channels = 0
      var encoding = AudioFormat.ENCODING_PCM_16BIT
      var firstRate = 0
      var firstChannels = 0
      var stereo = FloatArray(0)
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var lastProgress = 0L

      fun applyFormat(f: MediaFormat) {
        val r = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
        val c = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
        val e = if (f.containsKey(MediaFormat.KEY_PCM_ENCODING)) f.getInteger(MediaFormat.KEY_PCM_ENCODING) else AudioFormat.ENCODING_PCM_16BIT
        if (r != rate || resampler == null) {
          resampler?.flush(sink) // a taxa mudou no meio (raro): fecha o trecho anterior
          resampler = Resampler(r, OUT_RATE, 2)
        }
        rate = r; channels = c; encoding = e
        if (firstRate == 0) { firstRate = r; firstChannels = c }
        Log.i(TAG, "formato decodificado: $r Hz, $c canais, codificação $e ($mime)")
      }

      while (!outputDone) {
        if (cancelled()) throw InterruptedException("cancelado")
        if (!inputDone) {
          val idx = codec.dequeueInputBuffer(TIMEOUT_US)
          if (idx >= 0) {
            val buf = codec.getInputBuffer(idx)!!
            val n = ex.readSampleData(buf, 0)
            if (n < 0) {
              codec.queueInputBuffer(idx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(idx, 0, n, ex.sampleTime, 0)
              ex.advance()
            }
          }
        }
        val oi = codec.dequeueOutputBuffer(info, TIMEOUT_US)
        when {
          oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> applyFormat(codec.outputFormat)
          oi >= 0 -> {
            if (resampler == null) applyFormat(codec.outputFormat)
            if (info.size > 0) {
              val buf = codec.getOutputBuffer(oi)!!
              buf.position(info.offset)
              buf.limit(info.offset + info.size)
              val frames = toStereo(buf.slice().order(ByteOrder.nativeOrder()), encoding, channels, stereo).also { stereo = it.second }.first
              resampler!!.process(stereo, frames, sink)
            }
            codec.releaseOutputBuffer(oi, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
            val now = SystemClock.elapsedRealtime()
            if (durationUs > 0 && now - lastProgress >= 100) {
              lastProgress = now
              onProgress((info.presentationTimeUs.toDouble() / durationUs).coerceIn(0.0, 0.999))
            }
          }
        }
      }
      resampler?.flush(sink)
      w.close()
      if (w.frames == 0L) throw IOException("Nada foi decodificado")
      dst.delete()
      if (!tmp.renameTo(dst)) throw IOException("não consegui renomear o cache")
      onProgress(1.0)
      return Result(w.frames, firstRate, firstChannels, mime, w.clipped, SystemClock.elapsedRealtime() - t0)
    } catch (e: Throwable) {
      writer?.abort()
      tmp.delete()
      throw e
    } finally {
      runCatching { codec?.stop() }
      runCatching { codec?.release() }
      runCatching { ex.release() }
    }
  }

  /**
   * Converte um buffer PCM do decodificador para float estéreo intercalado. Mono → L = R;
   * mais de 2 canais → L/R da frente (os outros são ignorados). Devolve (quadros, array usado).
   */
  private fun toStereo(b: ByteBuffer, encoding: Int, ch: Int, reuse: FloatArray): Pair<Int, FloatArray> {
    val bytesPer = when (encoding) {
      AudioFormat.ENCODING_PCM_8BIT -> 1
      AudioFormat.ENCODING_PCM_16BIT -> 2
      PCM_24BIT_PACKED -> 3
      AudioFormat.ENCODING_PCM_FLOAT, PCM_32BIT -> 4
      else -> throw IOException("formato PCM não suportado: $encoding")
    }
    val frames = b.remaining() / (bytesPer * ch)
    val out = if (reuse.size >= frames * 2) reuse else FloatArray(frames * 2)
    fun sample(): Float = when (encoding) {
      AudioFormat.ENCODING_PCM_8BIT -> ((b.get().toInt() and 0xFF) - 128) / 128f
      AudioFormat.ENCODING_PCM_16BIT -> b.short / 32768f
      PCM_24BIT_PACKED -> {
        val lo = b.get().toInt() and 0xFF
        val mid = b.get().toInt() and 0xFF
        val hi = b.get().toInt() // com sinal
        ((hi shl 16) or (mid shl 8) or lo) / 8388608f
      }
      AudioFormat.ENCODING_PCM_FLOAT -> b.float
      else -> b.int / 2147483648f
    }
    for (f in 0 until frames) {
      val l = sample()
      val r = if (ch >= 2) sample() else l
      for (k in 2 until ch) sample()
      out[2 * f] = l
      out[2 * f + 1] = r
    }
    return frames to out
  }
}
