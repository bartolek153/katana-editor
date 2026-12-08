package expo.modules.katanaplayer

import java.nio.FloatBuffer

/**
 * Mixer do looper: N camadas do mesmo tamanho (`length` quadros, float estéreo intercalado), cada uma com
 * o seu ganho, somadas na hora em loop sem emenda (a posição dá a volta no fim). Sem nada de Android
 * (testado na JVM).
 *
 * Threads: `add`/`remove`/`setGain`/`clear` vêm de qualquer thread (JS); `render` só da thread de áudio.
 * A lista de camadas é trocada inteira (cópia ao escrever), então o render nunca vê uma lista pela metade.
 * Toda mudança de ganho (inclusive entrar e sair) é uma rampa de [RAMP] quadros: camada nova entra
 * audível a partir de onde o cursor estiver, sem estalo; desfazer/mudo saem em rampa e só depois somem.
 */
class LayerMixer(val length: Int) {
  companion object {
    const val RAMP = 480 // 10 ms
  }

  class Layer(val id: String, val data: FloatBuffer, gain: Float) {
    @Volatile var target = gain
    /** Ganho atual (só a thread de áudio mexe). Começa em 0: entra em rampa. */
    var cur = 0f
    @Volatile var removing = false
  }

  private val lock = Any()
  @Volatile private var layers: Array<Layer> = emptyArray()

  init {
    require(length > 0) { "loop vazio" }
  }

  val ids: List<String> get() = layers.filter { !it.removing }.map { it.id }

  /** Põe uma camada (FloatBuffer estéreo de `length` quadros). Mesmo id: a antiga sai em rampa. */
  fun add(id: String, data: FloatBuffer, gain: Float) {
    require(data.limit() >= length * 2) { "camada com ${data.limit() / 2} quadros (loop de $length)" }
    synchronized(lock) {
      for (l in layers) if (l.id == id) { l.removing = true; l.target = 0f }
      layers = layers + Layer(id, data, gain.coerceIn(0f, 4f))
    }
  }

  fun setGain(id: String, gain: Float) {
    for (l in layers) if (l.id == id && !l.removing) l.target = gain.coerceIn(0f, 4f)
  }

  /** Tira a camada (sai em rampa; some da lista quando o ganho chega a 0). */
  fun remove(id: String) {
    for (l in layers) if (l.id == id) { l.removing = true; l.target = 0f }
  }

  fun clear() {
    for (l in layers) { l.removing = true; l.target = 0f }
  }

  /**
   * Soma `n` quadros a partir da posição `pos` (dá a volta no fim do loop) em `out` (estéreo intercalado,
   * sobrescreve). Só a thread de áudio.
   */
  fun render(pos: Long, n: Int, out: FloatArray) {
    java.util.Arrays.fill(out, 0, n * 2, 0f)
    val ls = layers
    var gone = false
    val step = 1f / RAMP
    for (l in ls) {
      var g = l.cur
      val t = l.target
      if (g == 0f && t == 0f) {
        if (l.removing) gone = true
        continue
      }
      val d = l.data
      var p = Math.floorMod(pos, length.toLong()).toInt()
      for (i in 0 until n) {
        if (g != t) {
          val diff = t - g
          g = if (diff > step) g + step else if (diff < -step) g - step else t
        }
        out[2 * i] += g * d.get(2 * p)
        out[2 * i + 1] += g * d.get(2 * p + 1)
        if (++p == length) p = 0
      }
      l.cur = g
      if (g == 0f && l.removing) gone = true
    }
    if (gone) synchronized(lock) { layers = layers.filter { !(it.removing && it.cur == 0f) }.toTypedArray() }
  }
}
