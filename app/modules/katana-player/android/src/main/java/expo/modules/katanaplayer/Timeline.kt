package expo.modules.katanaplayer

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max

/**
 * Contabilidade de tempo do player, sem nada de Android (testada na JVM).
 *
 * Três escalas de quadros (todas a 48 kHz):
 * - **fonte** (`src`): posição na música decodificada (o que a UI mostra e o que a gravação quer saber);
 * - **entrada** (`in`): quadros da fonte entregues ao processamento, em sequência (com loop A–B a fonte
 *   volta para A, mas a entrada só cresce);
 * - **saída** (`out`): quadros escritos no AudioTrack desde o último play/seek (o que o
 *   `AudioTrack.getTimestamp` conta).
 *
 * Segmentos mapeiam entrada → fonte (um por trecho contínuo); marcadores mapeiam saída → entrada (um por
 * bloco produzido, já descontado o atraso interno do Sonic) com a velocidade daquele bloco.
 */
class Timeline {
  private class Seg(val inStart: Long, val srcStart: Long, var len: Long)
  private class Marker(val out: Long, val inPos: Double, val speed: Double)

  private val segs = ArrayDeque<Seg>()
  private val markers = ArrayDeque<Marker>()
  /** Quadros entregues ao processamento. */
  var inCum = 0L
    private set
  /** Quadros escritos na saída. */
  var outCum = 0L
    private set
  /** Posição da fonte quando ainda não há segmento (logo depois de um seek). */
  var origin = 0L
    private set

  fun reset(srcPos: Long) {
    segs.clear()
    markers.clear()
    inCum = 0
    outCum = 0
    origin = srcPos
    markers.addLast(Marker(0, 0.0, 1.0))
  }

  init {
    reset(0)
  }

  /** `n` quadros da fonte a partir de `srcStart` foram entregues ao processamento. */
  fun fed(srcStart: Long, n: Int) {
    if (n <= 0) return
    val last = segs.lastOrNull()
    if (last != null && last.srcStart + last.len == srcStart && last.inStart + last.len == inCum) {
      last.len += n
    } else {
      segs.addLast(Seg(inCum, srcStart, n.toLong()))
    }
    inCum += n
  }

  /**
   * `n` quadros foram produzidos para a saída; `latencyIn` = quadros de entrada ainda presos no
   * processamento (Sonic) depois disso. Devolve o intervalo de entrada que esses quadros cobrem.
   */
  fun produced(n: Int, latencyIn: Double, speed: Double): DoubleArray {
    val prev = markers.last()
    val inEnd = max(prev.inPos, (inCum - latencyIn).coerceAtLeast(0.0))
    if (n <= 0) return doubleArrayOf(prev.inPos, prev.inPos)
    outCum += n
    markers.addLast(Marker(outCum, inEnd, speed))
    return doubleArrayOf(prev.inPos, inEnd)
  }

  /** Posição de entrada correspondente ao quadro de saída `out` (interpolação entre marcadores). */
  fun inAtOut(out: Double): Double {
    if (markers.size == 1 || out <= markers.first().out) return markers.first().inPos
    // procura de trás para frente: quase sempre o quadro pedido é recente
    for (k in markers.size - 1 downTo 1) {
      val a = markers[k - 1]
      val b = markers[k]
      if (out >= a.out) {
        if (out >= b.out) return b.inPos
        return a.inPos + (out - a.out) * (b.inPos - a.inPos) / (b.out - a.out)
      }
    }
    return markers.first().inPos
  }

  /** Velocidade do bloco que contém o quadro de saída `out`. */
  fun speedAtOut(out: Double): Double {
    for (k in markers.size - 1 downTo 1) if (out >= markers[k - 1].out) return markers[k].speed
    return markers.last().speed
  }

  /** Posição da fonte correspondente à posição de entrada `inPos`. */
  fun srcAtIn(inPos: Double): Double {
    if (segs.isEmpty()) return origin.toDouble()
    for (k in segs.size - 1 downTo 0) {
      val s = segs[k]
      if (inPos >= s.inStart) return s.srcStart + minOf(inPos - s.inStart, s.len.toDouble())
    }
    return segs.first().srcStart.toDouble()
  }

  fun srcAtOut(out: Double): Double = srcAtIn(inAtOut(out))

