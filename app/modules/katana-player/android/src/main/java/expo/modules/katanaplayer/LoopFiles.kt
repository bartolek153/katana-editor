package expo.modules.katanaplayer

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min

/**
 * Arquivos do looper (sem Android; testado na JVM):
 * - [cut]: recorta uma volta da tomada (WAV float 32 da captura USB, pode estar sendo gravada) numa camada
 *   de exatamente `length` quadros (WAV float 32 estéreo), seguindo o mapa posição do loop → quadro da
 *   tomada calculado no JS (`src/looper/align.ts`: relógio do player + atraso do fone). Quadro fracionário
 *   = interpolação de Hermite (a deriva entre o relógio do amp e o do celular é de ~10 ppm).
 * - [peaks]: forma de onda de uma camada; [export]: mix das camadas repetido K vezes (WAV 16 bits).
 */
object LoopFiles {
  class CutResult(val frames: Int, val validFrames: Int, val peak: Float, val seam: Boolean)

  /** No mapa, quadro da tomada abaixo disto = sem dado (o relógio não cobre aquela posição). */
  const val NO_DATA = -1e12

  /**
   * `map` = [p0, i0, p1, i1, …]: posição do loop (crescente) → quadro da tomada (pode ser negativo: antes
   * do começo da gravação); i ≤ [NO_DATA] = sem dado (o trecho até o próximo ponto fica mudo). Antes do 1º ponto extrapola pela reta dos 2 primeiros (a
   * "pré-rolagem", usada na emenda). Quadros da tomada além de `maxTakeFrame` (fim da gravação ou o
   * instante em que o guitarrista apertou Parar) não entram.
   *
   * Emenda do loop: os últimos `fade` quadros da camada viram, em rampa, o que tocava logo antes do começo
   * da volta (continua sem salto para o quadro 0 na volta seguinte). Onde a camada começa/termina no meio
   * (gravação começou tarde, Parar no meio) há rampa de `fade` quadros.
   */
  fun cut(take: Mix.TakeWav, map: DoubleArray, length: Int, maxTakeFrame: Double, fade: Int, out: File): CutResult {
    require(map.size >= 4 && map.size % 2 == 0) { "mapa com menos de 2 pontos" }
    require(length > 0) { "loop vazio" }
    val f = fade.coerceIn(1, maxOf(1, length / 4))
    val buf = FloatArray(length * 2)
    val valid = BooleanArray(length)
    val last = min((take.frames - 1).toDouble(), maxTakeFrame)
    val tmp = FloatArray(2)
    val pts = map.size / 2
    var k = 0
    var nValid = 0
    for (p in 0 until length) {
      while (k + 2 < pts && map[2 * (k + 1)] <= p) k++
      val i = index(map, k, p.toDouble())
      if (sample(take, i, last, tmp)) {
        buf[2 * p] = tmp[0]; buf[2 * p + 1] = tmp[1]
        valid[p] = true
        nValid++
      }
    }
    // pré-rolagem: o que tocava antes do começo da volta (para a emenda)
    val pre = FloatArray(f * 2)
    var seam = valid[length - 1] && valid[0]
    if (seam) {
      for (j in 0 until f) {
        val i = index(map, 0, (j - f).toDouble())
        if (!sample(take, i, last, tmp)) { seam = false; break }
        pre[2 * j] = tmp[0]; pre[2 * j + 1] = tmp[1]
      }
    }
    // rampas nas bordas do que tem dado (sem emenda, as pontas do loop também são borda)
    val distPrev = IntArray(length)
    var d = if (seam) Int.MAX_VALUE / 2 else 0
    for (p in 0 until length) {
      d = if (valid[p]) d + 1 else 0
      distPrev[p] = d
    }
    d = if (seam) Int.MAX_VALUE / 2 else 0
    for (p in length - 1 downTo 0) {
      d = if (valid[p]) d + 1 else 0
      val dist = min(distPrev[p], d)
      if (valid[p] && dist <= f) {
        val g = (dist - 0.5f) / f
        buf[2 * p] *= g; buf[2 * p + 1] *= g
      }
    }
    if (seam) {
      for (j in 0 until f) {
        val p = length - f + j
        val w = (j + 0.5f) / f
        buf[2 * p] = buf[2 * p] * (1 - w) + pre[2 * j] * w
        buf[2 * p + 1] = buf[2 * p + 1] * (1 - w) + pre[2 * j + 1] * w
      }
    }
    var peak = 0f
    for (v in buf) peak = maxOf(peak, abs(v))
    writeFloatWav(out, buf, length, 2)
    return CutResult(length, nValid, peak, seam)
  }

