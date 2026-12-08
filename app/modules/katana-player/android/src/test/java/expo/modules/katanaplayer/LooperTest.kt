package expo.modules.katanaplayer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin

/** Looper: mixer de camadas, recorte de uma volta da tomada e exportação. ./gradlew :katana-player:testDebugUnitTest */
class LooperTest {
  private val rate = PlayerEngine.RATE

  /** Seno estéreo (esq = dir) com `cycles` ciclos inteiros em `frames` quadros: loop perfeito. */
  private fun loopSine(frames: Int, cycles: Int, amp: Float = 0.5f): FloatArray {
    val a = FloatArray(frames * 2)
    for (i in 0 until frames) {
      val v = (amp * sin(2 * PI * cycles * i / frames)).toFloat()
      a[2 * i] = v; a[2 * i + 1] = v
    }
    return a
  }

  private fun constant(frames: Int, v: Float) = FloatArray(frames * 2) { v }

  private fun renderAll(m: LayerMixer, from: Long, frames: Int, block: Int = 480): FloatArray {
    val out = FloatArray(frames * 2)
    val tmp = FloatArray(block * 2)
    var done = 0
    while (done < frames) {
      val n = minOf(block, frames - done)
      m.render(from + done, n, tmp)
      System.arraycopy(tmp, 0, out, done * 2, n * 2)
      done += n
    }
    return out
  }

  private fun maxStep(y: FloatArray, from: Int = 1, to: Int = y.size / 2): Float {
    var mx = 0f
    for (i in maxOf(1, from) until to) mx = maxOf(mx, abs(y[2 * i] - y[2 * i - 2]))
    return mx
  }

  @Test fun somaComGanhosEMudo() {
    val len = 4800
    val m = LayerMixer(len)
    m.add("a", FloatBuffer.wrap(constant(len, 0.25f)), 1f)
    m.add("b", FloatBuffer.wrap(constant(len, 0.5f)), 0.5f)
    // depois da rampa de entrada: 0,25 + 0,5 × 0,5
    val y = renderAll(m, 0, 2000)
    assertEquals(0.5f, y[2 * 1999], 1e-5f)
    assertEquals(0.5f, y[2 * 1999 + 1], 1e-5f)
    // mudo em "b" (ganho 0): sai em rampa, sem degrau
    m.setGain("b", 0f)
    val z = renderAll(m, 2000, 2000)
    assertEquals(0.25f, z[2 * 1999], 1e-5f)
    assertTrue("degrau no mudo: ${maxStep(z)}", maxStep(z) <= 0.5f / LayerMixer.RAMP + 1e-6f)
    // desfazer "a": sai em rampa e some da lista
    m.remove("a")
    val w = renderAll(m, 4000, 2000)
    assertEquals(0f, w[2 * 1999], 0f)
    assertEquals(listOf("b"), m.ids) // "b" está muda, não saiu
  }

  @Test fun emendaDoLoopSemClique() {
    val len = 48000 / 10 // 100 ms
    val m = LayerMixer(len)
    m.add("s", FloatBuffer.wrap(loopSine(len, 22)), 1f)
    // passa pela volta várias vezes, em blocos que não casam com o tamanho do loop
    val y = renderAll(m, 0, len * 5, block = 333)
    val step = maxStep(y, from = LayerMixer.RAMP + 1)
    // seno de 220 Hz e 0,5 de amplitude: maior passo natural = 0,5 × 2π × 220 / 48000 ≈ 0,0144
    assertTrue("salto na emenda: $step", step < 0.015f)
    // posição: o quadro k do loop sai no quadro k + j·len da reprodução
    val s = loopSine(len, 22)
    for (k in listOf(0, 1, 100, len - 1)) assertEquals(s[2 * k], y[2 * (k + 3 * len)], 1e-6f)
  }

  @Test fun camadaNovaEntraOndeOCursorEsta() {
    val len = 9600
    val m = LayerMixer(len)
    val layer = FloatArray(len * 2) { i -> (i / 2) / len.toFloat() } // rampa: valor = posição/len
    renderAll(m, 0, 3000)
    m.add("n", FloatBuffer.wrap(layer), 1f)
    val pos = 3000L + 7 * len // o cursor já deu voltas
    val y = renderAll(m, pos, 2000)
    // entra em rampa a partir do 1º quadro renderizado; o conteúdo é o do loop na posição do cursor
    assertTrue(abs(y[0]) < 0.01f)
    val k = LayerMixer.RAMP + 10
    assertEquals(((pos + k) % len) / len.toFloat(), y[2 * k], 1e-5f)
    assertTrue("degrau na entrada: ${maxStep(y)}", maxStep(y) < 0.002f)
  }

  // ---------------- recorte ----------------

  private fun tmpDir(): File = File(System.getProperty("java.io.tmpdir"), "looper_test_${System.nanoTime()}").apply { mkdirs() }

  private fun readFloatWav(f: File): FloatArray {
    val w = Mix.TakeWav(f)
    return FloatArray((w.frames * w.channels).toInt()) { w.samples.get(it) }
  }