  /**
   * Fronteiras de segmento (saltos da fonte: loop A–B) entre as posições de entrada `a` (exclusive) e
   * `b` (inclusive): para cada uma, (posição de entrada, fonte no fim do trecho anterior, fonte no
   * começo do próximo).
   */
  fun jumpsBetween(a: Double, b: Double): List<DoubleArray> {
    val out = ArrayList<DoubleArray>()
    for (k in 1 until segs.size) {
      val s = segs[k]
      val p = segs[k - 1]
      val at = s.inStart.toDouble()
      if (at > a && at <= b) out.add(doubleArrayOf(at, (p.srcStart + p.len).toDouble(), s.srcStart.toDouble()))
    }
    return out
  }

  /**
   * Batidas do clique dentro de um bloco de saída: o bloco [o0, o0+n) cobre a entrada [i0, i1)
   * (linear). Batidas na fonte em `beatOrigin + k·period`. Devolve pares (deslocamento no bloco, k).
   */
  fun beatsInBlock(o0: Long, n: Int, i0: Double, i1: Double, beatOrigin: Double, period: Double): List<LongArray> {
    val res = ArrayList<LongArray>()
    if (n <= 0 || i1 <= i0 || period <= 0) return res
    for (s in segs) {
      val segIn0 = s.inStart.toDouble()
      val segIn1 = (s.inStart + s.len).toDouble()
      val a = max(i0, segIn0)
      val b = minOf(i1, segIn1)
      if (b <= a) continue
      val srcA = s.srcStart + (a - segIn0)
      val srcB = s.srcStart + (b - segIn0)
      var k = ceil((srcA - beatOrigin) / period).toLong()
      while (true) {
        val beat = beatOrigin + k * period
        if (beat >= srcB) break
        val inBeat = segIn0 + (beat - s.srcStart)
        val off = floor((inBeat - i0) * n / (i1 - i0)).toLong()
        if (off in 0 until n) res.add(longArrayOf(off, k))
        k++
      }
    }
    return res
  }

  /** Esquece o que já foi tocado antes do quadro de saída `out` (mantém o necessário para mapear). */
  fun prune(out: Double) {
    while (markers.size > 2 && markers[1].out < out) markers.removeFirst()
    val minIn = markers.first().inPos
    while (segs.size > 1 && segs[1].inStart <= minIn) segs.removeFirst()
  }
}

/**
 * Registro de âncoras do relógio comum: (instante em `System.nanoTime` = CLOCK_MONOTONIC em ns, quadro da
 * música a 48 kHz tocando nesse instante, velocidade, flags). Anel de [CAP] entradas (~36 min a 30 Hz).
 * Flags: [PRECISE] = veio do `AudioTrack.getTimestamp` (senão é estimativa pela cabeça de leitura);
 * [JUMP] = depois desta âncora a música salta (seek, volta do loop) — não extrapolar além dela.
 */
class AnchorLog {
  companion object {
    const val CAP = 1 shl 16
    const val PRECISE = 1
    const val JUMP = 2
  }

  private val ns = LongArray(CAP)
  private val frame = DoubleArray(CAP)
  private val speed = DoubleArray(CAP)
  private val flags = IntArray(CAP)
  private var head = 0 // próxima escrita
  private var count = 0

  @Synchronized
  fun add(t: Long, f: Double, s: Double, fl: Int) {
    ns[head] = t; frame[head] = f; speed[head] = s; flags[head] = fl
    head = (head + 1) % CAP
    if (count < CAP) count++
  }

  /** Marca a última âncora como salto (a próxima não continua dela). */
  @Synchronized
  fun markJump() {
    if (count == 0) return
    val i = (head - 1 + CAP) % CAP
    flags[i] = flags[i] or JUMP
  }

  @Synchronized
  fun clear() {
    head = 0; count = 0
  }

  /** Âncoras com instante ≥ `sinceNs`, em ordem. */
  @Synchronized
  fun since(sinceNs: Long): Array<Any> {
    val start = (head - count + CAP) % CAP
    var first = count
    // as âncoras estão em ordem de tempo: busca binária pela primeira ≥ sinceNs
    var lo = 0
    var hi = count
    while (lo < hi) {
      val mid = (lo + hi) ushr 1
      if (ns[(start + mid) % CAP] >= sinceNs) hi = mid else lo = mid + 1
    }
    first = lo
    val n = count - first
    val t = DoubleArray(n)
    val f = DoubleArray(n)
    val s = DoubleArray(n)
    val g = IntArray(n)
    for (k in 0 until n) {
      val i = (start + first + k) % CAP
      t[k] = ns[i].toDouble(); f[k] = frame[i]; s[k] = speed[i]; g[k] = flags[i]
    }
    return arrayOf(t, f, s, g)
  }
}
