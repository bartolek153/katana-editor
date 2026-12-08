package expo.modules.katanaplayer

import expo.modules.katanaplayer.sonic.Sonic
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin

/**
 * Mix com velocidade/tom (Mix.run + MusicRender) na JVM: ./gradlew :katana-player:testDebugUnitTest
 *
 * Música de teste: um clique a cada 250 ms (pulso seco de 1 ms ou o bip do clique do player), com ou sem
 * fundo tonal. O mesmo detector acha o clique na fonte, no mix e na saída simulada do player.
 */
class MusicRenderTest {
  private val rate = PlayerEngine.RATE
  private val beat = 12000 // 250 ms

  /**
   * Música estéreo 16 bits: um clique a cada `beat` quadros a partir de `beat` + fundo tonal (linha de baixo)
   * de amplitude `bg`. `pulse` = pulso de 1 ms (ataque seco, tipo baqueta: o lugar é o pico); senão o bip do
   * player (1760 Hz, 10 ms; o lugar é onde passa da metade do pico).
   */
  private fun song(frames: Int, bg: Double, pulse: Boolean): ShortArray {
    val x = ShortArray(frames * 2)
    // fundo = "baixo": nota nova a cada 0,6 s (E1–A2, sorteio fixo), com harmônicos; fase contínua
    val notes = intArrayOf(28, 33, 40, 31, 36, 45, 38, 29, 43, 35, 41, 30, 34, 39, 44, 32)
    var ph = 0.0
    for (i in 0 until frames) {
      val f0 = 440.0 * 2.0.pow((notes[(i / (0.6 * rate)).toInt() % notes.size] - 69) / 12.0)
      ph += 2 * PI * f0 / rate
      var v = bg * (0.6 * sin(ph) + 0.3 * sin(2 * ph) + 0.1 * sin(5 * ph))
      val k = i % beat
      if (i >= beat && pulse && k < 48) v += 0.9 * (0.5 - 0.5 * cos(2 * PI * k / 48))
      if (i >= beat && !pulse && k < 960) v += 0.7 * sin(2 * PI * 1760 * k / rate) * exp(-k / (0.010 * rate)) * minOf(1.0, k / 24.0)
      val s = (v * 32767).toInt().coerceIn(-32768, 32767).toShort()
      x[2 * i] = s; x[2 * i + 1] = s
    }
    return x
  }

  private fun writeSong(f: File, x: ShortArray) {
    val w = Wav16Writer(f, rate, 2)
    w.write(FloatArray(x.size) { x[it] / 32767f }, x.size / 2)
    w.close()
  }

  /** Tomada muda (WAV float 32 estéreo): o mix fica só com a música. */
  private fun writeSilentTake(f: File, frames: Int) {
    val data = frames.toLong() * 2 * 4
    val b = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    b.put("RIFF".toByteArray()).putInt((36 + data).toInt()).put("WAVE".toByteArray())
    b.put("fmt ".toByteArray()).putInt(16).putShort(3).putShort(2).putInt(rate).putInt(rate * 8).putShort(8).putShort(32)
    b.put("data".toByteArray()).putInt(data.toInt())
    FileOutputStream(f).use { o ->
      o.write(b.array())
      o.write(ByteArray(data.toInt()))
    }
  }

  /** Canal esquerdo de um WAV 16 bits, em float. */
  private fun left(f: File): FloatArray {
    val w = Wav16(f)
    return FloatArray(w.frames.toInt()) { w.samples.get(it * w.channels) / 32768f }
  }

  /** Lugar do clique em `y` (quadros), procurando perto da posição esperada (±40 ms). */
  private fun onsetNear(y: FloatArray, expect: Double, pulse: Boolean): Double? {
    val a = maxOf(0, expect.toInt() - 1920)
    val b = minOf(y.size, expect.toInt() + 1920)
    if (b - a < 100) return null
    var peak = 0f
    for (i in a until b) peak = maxOf(peak, abs(y[i]))
    if (peak < 0.05f) return null
    if (pulse) for (i in a until b) if (abs(y[i]) == peak) return i.toDouble()
    for (i in a until b) if (abs(y[i]) > peak * 0.5f) return i.toDouble()
    return null
  }

