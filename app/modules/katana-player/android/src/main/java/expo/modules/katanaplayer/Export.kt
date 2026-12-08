package expo.modules.katanaplayer

import android.content.ContentValues
import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File
import java.io.IOException
import java.nio.ByteOrder

/** FileProvider próprio (nome de classe único: não colide com o de outras bibliotecas no manifesto). */
class ExportFileProvider : FileProvider()

/** Exportar: WAV 16 bits → M4A (AAC-LC), e entregar o arquivo (Compartilhar / pasta Música). */
object Export {
  fun dir(ctx: Context): File = File(ctx.cacheDir, "export").apply { mkdirs() }

  /** Codifica um WAV 16 bits (Wav16) em M4A AAC-LC (`kbps`). */
  fun encodeM4a(wav: File, out: File, kbps: Int, cancelled: () -> Boolean = { false }): Long {
    val w = Wav16(wav)
    val ch = w.channels
    val rate = w.rate
    val fmt = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, ch).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, kbps * 1000)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16384)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
    val tmp = File(out.parentFile, out.name + ".tmp")
    tmp.delete()
    val mux = MediaMuxer(tmp.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    var track = -1
    var muxing = false
    val info = MediaCodec.BufferInfo()
    var fed = 0L // quadros entregues ao codificador
    var inputDone = false
    var outputDone = false
    try {
      codec.configure(fmt, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      codec.start()
      while (!outputDone) {
        if (cancelled()) throw InterruptedException()
        if (!inputDone) {
          val ib = codec.dequeueInputBuffer(2_000)
          if (ib >= 0) {
            val buf = codec.getInputBuffer(ib)!!
            buf.clear()
            buf.order(ByteOrder.LITTLE_ENDIAN)
            val maxFrames = buf.remaining() / (2 * ch)
            val n = minOf(maxFrames.toLong(), w.frames - fed).toInt()
            val base = (fed * ch).toInt()
            for (k in 0 until n * ch) buf.putShort(w.samples.get(base + k))
            val pts = fed * 1_000_000L / rate
            fed += n
            if (fed >= w.frames) {
              codec.queueInputBuffer(ib, 0, n * 2 * ch, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              codec.queueInputBuffer(ib, 0, n * 2 * ch, pts, 0)
            }
          }
        }
        // esvazia todas as saídas prontas (cada entrada de 4096 quadros vira ~4 quadros AAC; tirar só uma
        // por volta deixava a codificação em tempo real). Só espera quando a entrada já acabou.
        while (!outputDone) {
          val ob = codec.dequeueOutputBuffer(info, if (inputDone) 10_000 else 0)
          if (ob == MediaCodec.INFO_TRY_AGAIN_LATER) break
          if (ob == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
            track = mux.addTrack(codec.outputFormat)
            mux.start()
            muxing = true
          } else if (ob >= 0) {
            val data = codec.getOutputBuffer(ob)!!
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) info.size = 0
            if (info.size > 0 && muxing) {
              data.position(info.offset)
              data.limit(info.offset + info.size)
              mux.writeSampleData(track, data, info)
            }
            codec.releaseOutputBuffer(ob, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
        }
      }
    } catch (e: Throwable) {
      runCatching { codec.stop() }
      codec.release()
      runCatching { if (muxing) mux.stop() }
      runCatching { mux.release() }
      tmp.delete()
      throw e
    }
    codec.stop()
    codec.release()
    mux.stop()
    mux.release()
    out.delete()
    if (!tmp.renameTo(out)) throw IOException("não consegui renomear ${tmp.name}")
    return out.length()
  }

  fun uriFor(ctx: Context, file: File): Uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".katanaplayer.files", file)

  /**
   * Copia para Música/Katana Editor (MediaStore, Android 10+); vídeo (`video/…`) vai para Filmes/Katana Editor.
   * Devolve a URI content://.
   */
  fun saveToMusic(ctx: Context, file: File, displayName: String, mime: String): Uri {
    if (Build.VERSION.SDK_INT < 29) throw IOException("precisa do Android 10 ou mais novo")
    val cr = ctx.contentResolver
    val video = mime.startsWith("video/")
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, displayName)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, if (video) "Movies/Katana Editor" else "Music/Katana Editor")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val collection = if (video) MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    else MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
    val uri = cr.insert(collection, values)
      ?: throw IOException(if (video) "o Android não criou o arquivo em Filmes" else "o Android não criou o arquivo em Música")
    try {
      cr.openOutputStream(uri)!!.use { o -> file.inputStream().use { it.copyTo(o, 1 shl 16) } }
      values.clear()
      values.put(MediaStore.MediaColumns.IS_PENDING, 0)
      cr.update(uri, values, null, null)
    } catch (e: Throwable) {
      cr.delete(uri, null, null)
      throw e
    }
    return uri
  }
}
