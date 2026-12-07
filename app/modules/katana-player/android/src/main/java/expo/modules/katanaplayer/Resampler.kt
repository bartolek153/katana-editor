package expo.modules.katanaplayer

import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Conversor de taxa de amostragem polifásico (sinc janelado por Kaiser), para levar a música a 48 kHz.
 *
 * - Razão racional exata: com g = mdc(entrada, saída), L = saída/g fases e M = entrada/g. A saída n cai
 *   no instante n·M/L da entrada (aritmética inteira, sem deriva). Para 44,1 → 48 kHz são 160 fases.
 *   Se L passar de [MAX_PHASES] (taxa esquisita), a fase é arredondada para a mais próxima de
 *   [MAX_PHASES] (erro de tempo ≤ 1/8192 amostra, ~ −70 dB a 20 kHz): nunca acontece com as taxas comuns.
 * - Filtro: corte em [ROLLOFF] × a menor das duas Nyquist, [ZERO_CROSSINGS] cruzamentos de zero de cada
 *   lado, Kaiser β = [BETA] (~90 dB de rejeição). De 44,1 → 48 kHz: plano até ~19,5 kHz, rejeitado
 *   acima de ~22,5 kHz; 84 coeficientes por amostra de saída.
 * - Sem atraso: a saída 0 corresponde à entrada 0 (o histórico começa com zeros) e [flush] completa o fim.
 *   Total de saída = ceil(entrada · L / M).
 *
 * Entrada e saída intercaladas (L R L R ...), float.
 */
class Resampler(val inRate: Int, val outRate: Int, val channels: Int) {
  companion object {
    const val ZERO_CROSSINGS = 40
    const val BETA = 9.0
    const val ROLLOFF = 0.95
    const val MAX_PHASES = 4096

    fun gcd(a: Int, b: Int): Int = if (b == 0) a else gcd(b, a % b)

    /** Bessel modificada de ordem zero (série). */
    fun besselI0(x: Double): Double {
      var sum = 1.0
      var term = 1.0
      val q = x * x / 4
      var k = 1
      while (k < 200) {
        term *= q / (k.toDouble() * k)
        sum += term
        if (term < sum * 1e-17) break
        k++
      }
      return sum
    }
  }

  val passthrough = inRate == outRate
  private val g = gcd(inRate, outRate)
  private val L = (outRate / g).toLong() // fases exatas
  private val M = (inRate / g).toLong()
  private val phases: Int = if (L <= MAX_PHASES) L.toInt() else MAX_PHASES
  private val fc = ROLLOFF * min(1.0, outRate.toDouble() / inRate) // corte, relativo à Nyquist da entrada
  private val radius = ZERO_CROSSINGS / fc // meia-largura do filtro em amostras da entrada
  /** Coeficientes à esquerda/direita: as amostras i0-(K-1) .. i0+K entram na saída do instante i0+frac. */
  val K: Int = ceil(radius).toInt()
  private val taps = 2 * K
  private val coef: FloatArray = if (passthrough) FloatArray(0) else buildTable()

  // histórico por canal (planar): buf[c][j] = entrada de índice absoluto (base + j)
  private var cap = 1 shl 14
  private var buf = Array(channels) { FloatArray(cap) }
  private var base = -K.toLong() // os K primeiros são zeros "antes do começo"
  private var filled = K // amostras válidas em buf (inclui os zeros iniciais)
  private var pos = 0L // índice absoluto inteiro da próxima saída
  private var acc = 0L // fração da próxima saída = acc / L
  private var totalIn = 0L
  private var totalOut = 0L
  private var flushed = false