  private fun sourceOnsets(x: ShortArray, pulse: Boolean): List<Double> {
    val y = FloatArray(x.size / 2) { x[2 * it] / 32768f }
    val out = ArrayList<Double>()
    var c = beat
    while (c < y.size - beat) {
      onsetNear(y, c + 480.0, pulse)?.let { out.add(it) }
      c += beat
    }
    return out
  }

  private fun tmp(name: String) = File.createTempFile("mrt-", name).also { it.deleteOnExit() }

  private fun stats(e: List<Double>): String {
    val s = e.map { abs(it) }.sorted()
    return "${e.size} cliques, erro médio ${"%.2f".format(e.average())} ms, mediana |${"%.2f".format(s[s.size / 2])}|, máx |${"%.2f".format(s.last())}| ms"
  }

  /**
   * Tomada de 12 s ouvindo a música desde 1,0 s a `speed` (com 80 ppm de deriva entre os relógios), loop
   * aos 6 s de volta para o quadro 2,5 s da música (o mix recomeça o Sonic). O clique da fonte no quadro c
   * deve cair no quadro da tomada em que o mapa diz que c tocou.
   */
  private fun clickErrorsMs(speed: Double, semis: Double, bg: Double, pulse: Boolean = true): List<Double> {
    val x = song(rate * 20, bg, pulse)
    val songF = tmp("song.wav").also { writeSong(it, x) }
    val frames = rate * 12
    val takeF = tmp("take.wav").also { writeSilentTake(it, frames) }
    val outF = tmp("mix.wav")
    val slope = speed * (1 + 80e-6)
    val m0 = rate * 1.0
    val t1 = rate * 6.0
    val mA = rate * 2.5
    // pontos: trecho 1 [0, t1 − 240], salto, trecho 2 [t1, fim] (como o takeMap: o salto fica entre amostras)
    val map = doubleArrayOf(0.0, m0, t1 - 240, m0 + (t1 - 240) * slope, t1, mA, frames.toDouble(), mA + (frames - t1) * slope)
    val r = Mix.run(takeF, songF, map, outF, 0f, 1f, { false }, DoubleArray(4) { speed }, semis)
    assertTrue("música em quase toda a tomada", r.musicFrames > frames * 0.99)
    val y = left(outF)
    val errs = ArrayList<Double>()
    for (c in sourceOnsets(x, pulse)) {
      // ocorrências do clique c na tomada (antes e depois do loop)
      val cands = ArrayList<Double>()
      val i1 = (c - m0) / slope
      if (i1 in 2000.0..(t1 - 240 - 2000)) cands.add(i1)
      val i2 = t1 + (c - mA) / slope
      if (i2 in (t1 + 2000)..(frames - 2000.0)) cands.add(i2)
      for (want in cands) {
        val got = onsetNear(y, want, pulse) ?: continue
        errs.add((got - want) * 1000.0 / rate)
      }
    }
    println("vel $speed tom $semis fundo $bg ${if (pulse) "pulso" else "bip"}: ${stats(errs)}")
    return errs
  }

  /** Atraso interno do Sonic em regime (quadros de entrada presos nele, em ms), que o mix desconta. */
  private fun sonicLatencyMs(speed: Double, semis: Double): Double {
    val s = Sonic(rate, 2)
    s.speed = speed.toFloat()
    s.pitch = 2.0.pow(semis / 12).toFloat()
    val x = song(rate * 3, 0.2, false)
    val buf = FloatArray(rate * 4)
    var sum = 0.0
    var n = 0
    for (b in 0 until x.size / 2 / 480) {
      s.writeShortToStream(x.copyOfRange(b * 960, b * 960 + 960), 480)
      s.readFloatFromStream(buf, s.samplesAvailable())
      if (b >= 50) { sum += s.bufferedInputFrames(); n++ }
    }
    return sum / n * 1000 / rate
  }

