package expo.modules.katanaplayer

import expo.modules.katanaplayer.sonic.Sonic
import java.nio.ShortBuffer
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.pow

/**
 * A música como o guitarrista ouviu, para o mix: lê a música decodificada (16 bits intercalado, 48 kHz) numa
 * posição da fonte (fracionária) e, com velocidade ≠ 1 ou tom ≠ 0, passa pelo mesmo Sonic do player
 * ([PlayerEngine]: blocos de 480 quadros, mesma velocidade, mesmo tom).
 *
 * **Alinhamento (atraso do Sonic).** O Sonic segura quadros dentro dele (entrada ainda não processada,
 * buffer do tom, saída não lida) e o WSOLA corta/repete períodos de pitch, então a saída não anda colada na
 * entrada. Ao vivo o player anota no relógio o quadro da fonte que está saindo pela estimativa
 * `fed − bufferedInputFrames()` a cada bloco ([Timeline.produced]); a tomada é alinhada a esse relógio. Aqui
 * a MESMA estimativa liga cada quadro de saída do Sonic a um quadro da fonte (marcadores por bloco,
 * interpolados); para a posição pedida acha o quadro de saída correspondente (inverso) e interpola a saída.
 * Assim a música entra no mix onde o relógio diz que ela tocou, e o erro que sobra é o do próprio WSOLA
 * (um ataque pode sair até ~meio período de pitch antes/depois, igual ao vivo). Medido nos testes
 * (`MusicRenderTest`): cliques sobre silêncio caem a < 2 ms do lugar com 0,8/1,25 e ±3 semitons.
 *
 * Uso: [read] com posições crescentes dentro de um trecho; uma posição que volta ou pula (loop, seek, ou
 * outro trecho) recomeça o Sonic com 100 ms de pré-rolagem (o Sonic precisa de ~1500 quadros para começar
 * a soltar saída). Mudança de velocidade na mesma posição só muda o Sonic (como o player).
 * Sem nada de Android (testado na JVM).
 */
