package expo.modules.katanausb

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.channels.FileChannel

/** Leitura de um WAV float 32 (os nossos: fmt 3 ou WAVE_FORMAT_EXTENSIBLE com float), mapeado na memória. */
class WavFloat(file: File) {
  val rate: Int
  val channels: Int
  val frames: Long
  /** Amostras intercaladas; posição = quadro × canais. */
  val samples: FloatBuffer

  init {
    RandomAccessFile(file, "r").use { raf ->
      val ch = raf.channel
      val size = ch.size()
      val head = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
      ch.read(head, 0); head.flip()
      val riff = ByteArray(4).also { head.get(it) }; head.int
      val wave = ByteArray(4).also { head.get(it) }
      if (String(riff, Charsets.US_ASCII) != "RIFF" || String(wave, Charsets.US_ASCII) != "WAVE") throw IOException("não é WAV")
      var off = 12L
      var tag = 0; var nch = 0; var sr = 0; var bits = 0
      var dataOff = -1L; var dataLen = 0L
      val hdr = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
      while (off + 8 <= size) {
        hdr.clear(); ch.read(hdr, off); hdr.flip()
        val id = ByteArray(4).also { hdr.get(it) }.toString(Charsets.US_ASCII)
        val len = hdr.int.toLong() and 0xFFFFFFFFL
        if (id == "fmt ") {
          val f = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN)
          ch.read(f, off + 8); f.flip()
          tag = f.short.toInt() and 0xFFFF; nch = f.short.toInt(); sr = f.int; f.int; f.short; bits = f.short.toInt()
        } else if (id == "data") {
          dataOff = off + 8
          // cabeçalho velho (app morreu gravando): usa o tamanho do arquivo
          dataLen = if (len == 0L || dataOff + len > size) size - dataOff else len
          break
        }
        off += 8 + len + (len and 1)
      }
      if ((tag != 3 && tag != 0xFFFE) || bits != 32 || nch <= 0 || dataOff < 0) throw IOException("WAV sem float 32 bits")
      rate = sr
      channels = nch
      frames = dataLen / (4L * nch)
      samples = ch.map(FileChannel.MapMode.READ_ONLY, dataOff, frames * 4 * nch).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
    }
  }

  /** Pico absoluto do canal `c` em blocos de `hop` quadros (envoltória para achar ataques de notas). */
  fun envelope(c: Int, hop: Int): DoubleArray {
    val n = ((frames + hop - 1) / hop).toInt()
    val out = DoubleArray(n)
    var i = 0L
    for (k in 0 until n) {
      var m = 0f
      val end = minOf(frames, i + hop)
      while (i < end) {
        val v = Math.abs(samples.get((i * channels + c).toInt()))
        if (v > m) m = v
        i++
      }
      out[k] = m.toDouble()
    }
    return out
  }
}