  /** Quadro da tomada para a posição `p` do loop pelo trecho `k` do mapa (NaN = sem dado). */
  private fun index(map: DoubleArray, k: Int, p: Double): Double {
    val pts = map.size / 2
    val kk = k.coerceIn(0, pts - 2)
    val p0 = map[2 * kk]; val i0 = map[2 * kk + 1]
    val p1 = map[2 * kk + 2]; val i1 = map[2 * kk + 3]
    if (i0 <= NO_DATA || i1 <= NO_DATA || p1 <= p0) {
      // ponto isolado válido (o trecho seguinte não tem dado): segue a 1 quadro por quadro
      return if (i0 > NO_DATA && p >= p0 && p < p1) i0 + (p - p0) else Double.NaN
    }
    return i0 + (p - p0) * (i1 - i0) / (p1 - p0)
  }

  /** Amostra estéreo da tomada no quadro fracionário `x` (Hermite de 4 pontos). false = fora. */
  private fun sample(t: Mix.TakeWav, x: Double, last: Double, out: FloatArray): Boolean {
    if (x.isNaN() || x < 0 || x > last) return false
    val n = t.frames
    val i = floor(x).toLong()
    val u = (x - i).toFloat()
    val ch = t.channels
    for (c in 0 until 2) {
      val cc = if (ch > 1) c else 0
      fun s(j: Long): Float = t.samples.get(((j.coerceIn(0, n - 1)) * ch + cc).toInt())
      if (u == 0f) { out[c] = s(i); continue }
      val y0 = s(i - 1); val y1 = s(i); val y2 = s(i + 1); val y3 = s(i + 2)
      val c1 = 0.5f * (y2 - y0)
      val c2 = y0 - 2.5f * y1 + 2f * y2 - 0.5f * y3
      val c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2)
      out[c] = ((c3 * u + c2) * u + c1) * u + y1
    }
    return true
  }

  /** WAV float 32 (formato 3), 48 kHz; escreve num .tmp e troca no fim. */
  fun writeFloatWav(out: File, data: FloatArray, frames: Int, channels: Int) {
    val tmp = File(out.parentFile, out.name + ".tmp")
    val bytes = frames.toLong() * channels * 4
    if (bytes > 0xFFFFFFFFL - 36) throw IOException("camada grande demais")
    RandomAccessFile(tmp, "rw").use { raf ->
      raf.setLength(0)
      val ch = raf.channel
      val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
      h.put("RIFF".toByteArray(Charsets.US_ASCII)).putInt((36 + bytes).toInt())
      h.put("WAVE".toByteArray(Charsets.US_ASCII))
      h.put("fmt ".toByteArray(Charsets.US_ASCII)).putInt(16)
      h.putShort(3).putShort(channels.toShort()).putInt(PlayerEngine.RATE).putInt(PlayerEngine.RATE * channels * 4)
      h.putShort((channels * 4).toShort()).putShort(32)
      h.put("data".toByteArray(Charsets.US_ASCII)).putInt(bytes.toInt())
      h.flip()
      ch.write(h)
      val b = ByteBuffer.allocate(1 shl 16).order(ByteOrder.LITTLE_ENDIAN)
      var i = 0
      val n = frames * channels
      while (i < n) {
        b.clear()
        while (i < n && b.remaining() >= 4) b.putFloat(data[i++])
        b.flip()
        while (b.hasRemaining()) ch.write(b)
      }
      ch.force(false)
    }
    if (!tmp.renameTo(out)) {
      tmp.delete()
      throw IOException("não consegui salvar ${out.name}")
    }
  }

  /** `n` picos (0–1, maior dos dois canais) de uma camada (ou qualquer WAV float 32). */
  fun peaks(file: File, n: Int): DoubleArray {
    val w = Mix.TakeWav(file)
    val count = n.coerceIn(1, 4000)
    val out = DoubleArray(count)
    if (w.frames == 0L) return out
    for (k in 0 until count) {
      val a = w.frames * k / count
      val z = maxOf(a + 1, w.frames * (k + 1) / count)
      var mx = 0f
      var i = a
      while (i < z) {
        val b = (i * w.channels).toInt()
        mx = maxOf(mx, abs(w.samples.get(b)))
        if (w.channels > 1) mx = maxOf(mx, abs(w.samples.get(b + 1)))
        i += 4
      }
      out[k] = mx.toDouble()
    }
    return out
  }

  class ExportResult(val frames: Long, val peak: Float, val gain: Float, val clipped: Long)

  /**
   * Mix das camadas (`gains` já com mudo/solo aplicados) repetido `repeats` vezes, WAV 16 bits estéreo.
   * Se a soma passa de 0 dBFS, abaixa tudo (normaliza para −0,2 dBFS) em vez de cortar. Rampa de saída de
   * `fadeOutMs` no fim.
   */
  fun export(files: List<File>, gains: FloatArray, length: Int, repeats: Int, out: File, fadeOutMs: Double, cancelled: () -> Boolean = { false }): ExportResult {
    require(files.size == gains.size) { "ganhos: ${gains.size} para ${files.size} camadas" }
    val ws = files.map { Mix.TakeWav(it) }
    for (w in ws) if (w.frames < length) throw IOException("camada com ${w.frames} quadros (loop de $length)")
    val block = 4096
    val buf = FloatArray(block * 2)
    fun mix(from: Int, n: Int) {
      java.util.Arrays.fill(buf, 0, n * 2, 0f)
      for ((li, w) in ws.withIndex()) {
        val g = gains[li]
        if (g == 0f) continue
        for (j in 0 until n) {
          val b = ((from + j).toLong() * w.channels).toInt()
          val l = w.samples.get(b)
          buf[2 * j] += g * l
          buf[2 * j + 1] += g * (if (w.channels > 1) w.samples.get(b + 1) else l)
        }
      }
    }
    var peak = 0f
    var p = 0
    while (p < length) {
      val n = min(block, length - p)
      mix(p, n)
      for (i in 0 until n * 2) peak = maxOf(peak, abs(buf[i]))
      p += n
    }
    val gain = if (peak > 0.977f) 0.977f / peak else 1f
    val total = length.toLong() * repeats.coerceAtLeast(1)
    val fade = (fadeOutMs * PlayerEngine.RATE / 1000).toLong().coerceIn(0, total)
    val tmp = File(out.parentFile, out.name + ".tmp")
    val wr = Wav16Writer(tmp, PlayerEngine.RATE, 2)
    try {
      var done = 0L
      while (done < total) {
        if (cancelled()) throw InterruptedException()
        val pos = (done % length).toInt()
        val n = min(block.toLong(), min(total - done, (length - pos).toLong())).toInt()
        mix(pos, n)
        for (j in 0 until n) {
          val left = total - (done + j)
          val g = if (left <= fade) gain * (left - 0.5f) / fade else gain
          buf[2 * j] *= g; buf[2 * j + 1] *= g
        }
        wr.write(buf, n)
        done += n
      }
      wr.close()
    } catch (e: Throwable) {
      wr.abort()
      throw e
    }
    if (!tmp.renameTo(out)) {
      tmp.delete()
      throw IOException("não consegui renomear ${tmp.name}")
    }
    return ExportResult(total, peak, gain, wr.clipped)
  }
}
