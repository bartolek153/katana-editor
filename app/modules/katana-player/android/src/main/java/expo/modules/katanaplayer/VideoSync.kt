package expo.modules.katanaplayer

import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Contas do vídeo da câmera junto com a tomada, sem nada de Android (testadas na JVM).
 *
 * Linha do tempo: "tempo do vídeo" = 0 no 1º quadro de vídeo do MP4 da câmera. `offsetUs` (D) = tempo do
 * vídeo em que acontece o quadro 0 da tomada (negativo = a tomada começou antes do vídeo).
 *
 * Alinhamento fino pelo som: o microfone do celular grava junto com o vídeo (o CameraX põe áudio e vídeo
 * na mesma base de tempo) e ouve a guitarra saindo do amp. A função de ataques (subida da energia em dB,
 * blocos de 1 ms) do microfone é comparada com a da tomada (processada e seca); o pico da correlação dá D
 * com ~1 ms de resolução. Funciona com timbres diferentes (sala, alto-falante × USB) porque só olha quando
 * as notas começam.
 */
object VideoSync {
  /** Bloco da função de ataques (quadros a 48 kHz) = 1 ms. */
  const val HOP = 48

  /**
   * Função de ataques de um sinal mono a 48 kHz: energia por bloco de 1 ms (janela de 4 ms), em dB, e a
   * subida (só positiva) em relação ao bloco de 3 ms antes. Sai normalizada (média 0, desvio 1).
   */
  fun onsets(x: FloatArray, n: Int = x.size): FloatArray {
    val blocks = n / HOP
    val e = DoubleArray(blocks)
    for (b in 0 until blocks) {
      var s = 0.0
      val a = max(0, (b - 3) * HOP)
      val z = min(n, (b + 1) * HOP)
      for (i in a until z) s += x[i].toDouble() * x[i]
      e[b] = 10 * ln(1e-10 + s / (z - a)) / ln(10.0)
    }
    val o = FloatArray(blocks)
    for (b in 3 until blocks) o[b] = max(0.0, e[b] - e[b - 3]).toFloat()
    normalize(o)
    return o
  }

  fun normalize(o: FloatArray) {
    if (o.isEmpty()) return
    var m = 0.0
    for (v in o) m += v
    m /= o.size
    var ss = 0.0
    for (v in o) ss += (v - m) * (v - m)
    val sd = sqrt(ss / o.size).takeIf { it > 1e-12 } ?: 1.0
    for (i in o.indices) o[i] = ((o[i] - m) / sd).toFloat()
  }

  class Match(val lagMs: Double, val score: Double, val second: Double, val overlapMs: Int) {
    /** Confiança 0–1: pico alto e bem acima do 2º melhor (fora de ±30 ms do pico). */
    val confidence: Double get() = if (score <= 0) 0.0 else (score.coerceAtMost(1.0) * (1 - (second / score).coerceIn(0.0, 1.0))).coerceIn(0.0, 1.0)
  }

  /**
   * Melhor deslocamento `lag` (blocos de 1 ms, de `minLag` a `maxLag`) com mic[k] ≈ ref[k − lag − micStartMs]:
   * ou seja, o bloco k do microfone (tempo do vídeo = micStartMs + k ms) casa com o bloco k + micStartMs − D
   * da tomada, D = lag. Correlação normalizada pela sobreposição; pico refinado por parábola.
   * Usa no máximo `maxMs` blocos da tomada (o começo basta).
   */
  fun bestLag(mic: FloatArray, micStartMs: Int, ref: FloatArray, minLag: Int, maxLag: Int, maxMs: Int = 60_000): Match {
    val nRef = min(ref.size, maxMs)
    val lags = maxLag - minLag + 1
    if (lags <= 0) return Match(0.0, 0.0, 0.0, 0)
    val score = DoubleArray(lags)
    var bestI = -1
    var best = Double.NEGATIVE_INFINITY
    var bestOverlap = 0
    for (li in 0 until lags) {
      val d = minLag + li
      // ref bloco j ↔ mic bloco k = j + d − micStartMs
      val off = d - micStartMs
      val j0 = max(0, -off)
      val j1 = min(nRef, mic.size - off)
      val len = j1 - j0
      if (len < 2000) { score[li] = 0.0; continue } // menos de 2 s em comum: não vale
      var s = 0.0
      for (j in j0 until j1) s += ref[j].toDouble() * mic[j + off]
      score[li] = s / len
      if (score[li] > best) { best = score[li]; bestI = li; bestOverlap = len }
    }
    if (bestI < 0) return Match(0.0, 0.0, 0.0, 0)
    var second = 0.0
    for (li in 0 until lags) if (kotlin.math.abs(li - bestI) > 30) second = max(second, score[li])
    var frac = 0.0
    if (bestI in 1 until lags - 1) {
      val a = score[bestI - 1]; val b = score[bestI]; val c = score[bestI + 1]
      val den = a - 2 * b + c
      if (den < 0) frac = (0.5 * (a - c) / den).coerceIn(-0.5, 0.5)
    }
    return Match(minLag + bestI + frac, best, second, bestOverlap)
  }

  /** Plano do MP4 final: onde o vídeo começa e como o áudio da tomada entra. */
  class Plan(
    /** Tempo do vídeo (µs) do 1º quadro copiado (um quadro-chave): vira o tempo 0 do MP4 final. */
    val videoStartUs: Long,
    /** Silêncio antes do áudio da tomada (quadros a `rate`). */
    val audioPadFrames: Long,
    /** Quadros do começo da tomada que ficam de fora (ela começou antes do vídeo). */
    val audioSkipFrames: Long,
    /** Quadros da tomada que entram (depois do skip), cortados no fim do vídeo. */
    val audioFrames: Long,
  )

  /**
   * `offsetUs` = D; `syncUs` = tempos dos quadros-chave do vídeo (crescentes, o 1º = 0); `videoEndUs` =
   * fim do vídeo; `audioTotal` = quadros da tomada a `rate`. O MP4 final começa no quadro-chave mais
   * tarde que não passe de max(D, 0) (copiar sem recodificar precisa começar num quadro-chave) e o áudio
   * entra no lugar certo com silêncio antes (se a tomada começou depois desse quadro) ou cortando o começo
   * da tomada (se começou antes do vídeo).
   */
  fun plan(offsetUs: Long, syncUs: LongArray, videoEndUs: Long, audioTotal: Long, rate: Int): Plan {
    val target = max(offsetUs, 0L)
    var start = 0L
    for (s in syncUs) if (s <= target) start = s else break
    val shiftUs = offsetUs - start // tempo do MP4 final em que a tomada começa
    val pad: Long
    val skip: Long
    if (shiftUs >= 0) {
      pad = shiftUs * rate / 1_000_000L
      skip = 0
    } else {
      pad = 0
      skip = min(audioTotal, -shiftUs * rate / 1_000_000L)
    }
    val room = (videoEndUs - start) * rate / 1_000_000L - pad // quadros de áudio que cabem no vídeo
    val frames = max(0L, min(audioTotal - skip, room))
    return Plan(start, pad, skip, frames)
  }
}
