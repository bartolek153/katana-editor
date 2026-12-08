package expo.modules.katanaplayer

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.util.Log
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Vídeo da câmera (MP4 do expo-camera/CameraX, com o som do microfone) + tomada:
 * - [align]: acha D (tempo do vídeo em que a tomada começa) correlacionando os ataques do microfone com os
 *   da tomada ([VideoSync]), dentro da janela que o JS calculou pelo relógio comum;
 * - [mux]: MP4 final = vídeo copiado (sem recodificar, a partir de um quadro-chave) + áudio da tomada/mix
 *   (WAV 16 bits) em AAC, deslocado por D ([VideoSync.plan]). O som do microfone não entra.
 */
object TakeVideo {
  private const val TAG = "KatanaPlayer"
  /** Trecho da tomada usado para alinhar (ms). */
  private const val USE_MS = 60_000L

  class Tracks(val video: Int, val audio: Int, val videoFirstUs: Long, val audioFirstUs: Long)

  /** Primeira amostra de cada faixa (o tempo 0 do vídeo é a 1ª amostra de vídeo). */
  fun tracks(file: File): Tracks {
    val ex = MediaExtractor()
    try {
      ex.setDataSource(file.path)
      var v = -1
      var a = -1
      for (i in 0 until ex.trackCount) {
        val mime = ex.getTrackFormat(i).getString(MediaFormat.KEY_MIME) ?: continue
        if (v < 0 && mime.startsWith("video/")) v = i
        if (a < 0 && mime.startsWith("audio/")) a = i
      }
      if (v < 0) throw IOException("o arquivo da câmera não tem vídeo")
      fun first(t: Int): Long {
        if (t < 0) return 0
        ex.selectTrack(t)
        ex.seekTo(0, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
        val us = ex.sampleTime
        ex.unselectTrack(t)
        return us
      }
      return Tracks(v, a, first(v), first(a))
    } finally {
      ex.release()
    }
  }

  /** Mono a 48 kHz (no máximo `maxFrames`) de um WAV float 32 (tomada/seco) ou 16 bits (mic decodificado). */
  private fun monoOf(file: File, maxFrames: Long): FloatArray {
    return try {
      val w = Mix.TakeWav(file)
      val n = minOf(w.frames, maxFrames).toInt()
      FloatArray(n) { i ->
        var s = 0f
        for (c in 0 until minOf(2, w.channels)) s += w.samples.get(i * w.channels + c)
        s / minOf(2, w.channels)
      }
    } catch (e: IOException) {
      val w = Wav16(file)
      if (w.rate != PlayerEngine.RATE) throw IOException("${file.name} a ${w.rate} Hz")
      val n = minOf(w.frames, maxFrames).toInt()
      FloatArray(n) { i ->
        var s = 0f
        for (c in 0 until minOf(2, w.channels)) s += w.samples.get(i * w.channels + c) / 32768f
        s / minOf(2, w.channels)
      }
    }
  }

  /**
   * D (ms) pelo som: `refs` = WAVs da tomada (processada, seca; o que existir), janela [minMs, maxMs].
   * Devolve offsetMs, confiança 0–1 e qual referência ganhou; sem faixa de áudio na câmera = confiança 0.
   */
  fun align(cam: File, refs: List<File>, minMs: Double, maxMs: Double, tmpDir: File): Map<String, Any?> {
    val t = tracks(cam)
    if (t.audio < 0) return mapOf("offsetMs" to null, "confidence" to 0.0, "reason" to "vídeo sem som do microfone")
    val micWav = File(tmpDir, cam.nameWithoutExtension + "_mic.wav")
    try {
      Decoder(cam, micWav, {}, { false }).run()
      // só o começo: 60 s da tomada bastam (e o microfone até onde eles podem cair)
      val refFrames = (USE_MS + 1000L) * PlayerEngine.RATE / 1000
      val micFrames = (USE_MS + maxOf(0.0, maxMs).toLong() + 3000L) * PlayerEngine.RATE / 1000
      val mic = VideoSync.onsets(monoOf(micWav, micFrames))
      // a faixa de áudio pode começar um pouco depois do vídeo; o decodificador entrega a partir dela
      val micStartMs = ((t.audioFirstUs - t.videoFirstUs) / 1000.0).toInt()
      var best: VideoSync.Match? = null
      var bestRef = ""
      for (f in refs) {
        if (!f.exists()) continue
        val ref = VideoSync.onsets(monoOf(f, refFrames))
        val m = VideoSync.bestLag(mic, micStartMs, ref, Math.floor(minMs).toInt(), Math.ceil(maxMs).toInt(), USE_MS.toInt())
        Log.i(TAG, "alinhar vídeo com ${f.name}: D=${"%.1f".format(m.lagMs)} ms, pico ${"%.3f".format(m.score)}, 2º ${"%.3f".format(m.second)}, conf ${"%.2f".format(m.confidence)}")
        if (best == null || m.confidence > best.confidence) { best = m; bestRef = f.name }
      }
      val b = best ?: return mapOf("offsetMs" to null, "confidence" to 0.0, "reason" to "tomada sem áudio")
      return mapOf(
        "offsetMs" to b.lagMs, "confidence" to b.confidence, "score" to b.score, "second" to b.second,
        "ref" to bestRef, "micStartMs" to micStartMs.toDouble(), "overlapMs" to b.overlapMs.toDouble(),
      )
    } finally {
      micWav.delete()
    }
  }

  private class Sample(val data: ByteArray, val ptsUs: Long, val flags: Int)

  /** Codifica `frames` quadros do WAV 16 bits (a partir de `skip`) com `pad` de silêncio antes, em memória. */
  private fun encodeAac(w: Wav16, pad: Long, skip: Long, frames: Long, kbps: Int): Pair<MediaFormat, List<Sample>> {
    val ch = w.channels
    val rate = w.rate
    val fmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, ch).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, kbps * 1000)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    val out = ArrayList<Sample>()
    var outFmt: MediaFormat? = null
    val info = MediaCodec.BufferInfo()
    val total = pad + frames
    var fed = 0L
    var inputDone = false
    var outputDone = false
    try {
      codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
      while (!outputDone) {
        if (!inputDone) {
          val ib = codec.dequeueInputBuffer(2_000)
          if (ib >= 0) {
            val buf = codec.getInputBuffer(ib)!!
            buf.clear()
            buf.order(ByteOrder.LITTLE_ENDIAN)
            val n = minOf((buf.remaining() / (2 * ch)).toLong(), total - fed).toInt()
            for (k in 0 until n) {
              val f = fed + k // quadro de saída
              if (f < pad) for (c in 0 until ch) buf.putShort(0)
              else {
                val src = skip + (f - pad)
                val base = (src * ch).toInt()
                for (c in 0 until ch) buf.putShort(w.samples.get(base + c))
              }
            }
            val pts = fed * 1_000_000L / rate
            fed += n
            val eos = fed >= total
            codec.queueInputBuffer(ib, 0, n * 2 * ch, pts, if (eos) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
            if (eos) inputDone = true
          }
        }
        while (!outputDone) {
          val ob = codec.dequeueOutputBuffer(info, if (inputDone) 10_000 else 0)
          if (ob == MediaCodec.INFO_TRY_AGAIN_LATER) break
          if (ob == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) outFmt = codec.outputFormat
          else if (ob >= 0) {
            val data = codec.getOutputBuffer(ob)!!
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG == 0 && info.size > 0) {
              val b = ByteArray(info.size)
              data.position(info.offset)
              data.get(b)
              out.add(Sample(b, info.presentationTimeUs, info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM.inv()))
            }
            codec.releaseOutputBuffer(ob, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
      }
    } finally {
      runCatching { codec.stop() }
      codec.release()
    }
    return (outFmt ?: throw IOException("o codificador AAC não informou o formato")) to out
  }

  /**
   * MP4 final: vídeo de `cam` (copiado) + áudio de `audio` (WAV 16 bits 48 kHz) começando em D = `offsetMs`
   * no tempo do vídeo. Devolve a duração (ms) e o plano usado.
   */
  fun mux(cam: File, audio: File, out: File, offsetMs: Double, kbps: Int = 192): Map<String, Any?> {
    val t = tracks(cam)
    val ex = MediaExtractor()
    val tmp = File(out.parentFile, out.name + ".tmp")
    tmp.delete()
    var mux: MediaMuxer? = null
    var started = false
    try {
      ex.setDataSource(cam.path)
      val vFmt = ex.getTrackFormat(t.video)
      ex.selectTrack(t.video)
      // 1ª passada: quadros-chave e fim do vídeo (tempo do vídeo = amostra − 1ª amostra)
      val sync = ArrayList<Long>()
      var endUs = 0L
      var lastUs = 0L
      var count = 0
      while (true) {
        val us = ex.sampleTime
        if (us < 0) break
        val rel = us - t.videoFirstUs
        if (ex.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) sync.add(rel)
        if (count > 0 && rel > lastUs) endUs = maxOf(endUs, rel + (rel - lastUs)) else endUs = maxOf(endUs, rel)
        lastUs = rel
        count++
        ex.advance()
      }
      if (count == 0 || sync.isEmpty()) throw IOException("vídeo vazio")
      if (sync[0] != 0L) sync.add(0, 0L)
      val w = Wav16(audio)
      if (w.rate != PlayerEngine.RATE) throw IOException("áudio a ${w.rate} Hz")
      val plan = VideoSync.plan(Math.round(offsetMs * 1000), sync.toLongArray(), endUs, w.frames, w.rate)
      val (aFmt, aSamples) = encodeAac(w, plan.audioPadFrames, plan.audioSkipFrames, plan.audioFrames, kbps)

      val m = MediaMuxer(tmp.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      mux = m
      if (vFmt.containsKey(MediaFormat.KEY_ROTATION)) m.setOrientationHint(vFmt.getInteger(MediaFormat.KEY_ROTATION))
      val vt = m.addTrack(vFmt)
      val at = m.addTrack(aFmt)
      m.start()
      started = true
      // 2ª passada: copia o vídeo a partir do quadro-chave escolhido, intercalando com o áudio por tempo
      ex.seekTo(t.videoFirstUs + plan.videoStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
      val maxIn = if (vFmt.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) vFmt.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE) else 0
      var buf = ByteBuffer.allocateDirect(maxOf(maxIn, 2 shl 20))
      val info = MediaCodec.BufferInfo()
      var ai = 0
      fun writeAudioUntil(us: Long) {
        while (ai < aSamples.size && aSamples[ai].ptsUs <= us) {
          val s = aSamples[ai++]
          info.set(0, s.data.size, s.ptsUs, s.flags)
          m.writeSampleData(at, ByteBuffer.wrap(s.data), info)
        }
      }
      var frames = 0
      while (true) {
        val us = ex.sampleTime
        if (us < 0) break
        val rel = us - t.videoFirstUs - plan.videoStartUs
        if (rel < 0) { ex.advance(); continue }
        val size = ex.sampleSize.toInt()
        if (size > buf.capacity()) buf = ByteBuffer.allocateDirect(size)
        buf.clear()
        val n = ex.readSampleData(buf, 0)
        if (n < 0) break
        writeAudioUntil(rel)
        val key = ex.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0
        info.set(0, n, rel, if (key) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
        m.writeSampleData(vt, buf, info)
        frames++
        ex.advance()
      }
      writeAudioUntil(Long.MAX_VALUE)
      m.stop()
      started = false
      m.release()
      mux = null
      out.delete()
      if (!tmp.renameTo(out)) throw IOException("não consegui renomear ${tmp.name}")
      Log.i(TAG, "vídeo ${out.name}: $frames quadros, início ${plan.videoStartUs / 1000} ms, áudio +${plan.audioPadFrames} −${plan.audioSkipFrames} (${plan.audioFrames} quadros), D=${"%.1f".format(offsetMs)} ms")
      return mapOf(
        "path" to out.path, "durationMs" to (endUs - plan.videoStartUs) / 1000.0, "videoStartMs" to plan.videoStartUs / 1000.0,
        "audioPadMs" to plan.audioPadFrames * 1000.0 / w.rate, "audioSkipMs" to plan.audioSkipFrames * 1000.0 / w.rate, "frames" to frames.toDouble(),
      )
    } catch (e: Throwable) {
      mux?.let { runCatching { if (started) it.stop() }; runCatching { it.release() } }
      tmp.delete()
      throw e
    } finally {
      ex.release()
    }
  }
}
