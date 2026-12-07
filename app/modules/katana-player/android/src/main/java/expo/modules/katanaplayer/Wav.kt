package expo.modules.katanaplayer

import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer
import java.nio.channels.FileChannel
import kotlin.math.roundToInt

/**
 * Cache da música decodificada: WAV PCM 16 bits, 48 kHz, estéreo (formato aberto, ~11 MB/min).
 * 16 bits (com dither TPDF) basta para uma backing track que já veio de MP3/AAC e corta o espaço pela
 * metade em relação a float. Amostras acima de 0 dBFS (overshoot do decodificador) são cortadas e contadas.
 */
class Wav16Writer(private val file: File, private val rate: Int, private val channels: Int) {
  private val out = BufferedOutputStream(FileOutputStream(file), 1 shl 16)
  private var bytes = ByteBuffer.allocate(8192 * 2 * channels).order(ByteOrder.LITTLE_ENDIAN)
  private var dataBytes = 0L
  private var rng = 0x2545F491L // xorshift para o dither
  var clipped = 0L
    private set
  val frames: Long get() = dataBytes / (2 * channels)

  init {
    out.write(header(0))
  }

  private fun rand(): Float {
    var x = rng
    x = x xor (x shl 13); x = x xor (x ushr 7); x = x xor (x shl 17)
    rng = x
    return ((x ushr 40) and 0xFFFFFF).toFloat() / 16777216f // [0, 1)
  }

  /** `data` intercalado (float, ±1,0), `frames` quadros. */
  fun write(data: FloatArray, frames: Int) {
    val n = frames * channels
    if (bytes.capacity() < n * 2) bytes = ByteBuffer.allocate(n * 2).order(ByteOrder.LITTLE_ENDIAN)
    bytes.clear()
    for (i in 0 until n) {
      var v = data[i] * 32767f + (rand() - rand()) // dither triangular de 1 LSB
      if (v > 32767f) { v = 32767f; clipped++ } else if (v < -32768f) { v = -32768f; clipped++ }
      bytes.putShort(v.roundToInt().toShort())
    }
    out.write(bytes.array(), 0, n * 2)
    dataBytes += n * 2
  }

  /** Fecha e corrige os tamanhos no cabeçalho. */
  fun close() {
    out.flush()
    out.close()
    RandomAccessFile(file, "rw").use { raf ->
      raf.seek(0)
      raf.write(header(dataBytes))
    }
  }

  fun abort() {
    runCatching { out.close() }
    file.delete()
  }

  private fun header(data: Long): ByteArray {
    if (data > 0xFFFFFFFFL - 36) throw IOException("WAV grande demais")
    val b = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    b.put("RIFF".toByteArray(Charsets.US_ASCII)).putInt((36 + data).toInt())
    b.put("WAVE".toByteArray(Charsets.US_ASCII))
    b.put("fmt ".toByteArray(Charsets.US_ASCII)).putInt(16)
    b.putShort(1).putShort(channels.toShort()).putInt(rate).putInt(rate * channels * 2)
    b.putShort((channels * 2).toShort()).putShort(16)
    b.put("data".toByteArray(Charsets.US_ASCII)).putInt(data.toInt())
    return b.array()
  }
}

/** WAV PCM 16 bits mapeado na memória (não carrega o arquivo inteiro). Só lê. */
class Wav16(val file: File) {
  val rate: Int
  val channels: Int
  val frames: Long
  /** Amostras intercaladas; posição = quadro × canais. */
  val samples: ShortBuffer

  init {
    RandomAccessFile(file, "r").use { raf ->
      val ch = raf.channel
      val head = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
      ch.read(head, 0)
      head.flip()
      val riff = ByteArray(4).also { head.get(it) }
      head.int
      val wave = ByteArray(4).also { head.get(it) }
      if (String(riff, Charsets.US_ASCII) != "RIFF" || String(wave, Charsets.US_ASCII) != "WAVE") throw IOException("não é WAV")
      var off = 12L
      var fmtRate = 0
      var fmtCh = 0
      var bits = 0
      var fmtTag = 0
      var dataOff = -1L
      var dataLen = 0L
      val size = ch.size()
      val hdr = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
      while (off + 8 <= size) {
        hdr.clear(); ch.read(hdr, off); hdr.flip()
        val id = ByteArray(4).also { hdr.get(it) }.toString(Charsets.US_ASCII)
        val len = hdr.int.toLong() and 0xFFFFFFFFL
        if (id == "fmt ") {
          val f = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN)
          ch.read(f, off + 8); f.flip()
          fmtTag = f.short.toInt(); fmtCh = f.short.toInt(); fmtRate = f.int; f.int; f.short; bits = f.short.toInt()
        } else if (id == "data") {
          dataOff = off + 8
          dataLen = minOf(len, size - dataOff)
          break
        }
        off += 8 + len + (len and 1)
      }
      if (fmtTag != 1 || bits != 16 || dataOff < 0) throw IOException("WAV sem PCM 16 bits")
      rate = fmtRate
      channels = fmtCh
      frames = dataLen / (2 * fmtCh)
      samples = ch.map(FileChannel.MapMode.READ_ONLY, dataOff, frames * 2 * fmtCh).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
    }
  }
}
