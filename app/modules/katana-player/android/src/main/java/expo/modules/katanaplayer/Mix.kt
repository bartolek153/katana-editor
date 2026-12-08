package expo.modules.katanaplayer

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.channels.FileChannel

/**
 * Mistura uma tomada (WAV float 32 da gravação USB, 48 kHz) com a música decodificada (cache 16 bits
 * 48 kHz estéreo), seguindo o mapa tomada → música calculado no JS (`src/player/takeSync.ts`):
 * `map` = [quadroDaTomada0, quadroDaMúsica0, quadroDaTomada1, quadroDaMúsica1, …], quadros da tomada
 * crescentes; quadro da música < 0 = a música estava parada ali. `speeds[k]` = velocidade da música no
 * ponto k (vazio = 1 em todos). Entre dois pontos com a música andando junto (Δmúsica ≈ Δtomada·velocidade,
 * folga de 0,1 % para a deriva; igual a `mapContinuous`) interpola; senão (salto: loop, seek, troca de
 * velocidade) segue a velocidade do ponto da esquerda a partir dele.
 * Velocidade ≠ 1 ou tom (`semis`) ≠ 0: a música passa pelo Sonic como no player ([MusicRender]).
 * Saída: WAV 16 bits estéreo 48 kHz (com dither).
 */
object Mix {
  class Result(val frames: Long, val clipped: Long, val musicFrames: Long)

  /**
   * WAV float 32 (tomada da captura USB), mapeado na memória. `growing` = a gravação ainda está em andamento
   * (o cabeçalho é reescrito só a cada 1 s): vale o tamanho do arquivo, até `maxFrames` (≥ 0).
   */
  class TakeWav(file: File, growing: Boolean = false, maxFrames: Long = -1) {
    val channels: Int
    val frames: Long
    val samples: FloatBuffer

    init {
      RandomAccessFile(file, "r").use { raf ->
        val ch = raf.channel
        val size = ch.size()
        var off = 12L
        var tag = 0; var nch = 0; var rate = 0; var bits = 0
        var dataOff = -1L; var dataLen = 0L
        val hdr = ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN)
        while (off + 8 <= size) {
          hdr.clear(); ch.read(hdr, off); hdr.flip()
          val id = ByteArray(4).also { hdr.get(it) }.toString(Charsets.US_ASCII)
          val len = hdr.int.toLong() and 0xFFFFFFFFL
          if (id == "fmt ") {
            val f = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN)
            ch.read(f, off + 8); f.flip()
            tag = f.short.toInt() and 0xFFFF; nch = f.short.toInt(); rate = f.int; f.int; f.short; bits = f.short.toInt()
          } else if (id == "data") {
            dataOff = off + 8
            dataLen = if (growing || len == 0L || dataOff + len > size) size - dataOff else len
            break
          }
          off += 8 + len + (len and 1)
        }
        if ((tag != 3 && tag != 0xFFFE) || bits != 32 || nch <= 0 || dataOff < 0) throw IOException("tomada não é WAV float 32 bits")
        if (rate != PlayerEngine.RATE) throw IOException("tomada a $rate Hz (esperado ${PlayerEngine.RATE})")
        channels = nch
        frames = (dataLen / (4L * nch)).let { if (maxFrames >= 0) minOf(it, maxFrames) else it }
        samples = ch.map(FileChannel.MapMode.READ_ONLY, dataOff, frames * 4 * nch).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
      }
    }
  }

  /** `song` null = só a tomada (vira WAV 16 bits estéreo para ouvir/exportar). */
  fun run(
    take: File, song: File?, map: DoubleArray, out: File, takeGain: Float, musicGain: Float, cancelled: () -> Boolean,
    speeds: DoubleArray = DoubleArray(0), semis: Double = 0.0,
  ): Result {
    require(map.size >= 2 && map.size % 2 == 0) { "mapa vazio" }
    require(speeds.isEmpty() || speeds.size == map.size / 2) { "velocidades: ${speeds.size} para ${map.size / 2} pontos" }
    val t = TakeWav(take)
    val m = song?.let { Wav16(it) }
    val render = m?.let { MusicRender(it.samples, it.channels, it.frames, semis) }
    val mch = m?.channels ?: 2
    val ms = FloatArray(maxOf(2, mch))
    val tmp = File(out.parentFile, out.name + ".tmp")
    val w = Wav16Writer(tmp, PlayerEngine.RATE, 2)
    val pts = map.size / 2
    val block = 4096
    val buf = FloatArray(block * 2)
    var k = 0 // ponto atual (map[2k] ≤ i)
    var musicFrames = 0L
    try {
      var i = 0L
      while (i < t.frames) {
        if (cancelled()) throw InterruptedException()
        val n = minOf(block.toLong(), t.frames - i).toInt()
        for (j in 0 until n) {
          val fi = (i + j).toDouble()
          while (k + 1 < pts && map[2 * (k + 1)] <= fi) k++
          // amostra da tomada (mono vira os dois lados)
          val base = ((i + j) * t.channels).toInt()
          val l = t.samples.get(base)
          val r = if (t.channels > 1) t.samples.get(base + 1) else l
          var ml = 0f; var mr = 0f
          val t0 = map[2 * k]; val m0 = map[2 * k + 1]
          if (render != null && m0 >= 0 && fi >= t0) {
            val sp = if (speeds.isEmpty() || speeds[k] <= 0) 1.0 else speeds[k]
            var pos = m0 + (fi - t0) * sp
            if (k + 1 < pts) {
              val t1 = map[2 * k + 2]; val m1 = map[2 * k + 3]
              if (continuous(t0, m0, t1, m1, sp)) pos = m0 + (fi - t0) * (m1 - m0) / (t1 - t0)
            }
            if (render.read(pos, sp, ms)) {
              ml = ms[0]
              mr = if (mch > 1) ms[1] else ml
              musicFrames++
            }
          }
          buf[2 * j] = l * takeGain + ml * musicGain
          buf[2 * j + 1] = r * takeGain + mr * musicGain
        }
        w.write(buf, n)
        i += n
      }
      w.close()
    } catch (e: Throwable) {
      w.abort()
      throw e
    }
    if (!tmp.renameTo(out)) {
      tmp.delete()
      throw IOException("não consegui renomear ${tmp.name}")
    }
    return Result(t.frames, w.clipped, musicFrames)
  }

  /** Dois pontos do mapa são o mesmo trecho contínuo (igual a `mapContinuous` em takeSync.ts). */
  fun continuous(t0: Double, m0: Double, t1: Double, m1: Double, speed: Double): Boolean =
    m0 >= 0 && m1 >= 0 && t1 > t0 && Math.abs((m1 - m0) - (t1 - t0) * speed) < 2.0 + 0.001 * (t1 - t0)
}
