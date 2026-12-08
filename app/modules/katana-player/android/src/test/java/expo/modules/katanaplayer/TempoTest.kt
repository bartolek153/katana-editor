package expo.modules.katanaplayer

import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TempoTest {
  private val rate = 48000

  /** Bateria sintética: bumbo nos tempos 1 e 3, caixa nos 2 e 4, chimbal nas colcheias, baixo junto do bumbo. */
  private fun drums(bpm: Double, firstBeatS: Double, seconds: Double, seed: Long = 7): ShortArray {
    val n = (seconds * rate).toInt()
    val x = DoubleArray(n)
    val rnd = java.util.Random(seed)
    val period = 60.0 / bpm
    var k = 0
    while (true) {
      val t0 = firstBeatS + k * period / 2 // colcheias
      if (t0 >= seconds) break
      val i0 = (t0 * rate).toInt()
      val beat = k % 2 == 0
      val which = (k / 2) % 4
      for (j in 0 until (0.25 * rate).toInt()) {
        val i = i0 + j
        if (i >= n) break
        val t = j.toDouble() / rate
        if (beat && (which == 0 || which == 2)) x[i] += 0.6 * exp(-t / 0.08) * sin(2 * PI * (55 + 60 * exp(-t / 0.02)) * t)
        if (beat && (which == 1 || which == 3)) x[i] += 0.35 * exp(-t / 0.06) * (rnd.nextDouble() * 2 - 1)
        x[i] += 0.08 * exp(-t / 0.015) * (rnd.nextDouble() * 2 - 1) // chimbal
      }
      k++
    }
    // um pad tonal por cima (não deve atrapalhar)
    for (i in 0 until n) x[i] += 0.1 * sin(2 * PI * 220.0 * i / rate)
    return ShortArray(n) { (x[it].coerceIn(-1.0, 1.0) * 32767).toInt().toShort() }
  }

  private fun check(bpm: Double, first: Double) {
    val s = drums(bpm, first, 40.0)
    val onset = Tempo.onsetStrength({ s[it.toInt()] }, s.size.toLong(), 1)
    val r = Tempo.analyzeOnsets(onset)
    assertNotNull(r)
    assertEquals("bpm de $bpm", bpm, r!!.bpm, 0.4)
    val period = 60.0 / bpm * rate
    // a batida achada cai num tempo (qualquer um) com erro < 15 ms
    val d = ((r.beatFrame - first * rate) % period + period) % period
    val err = minOf(d, period - d) / rate * 1000
    assertTrue("fase errada por $err ms (bpm $bpm)", err < 15)
    println("tempo $bpm: achou ${"%.2f".format(r.bpm)} BPM, fase ${"%.1f".format(err)} ms, confiança ${"%.2f".format(r.confidence)}")
  }

  @Test fun tempos() {
    check(97.0, 0.31)
    check(120.0, 0.05)
    check(76.0, 0.6)
    check(142.0, 0.2)
  }

  /** Música de verdade: -Dtempo.wav=/caminho.wav (16 bits 48 kHz) — só imprime. */
  @Test fun arquivoReal() {
    val p = System.getProperty("tempo.wav") ?: System.getenv("TEMPO_WAV") ?: return
    val w = Wav16(File(p))
    val onset = Tempo.onsetStrength({ w.samples.get(it.toInt()) }, w.frames, w.channels)
    val hopSec = Tempo.HOP / 48000.0
    val ac = (30..110).map { lag ->
      var sum = 0.0
      for (i in 0 until onset.size - lag) sum += onset[i] * onset[i + lag]
      lag to sum / (onset.size - lag)
    }
    ac.sortedByDescending { it.second }.take(8).forEach { (lag, v) -> println("lag $lag = ${"%.1f".format(60 / (lag * hopSec))} BPM: ${"%.4f".format(v)}") }
    var t0 = 0
    while (t0 + 2000 <= onset.size) {
      val seg = onset.copyOfRange(t0, t0 + 2000)
      val e = Tempo.estimate(seg)
      println("janela ${t0 / 100}-${t0 / 100 + 20} s: ${e?.bpm?.let { "%.1f".format(it) }} conf ${e?.confidence?.let { "%.2f".format(it) }}")
      t0 += 1000
    }
    val r = Tempo.analyze(w)
    println("arquivo $p: ${r?.bpm} BPM (faixa ${r?.minBpm}–${r?.maxBpm}), batida no quadro ${r?.beatFrame} (${r?.beatFrame?.div(48.0)} ms), confiança ${r?.confidence}")
  }
}