class MusicRender(
  private val src: ShortBuffer,
  private val ch: Int,
  private val frames: Long,
  semis: Double,
) {
  companion object {
    const val BLOCK = PlayerEngine.BLOCK
    /** Quadros da fonte entregues antes do trecho (ver acima). */
    const val PREROLL = 4800
    /** Um pedido a até isto à frente do anterior continua o trecho (quadros da fonte). */
    const val MAX_STEP = 64.0
  }

  private val pitch = 2.0.pow(semis / 12.0)
  private val pitched = semis != 0.0

  // ---- estado do trecho com Sonic ----
  private var sonic: Sonic? = null
  private var speed = 1.0
  private var lastPos = Double.NEGATIVE_INFINITY
  private var feedPos = 0L // próximo quadro da fonte a entregar
  private var inCum = 0L // quadros entregues desde o começo do trecho
  private var feedStart = 0L
  private var shorts = ShortArray(BLOCK * ch)
  // saída do Sonic: out[k] = quadro de saída outBase + k
  private var out = FloatArray(1 shl 16)
  private var outBase = 0L
  private var outLen = 0 // quadros válidos em out
  private var rd = FloatArray(4096 * ch)
  // marcadores (quadro de saída, quadro da fonte), crescentes
  private var mOut = DoubleArray(256)
  private var mSrc = DoubleArray(256)
  private var mN = 0
  private var cursor = 0

  /** Quantas vezes o Sonic recomeçou (diagnóstico/testes). */
  var restarts = 0
    private set

  /**
   * Amostra da música na posição `pos` da fonte, andando a `speed`, em `dst[0..ch)` (float ±1). Fora da
   * música devolve silêncio e false.
   */
  fun read(pos: Double, speed: Double, dst: FloatArray): Boolean {
    val sp = if (speed > 0) speed else 1.0
    if (sp == 1.0 && !pitched) {
      sonic = null
      lastPos = Double.NEGATIVE_INFINITY
      return direct(pos, dst)
    }
    val s = sonic
    if (s == null || pos < lastPos - 1e-6 || pos > lastPos + MAX_STEP) restart(pos, sp)
    else if (sp != this.speed) {
      s.speed = sp.toFloat()
      this.speed = sp
    }
    lastPos = pos
    if (pos >= frames) { // passou do fim: silêncio (o player para no fim)
      for (c in 0 until ch) dst[c] = 0f
      return false
    }
    if (pos < 0) {
      for (c in 0 until ch) dst[c] = 0f
      // antes do começo: continua alimentando (zeros) para não perder o lugar
      discardBefore(floor(outAtSrc(pos)).toLong() - 4)
      return false
    }
    val o = outAtSrc(pos)
    val o0 = floor(o).toLong()
    ensureOut(o0 + 2)
    val a = (o - o0).toFloat()
    val k0 = ((o0 - outBase) * ch).toInt()
    if (k0 < 0) { // não deveria acontecer (posições crescentes)
      for (c in 0 until ch) dst[c] = out[c]
      return true
    }
    for (c in 0 until ch) {
      val x0 = out[k0 + c]
      val x1 = out[k0 + ch + c]
      dst[c] = x0 + (x1 - x0) * a
    }
    discardBefore(o0 - 4)
    return true
  }

  /** Velocidade 1, tom 0: interpolação linear da fonte, sem processamento (igual ao player). */
  private fun direct(pos: Double, dst: FloatArray): Boolean {
    val p0 = floor(pos).toLong()
    if (p0 < 0 || p0 + 1 >= frames) {
      for (c in 0 until ch) dst[c] = 0f
      return false
    }
    val a = (pos - p0).toFloat()
    val s0 = (p0 * ch).toInt()
    for (c in 0 until ch) {
      val x0 = src.get(s0 + c) / 32768f
      val x1 = src.get(s0 + ch + c) / 32768f
      dst[c] = x0 + (x1 - x0) * a
    }
    return true
  }

  private fun restart(pos: Double, sp: Double) {
    restarts++
    val s = Sonic(PlayerEngine.RATE, ch)
    s.speed = sp.toFloat()
    s.pitch = pitch.toFloat()
    sonic = s
    speed = sp
    feedStart = floor(pos).toLong() - PREROLL
    feedPos = feedStart
    inCum = 0
    outBase = 0
    outLen = 0
    mN = 0
    cursor = 0
    addMarker(0.0, feedStart.toDouble())
  }

  private fun addMarker(o: Double, s: Double) {
    if (mN == mOut.size) {
      // tira os que já ficaram para trás do cursor
      val drop = max(0, cursor - 1)
      if (drop > 0) {
        System.arraycopy(mOut, drop, mOut, 0, mN - drop)
        System.arraycopy(mSrc, drop, mSrc, 0, mN - drop)
        mN -= drop
        cursor -= drop
      }
      if (mN == mOut.size) {
        mOut = mOut.copyOf(mN * 2)
        mSrc = mSrc.copyOf(mN * 2)
      }
    }
    mOut[mN] = o
    mSrc[mN] = s
    mN++
  }

  /** Entrega um bloco da fonte ao Sonic (zeros fora da música) e guarda a saída e o marcador. */
  private fun feedBlock() {
    val s = sonic!!
    val n = BLOCK
    for (i in 0 until n) {
      val f = feedPos + i
      val b = i * ch
      if (f < 0 || f >= frames) for (c in 0 until ch) shorts[b + c] = 0
      else {
        val k = (f * ch).toInt()
        for (c in 0 until ch) shorts[b + c] = src.get(k + c)
      }
    }
    s.writeShortToStream(shorts, n)
    feedPos += n
    inCum += n
    val m = s.samplesAvailable()
    if (m > 0) {
      val need = (outLen + m) * ch
      if (out.size < need) out = out.copyOf(max(need, out.size * 2))
      if (rd.size < m * ch) rd = FloatArray(m * ch * 2)
      s.readFloatFromStream(rd, m)
      System.arraycopy(rd, 0, out, outLen * ch, m * ch)
      outLen += m
    }
    // mesma conta do player (Timeline.produced): entrada já "saída" = entregue − presa no Sonic
    val prevSrc = mSrc[mN - 1]
    val srcNow = max(prevSrc, feedStart + (inCum - s.bufferedInputFrames().toDouble()).coerceAtLeast(0.0))
    addMarker((outBase + outLen).toDouble(), srcNow)
  }

  /** Quadro de saída (fracionário) em que sai o quadro `pos` da fonte. */
  private fun outAtSrc(pos: Double): Double {
    while (mSrc[mN - 1] < pos + 1) feedBlock()
    // o pedido só anda para a frente: procura a partir do cursor
    if (cursor >= mN) cursor = mN - 1
    while (cursor > 0 && mSrc[cursor] > pos) cursor--
    while (cursor + 1 < mN && mSrc[cursor + 1] <= pos) cursor++
    val a = cursor
    val b = minOf(cursor + 1, mN - 1)
    val sa = mSrc[a]
    val sb = mSrc[b]
    if (b == a || sb <= sa) return mOut[b]
    return mOut[a] + (pos - sa) * (mOut[b] - mOut[a]) / (sb - sa)
  }

  private fun ensureOut(o: Long) {
    while (outBase + outLen <= o) feedBlock()
  }

  /** Esquece a saída antes do quadro `o` (quando já sobra bastante). */
  private fun discardBefore(o: Long) {
    val drop = (o - outBase).toInt()
    if (drop < 1 shl 15) return
    System.arraycopy(out, drop * ch, out, 0, (outLen - drop) * ch)
    outLen -= drop
    outBase += drop
  }
}
