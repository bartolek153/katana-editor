package expo.modules.katanaplayer

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Andamento (BPM) e batida de uma música decodificada (16 bits, 48 kHz), para o clique cair no tempo sem
 * ajustar à mão. Sem dependências do Android (testável na JVM).
 *
 * 1. Força dos ataques a cada 10 ms (HOP = 480 quadros): energia em duas faixas (graves < ~150 Hz, onde
 *    fica o bumbo/baixo, e agudos > ~2 kHz, caixa/chimbal), em log; ataque = subida (parte positiva da
 *    diferença), somada; tira a média local (1 s) e corta o negativo.
 * 2. Período: autocorrelação dos ataques entre 60 e 200 BPM, com um peso em torno de 120 BPM (log-normal de
 *    1 oitava) e o reforço do dobro do período (2× o lag) para não escolher meio tempo / tempo dobrado errado;
 *    interpolação parabólica no pico.
 * 3. Fase: a grade com esse período que soma mais força de ataque nos pontos (passo de 1 hop, depois refina
 *    ±1 hop em décimos). `beatFrame` = quadro de uma batida (a primeira depois do 0).
 * Confiança: pico da autocorrelação / média das autocorrelações na faixa (≥ ~1,5 costuma ser bom).
 */
object Tempo {
  const val HOP = 480
  private const val RATE = 48000.0

  /** `minBpm`/`maxBpm`: faixa das janelas de 20 s confiáveis (diferentes = a música muda de andamento). */
  class Result(val bpm: Double, val beatFrame: Long, val confidence: Double, val minBpm: Double = bpm, val maxBpm: Double = bpm)

  /** Força dos ataques por hop. `samples` intercalado 16 bits, `channels` canais. */
  fun onsetStrength(get: (Long) -> Short, frames: Long, channels: Int): DoubleArray {
    val n = (frames / HOP).toInt()
    val out = DoubleArray(n)
    if (n < 2) return out
    // filtros de 1 polo
    val aLow = 1.0 - exp(-2.0 * Math.PI * 150.0 / RATE)
    val aHi = 1.0 - exp(-2.0 * Math.PI * 2000.0 / RATE)
    var low = 0.0
    var lp2k = 0.0
    var prevL = 0.0
    var prevH = 0.0
    for (k in 0 until n) {
      var eL = 0.0
      var eH = 0.0
      val base = k.toLong() * HOP
      for (j in 0 until HOP) {
        val f = base + j
        var x = 0.0
        for (c in 0 until channels) x += get(f * channels + c)
        x /= (channels * 32768.0)
        low += aLow * (x - low)
        lp2k += aHi * (x - lp2k)
        val hi = x - lp2k
        eL += low * low
        eH += hi * hi
      }
      val l = ln(1e-10 + eL / HOP)
      val h = ln(1e-10 + eH / HOP)
      if (k > 0) out[k] = max(0.0, l - prevL) + max(0.0, h - prevH)
      prevL = l
      prevH = h
    }
    // tira a média local (1 s = 100 hops) e corta o negativo
    val win = 50
    val pre = DoubleArray(n + 1)
    for (i in 0 until n) pre[i + 1] = pre[i] + out[i]
    val res = DoubleArray(n)
    for (i in 0 until n) {
      val a = max(0, i - win)
      val b = min(n, i + win + 1)
      res[i] = max(0.0, out[i] - (pre[b] - pre[a]) / (b - a))
    }
    return res
  }

  fun estimate(onset: DoubleArray, hopFrames: Int = HOP, minBpm: Double = 60.0, maxBpm: Double = 200.0): Result? {
    val n = onset.size
    val hopSec = hopFrames / RATE
    val minLag = (60.0 / maxBpm / hopSec).toInt()
    val maxLag = (60.0 / minBpm / hopSec).roundToInt() + 1
    if (n < 2 * maxLag * 2) return null
    val ac = DoubleArray(2 * maxLag + 2)
    for (lag in minLag..min(2 * maxLag + 1, n - 1)) {
      var s = 0.0
      for (i in 0 until n - lag) s += onset[i] * onset[i + lag]
      ac[lag] = s / (n - lag)
    }
    var best = -1
    var bestScore = 0.0
    var sum = 0.0
    var cnt = 0
    for (lag in minLag..maxLag) {
      val bpm = 60.0 / (lag * hopSec)
      val w = exp(-0.5 * (log2(bpm / 120.0) / 1.0).let { it * it })
      val two = if (2 * lag < ac.size) ac[2 * lag] else 0.0
      val score = w * (ac[lag] + 0.5 * two)
      sum += ac[lag]; cnt++
      if (score > bestScore) { bestScore = score; best = lag }
    }
    if (best < 0 || sum <= 0) return null
    // pico parabólico
    var lag = best.toDouble()
    if (best > minLag && best < maxLag) {
      val y0 = ac[best - 1]; val y1 = ac[best]; val y2 = ac[best + 1]
      val d = y0 - 2 * y1 + y2
      if (d < 0) lag += 0.5 * (y0 - y2) / d
    }
    // refina o período com a soma dos ataques numa grade longa (o pico da autocorrelação é grosso)
    lag = refinePeriod(onset, lag)
    val phase = bestPhase(onset, lag)
    val conf = ac[best] / (sum / cnt)
    val bpm = 60.0 / (lag * hopSec)
    return Result(bpm, (phase * hopFrames).roundToLong(), conf)
  }