  /**
   * Clique seco (pulso de 1 ms) sobre silêncio. O Sonic segura ~20–40 ms de música (impresso): sem descontar
   * isso a música entraria atrasada no mix. Descontado, o clique cai em média a < 0,6 ms do lugar e quase
   * todos a < 2 ms; o pior fica em ~3 ms porque no silêncio o WSOLA corta/repete pedaços de 2,5 ms (o
   * período mínimo do Sonic) e o clique anda junto — igual ao que tocou no fone.
   */
  @Test fun cliqueCaiNoLugarComVelocidadeETom() {
    val cases = listOf(0.8 to 0.0, 1.25 to 0.0, 1.0 to 3.0, 1.0 to -3.0, 0.8 to 3.0, 1.25 to -3.0)
    val all = cases.map { (sp, st) -> Triple(sp, st, clickErrorsMs(sp, st, 0.0)) }
    for ((sp, st, e) in all) {
      println("  atraso interno do Sonic (vel $sp tom $st): ${"%.1f".format(sonicLatencyMs(sp, st))} ms")
      assertTrue("vel $sp tom $st: poucos cliques (${e.size})", e.size >= 30)
      assertTrue("vel $sp tom $st: erro médio ${e.average()} ms", abs(e.average()) < 0.75)
      val under2 = e.count { abs(it) < 2.0 }.toDouble() / e.size
      assertTrue("vel $sp tom $st: só ${"%.0f".format(under2 * 100)} % a < 2 ms", under2 >= 0.8)
      for (v in e) assertTrue("vel $sp tom $st: clique a $v ms do lugar", abs(v) < 3.2)
    }
  }

  /** Bip do player sobre silêncio (o lugar médio também fica) e pulso sobre fundo tonal (só mostra). */
  @Test fun bipEFundoTonal() {
    for ((sp, st) in listOf(0.8 to 0.0, 1.25 to 0.0, 1.0 to 3.0, 1.0 to -3.0)) {
      val bip = clickErrorsMs(sp, st, 0.0, false)
      assertTrue("bip vel $sp tom $st: erro médio ${bip.average()}", abs(bip.average()) < 1.0)
      clickErrorsMs(sp, st, 0.2, true)
    }
  }

  @Test fun velocidade1Tom0ContinuaSemProcessamento() {
    val e = clickErrorsMs(1.0, 0.0, 0.0)
    assertTrue(e.size >= 40)
    for (v in e) assertTrue("clique a $v ms", abs(v) < 0.1)
  }

