package expo.modules.katanaplayer

import expo.modules.katanaplayer.sonic.Sonic
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.sin
import kotlin.math.sqrt

/** Testes na JVM do PC: ./gradlew :katana-player:testDebugUnitTest */
class DspTest {
  private fun sine(rate: Int, freq: Double, frames: Int, amp: Double = 0.5): FloatArray {
    val a = FloatArray(frames * 2)
    for (i in 0 until frames) {
      val v = (amp * sin(2 * PI * freq * i / rate)).toFloat()
      a[2 * i] = v; a[2 * i + 1] = v
    }
    return a
  }

  private fun resample(inRate: Int, outRate: Int, x: FloatArray, chunk: (Int) -> Int = { 1000 }): FloatArray {
    val r = Resampler(inRate, outRate, 2)
    val out = ArrayList<Float>()
    val sink: (FloatArray, Int) -> Unit = { d, n -> for (i in 0 until n * 2) out.add(d[i]) }
    var off = 0
    val frames = x.size / 2
    var k = 0
    while (off < frames) {
      val n = minOf(chunk(k++), frames - off)
      r.process(x.copyOfRange(off * 2, (off + n) * 2), n, sink)
      off += n
    }
    r.flush(sink)
    return out.toFloatArray()
  }

  /** Erro (dB relativo à amplitude) entre a saída e o seno ideal, longe das bordas. */
  private fun errorDb(y: FloatArray, rate: Int, freq: Double, amp: Double = 0.5): Double {
    val frames = y.size / 2
    var err = 0.0
    var n = 0
    for (i in frames / 4 until frames * 3 / 4) {
      val ideal = amp * sin(2 * PI * freq * i / rate)
      err += (y[2 * i] - ideal) * (y[2 * i] - ideal)
      n++
    }
    return (20 * log10(sqrt(err / n) / (amp / sqrt(2.0)))).also { println("erro $freq Hz: ${"%.1f".format(it)} dB") }
  }

  private fun rms(y: FloatArray, from: Int, to: Int): Double {
    var s = 0.0
    for (i in from until to) s += y[2 * i].toDouble() * y[2 * i]
    return sqrt(s / (to - from))
  }

  @Test fun resampler44100Tamanho() {
    val x = sine(44100, 1000.0, 44100)
    val y = resample(44100, 48000, x)
    assertEquals(48000, y.size / 2) // ceil(44100·160/147)
    val z = resample(44100, 48000, sine(44100, 1000.0, 1234))
    assertEquals(((1234L * 160 + 146) / 147).toInt(), z.size / 2)
  }

  @Test fun resampler44100Seno1k() {
    val y = resample(44100, 48000, sine(44100, 1000.0, 44100))
    val e = errorDb(y, 48000, 1000.0)
    assertTrue("erro $e dB", e < -80)
  }

  @Test fun resampler44100Seno15kPlano() {
    val y = resample(44100, 48000, sine(44100, 15000.0, 44100))
    val e = errorDb(y, 48000, 15000.0)
    assertTrue("erro $e dB", e < -60) // banda passante plana (< 0,01 dB de desvio)
  }

  @Test fun resampler96kRejeitaAcimaDeNyquist() {
    // 30 kHz não cabe em 48 kHz: tem que sumir (senão viraria 18 kHz)
    val y = resample(96000, 48000, sine(96000, 30000.0, 96000))
    val level = 20 * log10(rms(y, 12000, 36000) / (0.5 / sqrt(2.0)))
    println("30 kHz → 48 kHz: ${"%.1f".format(level)} dB")
    assertTrue("vazou $level dB", level < -80)
    val ok = resample(96000, 48000, sine(96000, 1000.0, 96000))
    assertTrue(errorDb(ok, 48000, 1000.0) < -80)
  }

  @Test fun resamplerOutrasTaxas() {
    for (rate in intArrayOf(8000, 11025, 22050, 32000, 88200, 47999)) {
      val y = resample(rate, 48000, sine(rate, 440.0, rate))
      assertEquals("tamanho $rate", ((rate.toLong() * 48000 + rate - 1) / rate).toInt(), y.size / 2)
      val e = errorDb(y, 48000, 440.0)
      assertTrue("$rate Hz: erro $e dB", e < -60)
    }
  }