  private fun buildTable(): FloatArray {
    val t = FloatArray(phases * taps)
    val i0b = besselI0(BETA)
    for (p in 0 until phases) {
      val frac = p.toDouble() / phases
      var sum = 0.0
      for (k in 0 until taps) {
        val j = k - (K - 1)
        val d = frac - j // distância (em amostras da entrada) entre o instante de saída e a amostra
        val h = if (kotlin.math.abs(d) >= radius) 0.0 else {
          val x = fc * d
          val sinc = if (kotlin.math.abs(x) < 1e-12) 1.0 else sin(PI * x) / (PI * x)
          val r = d / radius
          fc * sinc * besselI0(BETA * sqrt(1 - r * r)) / i0b
        }
        t[p * taps + k] = h.toFloat()
        sum += h
      }
      // ganho exato 1 em DC para cada fase (sem ondulação de nível entre fases)
      for (k in 0 until taps) t[p * taps + k] = (t[p * taps + k] / sum).toFloat()
    }
    return t
  }

  /** Quantas saídas no máximo [process] pode gerar para `frames` de entrada (para dimensionar buffers). */
  fun maxOutFrames(frames: Int): Int = ((frames.toLong() * L) / M + 2).toInt()

  /**
   * Processa `frames` quadros intercalados de `input` e chama `sink(saída, quadros)` (pode chamar
   * várias vezes ou nenhuma). O array passado ao sink é reutilizado: copie se precisar guardar.
   */
  fun process(input: FloatArray, frames: Int, sink: (FloatArray, Int) -> Unit) {
    check(!flushed) { "process depois de flush" }
    if (frames <= 0) return
    totalIn += frames
    if (passthrough) {
      sink(input, frames)
      return
    }
    ensure(filled + frames)
    for (c in 0 until channels) {
      val b = buf[c]
      var i = c
      for (f in 0 until frames) {
        b[filled + f] = input[i]
        i += channels
      }
    }
    filled += frames
    produce(sink, Long.MAX_VALUE)
  }

  /** Termina: completa com zeros e gera a cauda (saída total = ceil(entrada·L/M)). */
  fun flush(sink: (FloatArray, Int) -> Unit) {
    if (flushed) return
    flushed = true
    if (passthrough) return
    ensure(filled + K + 1)
    for (c in 0 until channels) java.util.Arrays.fill(buf[c], filled, filled + K + 1, 0f)
    filled += K + 1
    val wanted = (totalIn * L + M - 1) / M
    produce(sink, wanted)
  }

  private var outBuf = FloatArray(4096 * channels)

  private fun produce(sink: (FloatArray, Int) -> Unit, limit: Long) {
    val last = base + filled - 1 // maior índice absoluto disponível
    var n = 0
    val maxN = outBuf.size / channels
    while (totalOut < limit && pos + K <= last) {
      val p = if (L <= MAX_PHASES) acc.toInt() else ((acc * MAX_PHASES) / L).toInt()
      val cOff = p * taps
      val start = (pos - (K - 1) - base).toInt()
      for (c in 0 until channels) {
        val b = buf[c]
        var s = 0f
        for (k in 0 until taps) s += b[start + k] * coef[cOff + k]
        outBuf[n * channels + c] = s
      }
      n++
      totalOut++
      acc += M
      if (acc >= L) {
        pos += acc / L
        acc %= L
      }
      if (n == maxN) {
        sink(outBuf, n)
        n = 0
      }
    }
    if (n > 0) sink(outBuf, n)
    compact()
  }

  /** Joga fora o histórico que nenhuma saída futura usa. */
  private fun compact() {
    val keepFrom = pos - (K - 1) // primeiro índice absoluto ainda necessário
    val drop = (keepFrom - base).toInt()
    if (drop <= 0) return
    val d = min(drop, filled)
    for (c in 0 until channels) System.arraycopy(buf[c], d, buf[c], 0, filled - d)
    filled -= d
    base += d
  }

  private fun ensure(n: Int) {
    if (n <= cap) return
    var c = cap
    while (c < n) c *= 2
    buf = Array(channels) { ch -> buf[ch].copyOf(c) }
    cap = c
  }

  val inputFrames: Long get() = totalIn
  val outputFrames: Long get() = totalOut
}