  /**
   * Com fundo tonal o WSOLA do Sonic move cada ataque até ~um período de pitch (baixo de 41–110 Hz: 9–24 ms), ao vivo
   * e no mix, e não dá para repetir os mesmos cortes (o Sonic do player começou noutro ponto). O que importa
   * é cair onde o guitarrista ouviu: simula o player (Sonic começando noutro ponto da música, mesma conta do
   * Timeline, relógio = reta pelas âncoras como o clockFit) e compara o lugar de cada clique no mix com o
   * lugar em que ele saiu no "fone". Devolve (diferença média sem os 5 % de cada ponta, 90º percentil da
   * diferença) em ms: o detector às vezes erra um bip que o WSOLA desfigurou (pega o baixo no começo da janela).
   */
  private fun liveVsMix(speed: Double, semis: Double): Pair<Double, Double> {
    val x = song((rate * (2 + 18 * speed)).toInt(), 0.2, false)
    // ---- ao vivo: play no quadro 0,37 s, blocos de 480 como o PlayerEngine ----
    val s = Sonic(rate, 2)
    s.speed = speed.toFloat()
    s.pitch = 2.0.pow(semis / 12).toFloat()
    val tl = Timeline()
    val start = (0.37 * rate).toLong()
    tl.reset(start)
    val heard = ArrayList<Float>()
    val buf = FloatArray(rate * 4)
    var pos = start
    val anchorsOut = ArrayList<Double>()
    val anchorsSrc = ArrayList<Double>()
    while (pos + 480 <= x.size / 2) {
      s.writeShortToStream(x.copyOfRange((pos * 2).toInt(), ((pos + 480) * 2).toInt()), 480)
      tl.fed(pos, 480)
      pos += 480
      val m = s.samplesAvailable()
      s.readFloatFromStream(buf, m)
      for (i in 0 until m) heard.add(buf[2 * i])
      tl.produced(m, s.bufferedInputFrames().toDouble(), speed)
      // âncora (~30 Hz) do quadro "saindo agora"
      val o = heard.size.toDouble()
      if (anchorsOut.isEmpty() || o - anchorsOut.last() >= 1600) {
        anchorsOut.add(o); anchorsSrc.add(tl.srcAtOut(o))
      }
    }
    // ---- tomada: começa no quadro de saída 1,5 s, dura 16 s; relógio = reta pelas âncoras (mínimos quadrados) ----
    val off = (1.5 * rate).toInt()
    val frames = 16 * rate
    val sel = anchorsOut.indices.filter { anchorsOut[it] >= off - rate && anchorsOut[it] <= off + frames + rate }
    val mx = sel.map { anchorsOut[it] }.average()
    val my = sel.map { anchorsSrc[it] }.average()
    var sxy = 0.0; var sxx = 0.0
    for (k in sel) { sxy += (anchorsOut[k] - mx) * (anchorsSrc[k] - my); sxx += (anchorsOut[k] - mx).pow(2) }
    val b = sxy / sxx
    val fAt = { o: Double -> my + b * (o - mx) }
    val map = doubleArrayOf(0.0, fAt(off.toDouble()), frames.toDouble(), fAt((off + frames).toDouble()))
    val songF = tmp("song.wav").also { writeSong(it, x) }
    val takeF = tmp("take.wav").also { writeSilentTake(it, frames) }
    val outF = tmp("mix.wav")
    Mix.run(takeF, songF, map, outF, 0f, 1f, { false }, DoubleArray(2) { speed }, semis)
    val y = left(outF)
    val h = FloatArray(frames) { heard[off + it] }
    val d = ArrayList<Double>() // mix × fone
    val ideal = ArrayList<Double>() // fone × relógio (onde o mapa diz que o clique tocou)
    for (c in sourceOnsets(x, false)) {
      val want = (c - map[1]) / ((map[3] - map[1]) / frames)
      if (want < 2000 || want > frames - 2000) continue
      val a = onsetNear(h, want, false) ?: continue
      ideal.add((a - want) * 1000.0 / rate)
      val g = onsetNear(y, a, false) ?: continue
      d.add((g - a) * 1000.0 / rate)
    }
    println("ao vivo × mix, vel $speed tom $semis: ${stats(d)}   (fone × relógio: ${stats(ideal)})")
    assertTrue(d.size >= 30)
    val sorted = d.sorted()
    val cut = sorted.size / 20
    val trimmed = sorted.subList(cut, sorted.size - cut).average()
    val p90 = d.map { abs(it) }.sorted()[(d.size * 9) / 10]
    return trimmed to p90
  }

  @Test fun mixCaiOndeOGuitarristaOuviu() {
    val cases = listOf(0.8 to 0.0, 1.25 to 0.0, 1.0 to 3.0, 1.0 to -3.0, 0.5 to 0.0, 1.5 to -6.0)
    val all = cases.map { (sp, st) -> Triple(sp, st, liveVsMix(sp, st)) }
    for ((sp, st, r) in all) {
      val (mean, p90) = r
      assertTrue("vel $sp tom $st: o mix fica ${"%.2f".format(mean)} ms fora, em média, do que tocou", abs(mean) < 2.0)
      // ~um período de pitch do fundo: cada lado corta num lugar diferente
      assertTrue("vel $sp tom $st: 10 % dos cliques a mais de $p90 ms", p90 < 12.0)
    }
  }

  @Test fun renderRecomecaSoNoSaltoEMudaVelocidadeSemRecomecar() {
    val x = song(rate * 4, 0.1, false)
    val r = MusicRender(java.nio.ShortBuffer.wrap(x), 2, (x.size / 2).toLong(), 2.0)
    val d = FloatArray(2)
    var p = 1000.0
    repeat(rate) { r.read(p, 0.8, d); p += 0.8 }
    assertEquals(1, r.restarts)
    repeat(rate / 2) { r.read(p, 1.2, d); p += 1.2 } // mudou a velocidade, mesma posição: continua
    assertEquals(1, r.restarts)
    p = 500.0 // salto para trás (loop)
    repeat(1000) { r.read(p, 1.2, d); p += 1.2 }
    assertEquals(2, r.restarts)
    // velocidade 1 e tom 0 não usa o Sonic
    val direct = MusicRender(java.nio.ShortBuffer.wrap(x), 2, (x.size / 2).toLong(), 0.0)
    repeat(1000) { direct.read(1000.0 + it, 1.0, d) }
    assertEquals(0, direct.restarts)
  }
}