  @Test fun resamplerBlocosNaoMudamResultado() {
    val x = sine(44100, 3000.0, 20000)
    val a = resample(44100, 48000, x) { 20000 }
    val rnd = java.util.Random(1)
    val b = resample(44100, 48000, x) { 1 + rnd.nextInt(700) }
    assertArrayEquals(a, b, 0f)
  }

  @Test fun resamplerMesmaTaxaPassaDireto() {
    val x = sine(48000, 1000.0, 1000)
    assertArrayEquals(x, resample(48000, 48000, x), 0f)
  }

  @Test fun wavGravaELe() {
    val f = File.createTempFile("katana", ".wav")
    try {
      val w = Wav16Writer(f, 48000, 2)
      val x = sine(48000, 1000.0, 4800)
      x[10] = 1.5f // overshoot: corta
      w.write(x, 4800)
      w.close()
      assertEquals(1L, w.clipped)
      val r = Wav16(f)
      assertEquals(48000, r.rate)
      assertEquals(2, r.channels)
      assertEquals(4800L, r.frames)
      val s = ShortArray(4800 * 2)
      r.samples.get(s)
      assertEquals(32767, s[10].toInt())
      for (i in 100 until 200) assertEquals(x[i] * 32767, s[i].toFloat(), 1.5f) // ±1 LSB de dither
    } finally {
      f.delete()
    }
  }

  /** Frequência pelo número de cruzamentos de zero (canal esquerdo). */
  private fun freqOf(s: FloatArray, frames: Int, rate: Int): Double {
    var c = 0
    for (i in 1 until frames) if ((s[2 * i - 1 - 1] < 0) != (s[2 * i] < 0)) c++
    return c / 2.0 / (frames.toDouble() / rate)
  }

  private fun sonic(speed: Float, pitch: Float, input: FloatArray): FloatArray {
    val s = Sonic(48000, 2)
    s.speed = speed
    s.pitch = pitch
    val frames = input.size / 2
    val out = ArrayList<Float>()
    val buf = FloatArray(48000 * 4)
    var off = 0
    while (off < frames) {
      val n = minOf(480, frames - off)
      s.writeFloatToStream(input.copyOfRange(off * 2, (off + n) * 2), n)
      off += n
      val m = s.readFloatFromStream(buf, buf.size / 2)
      for (i in 0 until m * 2) out.add(buf[i])
    }
    s.flushStream()
    val m = s.readFloatFromStream(buf, buf.size / 2)
    for (i in 0 until m * 2) out.add(buf[i])
    return out.toFloatArray()
  }

  @Test fun sonicVelocidadeSemMudarTom() {
    val x = sine(48000, 220.0, 48000)
    val y = sonic(0.5f, 1f, x)
    assertEquals(96000.0, y.size / 2.0, 960.0) // 2 s ± 1 %
    assertEquals(220.0, freqOf(y, y.size / 2, 48000), 3.0)
    val z = sonic(1.5f, 1f, x)
    assertEquals(32000.0, z.size / 2.0, 640.0)
    assertEquals(220.0, freqOf(z, z.size / 2, 48000), 3.0)
  }

  @Test fun sonicTomSemMudarVelocidade() {
    val x = sine(48000, 220.0, 48000)
    val up = sonic(1f, Math.pow(2.0, 6 / 12.0).toFloat(), x) // +6 st
    assertEquals(48000.0, up.size / 2.0, 960.0)
    assertEquals(220 * Math.pow(2.0, 0.5), freqOf(up, up.size / 2, 48000), 4.0)
    val down = sonic(1f, Math.pow(2.0, -6 / 12.0).toFloat(), x)
    assertEquals(220 / Math.pow(2.0, 0.5), freqOf(down, down.size / 2, 48000), 3.0)
  }

  @Test fun sonicAtrasoInternoEmQuadrosDeEntrada() {
    val s = Sonic(48000, 2)
    s.speed = 0.75f
    val x = sine(48000, 220.0, 48000)
    var fed = 0
    var outFrames = 0
    val buf = FloatArray(48000 * 4)
    while (fed < 48000) {
      s.writeFloatToStream(x.copyOfRange(fed * 2, (fed + 480) * 2), 480)
      fed += 480
      outFrames += s.readFloatFromStream(buf, buf.size / 2)
      // entrada já "tocada" = saída·velocidade ≈ entrada − atraso interno
      val estimate = fed - s.bufferedInputFrames()
      assertEquals(outFrames * 0.75, estimate.toDouble(), 600.0)
    }
  }