  private fun Double.roundToLong(): Long = Math.round(this)

  /** Soma da força nos pontos da grade (interpolação linear entre hops). */
  private fun gridScore(onset: DoubleArray, period: Double, phase: Double): Double {
    var s = 0.0
    var t = phase
    while (t < onset.size - 1) {
      val i = t.toInt()
      val a = t - i
      s += onset[i] * (1 - a) + onset[i + 1] * a
      t += period
    }
    return s
  }

  private fun bestPhaseScore(onset: DoubleArray, period: Double): Pair<Double, Double> {
    var bestP = 0.0
    var bestS = -1.0
    var p = 0.0
    while (p < period) {
      val s = gridScore(onset, period, p)
      if (s > bestS) { bestS = s; bestP = p }
      p += 1.0
    }
    var q = bestP - 1.0
    while (q <= bestP + 1.0) {
      val ph = (q + period) % period
      val s = gridScore(onset, period, ph)
      if (s > bestS) { bestS = s; bestP = ph }
      q += 0.1
    }
    return bestP to bestS
  }

  private fun refinePeriod(onset: DoubleArray, lag: Double): Double {
    var best = lag
    var bestS = -1.0
    var d = -1.5
    while (d <= 1.5) {
      val per = lag + d
      val s = bestPhaseScore(onset, per).second / (onset.size / per)
      if (s > bestS) { bestS = s; best = per }
      d += 0.05
    }
    return best
  }

  fun bestPhase(onset: DoubleArray, period: Double): Double = bestPhaseScore(onset, period).first

  /** Análise de um WAV 16 bits (o cache decodificado). */
  fun analyze(w: Wav16): Result? = analyzeOnsets(onsetStrength({ w.samples.get(it.toInt()) }, w.frames, w.channels))

  /**
   * Música que muda de andamento (introdução mais lenta, acelerando…): estima em janelas de 20 s (passo 10 s),
   * fica com a mediana das confiáveis e refina BPM e batida só no trecho cujas janelas batem com ela (±3 %).
   * Testado no backing track do solo de Stairway (intro ~86, depois 97–99 BPM): 1 janela só dava 86.
   */
  fun analyzeOnsets(onset: DoubleArray): Result? {
    val win = 2000
    if (onset.size < 2 * win) return estimate(onset)
    val wins = ArrayList<Pair<Int, Result>>()
    var t0 = 0
    while (t0 + win <= onset.size) {
      estimate(onset.copyOfRange(t0, t0 + win))?.let { wins.add(t0 to it) }
      t0 += win / 2
    }
    val good = wins.filter { it.second.confidence >= 1.4 }
    if (good.isEmpty()) return estimate(onset)
    val sorted = good.map { it.second.bpm }.sorted()
    val med = sorted[sorted.size / 2]
    val near = good.filter { abs(it.second.bpm / med - 1) < 0.03 }
    val a = near.minOf { it.first }
    val b = min(onset.size, near.maxOf { it.first } + win)
    val e = estimate(onset.copyOfRange(a, b), HOP, med * 0.97, med * 1.03) ?: return null
    val period = 60.0 / e.bpm * RATE
    // a batida achada no trecho vale para a música toda (a grade do clique se estende para trás)
    var beat = e.beatFrame + a.toLong() * HOP
    beat -= (Math.floor(beat / period) * period).toLong()
    // faixa só com janelas na mesma "oitava" (meio tempo/dobro é erro da estimativa, não mudança de andamento)
    val same = sorted.filter { abs(kotlin.math.log2(it / med)) < 0.4 }
    return Result(e.bpm, beat, e.confidence, same.first(), same.last())
  }
}