  @Test fun recortaUmaVoltaComDerivaEEmenda() {
    val dir = tmpDir()
    // tomada: seno de 200 Hz contínuo, 3 s; a volta começa no quadro 30 000,4 e a tomada anda 10 ppm mais rápido
    val takeFrames = 3 * rate
    val f0 = 200.0
    val take = FloatArray(takeFrames * 2)
    for (i in 0 until takeFrames) {
      val v = (0.5 * sin(2 * PI * f0 * i / rate)).toFloat()
      take[2 * i] = v; take[2 * i + 1] = v
    }
    val takeFile = File(dir, "rec.wav")
    LoopFiles.writeFloatWav(takeFile, take, takeFrames, 2)
    val len = rate // 1 s
    val i0 = 30000.4
    val slope = 1.00001
    val map = doubleArrayOf(0.0, i0, len.toDouble(), i0 + len * slope)
    val out = File(dir, "layer.wav")
    val r = LoopFiles.cut(Mix.TakeWav(takeFile), map, len, Double.MAX_VALUE, 240, out)
    assertEquals(len, r.frames)
    assertEquals(len, r.validFrames)
    assertTrue(r.seam)
    val y = readFloatWav(out)
    // fora da emenda: amostra da tomada no quadro fracionário (Hermite, erro < 1e-4 a 200 Hz)
    var err = 0.0
    for (p in 0 until len - 240) {
      val ideal = 0.5 * sin(2 * PI * f0 * (i0 + p * slope) / rate)
      err = maxOf(err, abs(y[2 * p] - ideal))
    }
    assertTrue("erro do recorte: $err", err < 1e-4)
    // emenda: o fim da camada vira o que tocava logo antes do começo da volta → continua no quadro 0
    val last = y[2 * (len - 1)]
    val before = 0.5 * sin(2 * PI * f0 * (i0 - slope) / rate)
    assertEquals(before, last.toDouble(), 2e-3)
    val jump = abs(y[0] - last)
    assertTrue("salto na emenda: $jump", jump < 0.5 * 2 * PI * f0 / rate + 1e-3)
    dir.deleteRecursively()
  }

  @Test fun pararNoMeioEGravacaoEmAndamento() {
    val dir = tmpDir()
    val takeFrames = rate
    val take = constant(takeFrames, 0.3f)
    val takeFile = File(dir, "rec.wav")
    LoopFiles.writeFloatWav(takeFile, take, takeFrames, 2)
    // simula gravação em andamento: cabeçalho diz 1000 quadros, arquivo tem todos
    RandomAccessFile(takeFile, "rw").use { raf ->
      raf.seek(40)
      raf.write(ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(1000 * 8).array())
    }
    assertEquals(1000L, Mix.TakeWav(takeFile).frames)
    val grow = Mix.TakeWav(takeFile, growing = true, maxFrames = 40000)
    assertEquals(40000L, grow.frames)
    val len = 24000
    val out = File(dir, "layer.wav")
    // Parar no quadro 10 000 da tomada (= posição 9 000 do loop)
    val r = LoopFiles.cut(grow, doubleArrayOf(0.0, 1000.0, len.toDouble(), 1000.0 + len), len, 10000.0, 240, out)
    assertTrue(!r.seam)
    val y = readFloatWav(out)
    assertEquals(0.3f, y[2 * 5000], 1e-6f)
    assertEquals(0f, y[2 * 9100], 0f)
    assertTrue("sem rampa de saída", abs(y[2 * 8999]) < 0.01f)
    // começo sem pré-rolagem válida... aqui existe (tomada desde 0), mas o fim é mudo: rampa de entrada
    assertTrue(abs(y[0]) < 0.01f)
    // trecho sem dado no mapa fica mudo; antes do começo da tomada (quadro negativo) também
    val r3 = LoopFiles.cut(grow, doubleArrayOf(0.0, -100.0, len.toDouble(), len - 100.0), len, Double.MAX_VALUE, 240, out)
    assertEquals(len - 100, r3.validFrames)
    val r2 = LoopFiles.cut(grow, doubleArrayOf(0.0, LoopFiles.NO_DATA, 12000.0, 2000.0, len.toDouble(), 2000.0 + 12000), len, Double.MAX_VALUE, 240, out)
    val z = readFloatWav(out)
    assertEquals(0f, z[2 * 6000], 0f)
    assertEquals(0.3f, z[2 * 18000], 1e-6f)
    assertEquals(12000, r2.validFrames)
    dir.deleteRecursively()
  }

  @Test fun exportaRepetidoENormaliza() {
    val dir = tmpDir()
    val len = 4800
    val a = File(dir, "a.wav").also { LoopFiles.writeFloatWav(it, constant(len, 0.6f), len, 2) }
    val b = File(dir, "b.wav").also { LoopFiles.writeFloatWav(it, constant(len, 0.6f), len, 2) }
    val out = File(dir, "mix.wav")
    val r = LoopFiles.export(listOf(a, b), floatArrayOf(1f, 1f), len, 3, out, 0.0)
    assertEquals(3L * len, r.frames)
    assertEquals(1.2f, r.peak, 1e-5f)
    assertEquals(0L, r.clipped)
    val w = Wav16(out)
    assertEquals(3L * len, w.frames)
    val v = w.samples.get(2 * len + 100) / 32768f
    assertEquals(0.977f, v, 0.002f)
    // mudo: só "a", sem normalizar
    LoopFiles.export(listOf(a, b), floatArrayOf(1f, 0f), len, 1, out, 0.0)
    assertEquals(0.6f, Wav16(out).samples.get(200) / 32768f, 0.002f)
    dir.deleteRecursively()
  }
}