  @Test fun timelineDiretoELoop() {
    val tl = Timeline()
    tl.reset(1000)
    assertEquals(1000.0, tl.srcAtOut(0.0), 0.0)
    tl.fed(1000, 100)
    tl.produced(100, 0.0, 1.0)
    tl.fed(500, 100) // volta do loop: 1100 → 500
    tl.produced(100, 0.0, 1.0)
    assertEquals(1050.0, tl.srcAtOut(50.0), 1e-9)
    assertEquals(550.0, tl.srcAtOut(150.0), 1e-9)
    val j = tl.jumpsBetween(50.0, 150.0)
    assertEquals(1, j.size)
    assertArrayEquals(doubleArrayOf(100.0, 1100.0, 500.0), j[0], 0.0)
    assertEquals(0, tl.jumpsBetween(100.0, 150.0).size)
  }

  @Test fun timelineComAtrasoEVelocidade() {
    val tl = Timeline()
    tl.reset(0)
    tl.fed(0, 1000)
    // velocidade 0,5: 1000 de entrada viram 2000 de saída, mas 200 ainda presos no Sonic
    val r = tl.produced(1600, 200.0, 0.5)
    assertArrayEquals(doubleArrayOf(0.0, 800.0), r, 1e-9)
    assertEquals(400.0, tl.srcAtOut(800.0), 1e-9)
    assertEquals(0.5, tl.speedAtOut(800.0), 0.0)
    // atraso estimado que "volta" não faz a posição andar para trás
    tl.fed(1000, 10)
    tl.produced(10, 500.0, 0.5)
    assertTrue(tl.inAtOut(1610.0) >= 800.0)
  }

  @Test fun timelineBatidasDoClique() {
    val tl = Timeline()
    tl.reset(0)
    tl.fed(0, 480)
    val r = tl.produced(480, 0.0, 1.0)
    val b = tl.beatsInBlock(0, 480, r[0], r[1], 50.0, 100.0)
    assertEquals(listOf(50L, 150L, 250L, 350L, 450L), b.map { it[0] })
    assertEquals(listOf(0L, 1L, 2L, 3L, 4L), b.map { it[1] })
    // velocidade 0,5: o mesmo trecho da música ocupa o dobro da saída
    val t2 = Timeline()
    t2.reset(0)
    t2.fed(0, 480)
    val r2 = t2.produced(960, 0.0, 0.5)
    assertEquals(listOf(100L, 300L, 500L, 700L, 900L), t2.beatsInBlock(0, 960, r2[0], r2[1], 50.0, 100.0).map { it[0] })
  }

  @Test fun timelinePoda() {
    val tl = Timeline()
    tl.reset(0)
    for (k in 0 until 100) {
      tl.fed(k * 480L, 480)
      tl.produced(480, 0.0, 1.0)
    }
    tl.prune(40000.0)
    assertEquals(45000.0, tl.srcAtOut(45000.0), 1e-9)
  }

  @Test fun registroDeAncoras() {
    val log = AnchorLog()
    for (k in 0 until 10) log.add(1000L * k, 48.0 * k, 1.0, AnchorLog.PRECISE)
    log.markJump()
    val a = log.since(5000)
    val ns = a[0] as DoubleArray
    assertEquals(5, ns.size)
    assertEquals(5000.0, ns[0], 0.0)
    assertEquals(AnchorLog.PRECISE or AnchorLog.JUMP, (a[3] as IntArray)[4])
    assertEquals(0, (log.since(10_000)[0] as DoubleArray).size)
  }

  @Test fun anelDeAncorasDaVolta() {
    val log = AnchorLog()
    val n = AnchorLog.CAP + 10
    for (k in 0 until n) log.add(k.toLong(), k.toDouble(), 1.0, 0)
    val a = log.since(0)
    val ns = a[0] as DoubleArray
    assertEquals(AnchorLog.CAP, ns.size)
    assertEquals(10.0, ns[0], 0.0)
    assertEquals((n - 1).toDouble(), ns.last(), 0.0)
    assertTrue(abs((log.since(n - 5L)[0] as DoubleArray).size - 5) == 0)
  }
}
