package expo.modules.katanaplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin

/** Vídeo + tomada (VideoSync) na JVM: ./gradlew :katana-player:testDebugUnitTest */
class VideoSyncTest {
  private val rate = 48000

  private class Rng(var x: Long) {
    fun next(): Double { x = (x * 6364136223846793005L + 1442695040888963407L); return ((x ushr 11).toDouble() / (1L shl 53)) }
  }

  /** "Guitarra": notas com ataque rápido, 3 harmônicos, decaimento de 0,3–1 s, intervalos de 120–700 ms. */
  private fun guitar(seconds: Double, seed: Long): FloatArray {
    val n = (seconds * rate).toInt()
    val x = FloatArray(n)
    val r = Rng(seed)
    var t = 0.2 * rate
    while (t < n) {
      val f = 82.0 * Math.pow(2.0, (r.next() * 24).toInt() / 12.0)
      val amp = 0.15 + 0.25 * r.next()
      val dec = (0.3 + 0.7 * r.next()) * rate
      val start = t.toInt()
      for (i in start until minOf(n, start + (4 * dec).toInt())) {
        val k = (i - start).toDouble()
        val env = amp * exp(-k / dec) * minOf(1.0, k / 48.0)
        x[i] += (env * (sin(2 * PI * f * k / rate) + 0.5 * sin(4 * PI * f * k / rate) + 0.25 * sin(6 * PI * f * k / rate))).toFloat()
      }
      t += (0.12 + 0.58 * r.next()) * rate
    }
    return x
  }

  /**
   * O que o microfone do celular ouve, no tempo do vídeo (0 = 1º quadro): a tomada começando em `dMs`,
   * passada por "sala" (passa-baixa, ecos de 7/19/31 ms, ganho 0,3) + ruído a −40 dB.
   */
  private fun micOf(take: FloatArray, dMs: Double, videoSeconds: Double, seed: Long): FloatArray {
    val n = (videoSeconds * rate).toInt()
    val m = FloatArray(n)
    val d = Math.round(dMs * rate / 1000).toInt()
    var lp = 0.0
    val r = Rng(seed)
    val echoes = intArrayOf(0, 7 * 48, 19 * 48, 31 * 48)
    val gains = doubleArrayOf(1.0, 0.5, 0.3, 0.2)
    for (i in 0 until n) {
      var s = 0.0
      for (e in echoes.indices) {
        val j = i - d - echoes[e]
        if (j in take.indices) s += gains[e] * take[j]
      }
      lp += 0.25 * (s - lp)
      m[i] = (0.3 * lp + 0.01 * (r.next() - 0.5)).toFloat()
    }
    return m
  }

  private fun lagOf(take: FloatArray, mic: FloatArray, micStartMs: Int, minMs: Int, maxMs: Int): VideoSync.Match =
    VideoSync.bestLag(VideoSync.onsets(mic), micStartMs, VideoSync.onsets(take), minMs, maxMs)

  @Test fun achaOAtrasoDoVideoPeloSom() {
    val take = guitar(30.0, 7)
    for (d in listOf(437.3, -623.6, 1500.0, 12.0)) {
      val mic = micOf(take, d, 32.0, 3)
      val m = lagOf(take, mic, 0, d.toInt() - 900, d.toInt() + 900)
      println("D = $d ms → ${"%.2f".format(m.lagMs)} ms, pico ${"%.3f".format(m.score)}, 2º ${"%.3f".format(m.second)}, conf ${"%.2f".format(m.confidence)}")
      // a sala soma uns ms de "atraso" (passa-baixa + ecos): para o vídeo (33 ms por quadro) sobra muito
      assertEquals("D = $d", d, m.lagMs, 3.0)
      assertTrue("confiança ${m.confidence}", m.confidence > 0.3)
    }
  }

  @Test fun somDoMicrofoneComecaDepoisDoVideo() {
    // faixa de áudio da câmera começando 40 ms depois do 1º quadro: o mic decodificado começa ali
    val take = guitar(20.0, 11)
    val full = micOf(take, 300.0, 22.0, 5)
    val mic = full.copyOfRange(40 * 48, full.size)
    val m = lagOf(take, mic, 40, -600, 1200)
    assertEquals(300.0, m.lagMs, 3.0)
  }

  @Test fun outraTomadaNaoCasa() {
    val take = guitar(30.0, 7)
    val other = micOf(guitar(30.0, 99), 200.0, 32.0, 3)
    val good = lagOf(take, micOf(take, 200.0, 32.0, 3), 0, -700, 1100)
    val bad = lagOf(take, other, 0, -700, 1100)
    println("outra tomada: conf ${"%.2f".format(bad.confidence)} (pico ${"%.3f".format(bad.score)}, 2º ${"%.3f".format(bad.second)}); certa: ${"%.2f".format(good.confidence)}")
    assertTrue(bad.confidence < 0.15)
    assertTrue(good.confidence > 3 * bad.confidence)
  }

  @Test fun planoDoMp4() {
    val key = LongArray(10) { it * 1_000_000L } // quadro-chave a cada 1 s
    // tomada começou 0,8 s depois do 1º quadro: vídeo desde 0, 0,8 s de silêncio antes do áudio
    var p = VideoSync.plan(800_000, key, 10_000_000, 5L * rate, rate)
    assertEquals(0L, p.videoStartUs); assertEquals(38_400L, p.audioPadFrames); assertEquals(0L, p.audioSkipFrames)
    assertEquals(5L * rate, p.audioFrames)
    // começou 2,5 s depois: corta o vídeo no quadro-chave de 2 s, 0,5 s de silêncio
    p = VideoSync.plan(2_500_000, key, 10_000_000, 5L * rate, rate)
    assertEquals(2_000_000L, p.videoStartUs); assertEquals(24_000L, p.audioPadFrames)
    // começou 0,6 s ANTES do vídeo: vídeo desde 0, corta 0,6 s do começo da tomada
    p = VideoSync.plan(-600_000, key, 10_000_000, 5L * rate, rate)
    assertEquals(0L, p.videoStartUs); assertEquals(0L, p.audioPadFrames); assertEquals(28_800L, p.audioSkipFrames)
    assertEquals(5L * rate - 28_800, p.audioFrames)
    // tomada mais longa que o vídeo: o áudio para no fim do vídeo
    p = VideoSync.plan(0, key, 3_000_000, 5L * rate, rate)
    assertEquals(3L * rate, p.audioFrames)
    // tomada que começa depois do fim do vídeo: nada de áudio
    p = VideoSync.plan(4_000_000, longArrayOf(0), 3_000_000, rate.toLong(), rate)
    assertEquals(0L, p.audioFrames)
    assertTrue(abs(p.videoStartUs) == 0L)
  }
}
