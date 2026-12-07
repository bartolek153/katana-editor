/* Sinais sintéticos de guitarra para os testes do afinador (só no host). */
#ifndef KATANA_TUNER_SYNTH_H
#define KATANA_TUNER_SYNTH_H

#include <math.h>
#include <stdint.h>

typedef struct {
    double f0;          /* fundamental (Hz) */
    double amp;         /* pico aproximado (a guitarra seca do Katana fica ~0,05–0,3) */
    double decay_s;     /* constante de tempo do decaimento da fundamental */
    int harmonics;      /* parciais */
    double tilt;        /* amplitude do parcial k = 1/k^tilt */
    double h2_gain;     /* multiplica o 2º harmônico (1 = normal; > 1 = fundamental fraca) */
    double h1_gain;     /* multiplica a fundamental */
    double inharm;      /* B: parcial k em k·f0·sqrt(1 + B k²) */
    double noise_db;    /* ruído branco de fundo (dBFS) */
    double attack_noise;/* rajada de ruído no ataque (fração de amp, 8 ms) */
    double drift_cents; /* desvio da afinação no ataque (some com τ 80 ms; corda puxada fica aguda) */
} synth_t;

static inline void synth_default(synth_t *s, double f0) {
    s->f0 = f0;
    s->amp = 0.15;
    s->decay_s = 2.5;
    s->harmonics = 20;
    s->tilt = 1.0;
    s->h2_gain = 1.0;
    s->h1_gain = 1.0;
    s->inharm = 0.0;
    s->noise_db = -84.0;
    s->attack_noise = 0.3;
    s->drift_cents = 6.0;
}

/* Gerador pseudoaleatório determinístico (xorshift), saída uniforme em [−1, 1]. */
static inline double synth_rand(uint32_t *st) {
    uint32_t x = *st;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *st = x;
    return (double)x / 2147483648.0 - 1.0;
}

/* Escreve n amostras (taxa fs) de uma nota que começa em t = 0 em out[i*stride] (somando). */
static inline void synth_render(const synth_t *s, double fs, float *out, long n, int stride, uint32_t seed) {
    uint32_t st = seed ? seed : 1u;
    double ph[64] = {0};
    double phase0[64];
    for (int k = 0; k < 64; k++) phase0[k] = (synth_rand(&st) + 1.0) * 3.14159265358979;
    double noise = pow(10.0, s->noise_db / 20.0) * 1.7320508; /* uniforme com RMS = noise_db */
    int H = s->harmonics > 64 ? 64 : s->harmonics;
    for (long i = 0; i < n; i++) {
        double t = (double)i / fs;
        double f = s->f0 * pow(2.0, s->drift_cents * exp(-t / 0.08) / 1200.0);
        double env = (1.0 - exp(-t / 0.002));
        double v = 0.0;
        for (int k = 1; k <= H; k++) {
            double fk = k * f * sqrt(1.0 + s->inharm * k * k);
            if (fk > fs * 0.45) break;
            double a = 1.0 / pow(k, s->tilt);
            if (k == 1) a *= s->h1_gain;
            if (k == 2) a *= s->h2_gain;
            double dk = s->decay_s / (1.0 + 0.15 * (k - 1)); /* parciais altos morrem antes */
            ph[k] += 2.0 * 3.14159265358979 * fk / fs;
            v += a * exp(-t / dk) * sin(ph[k] + phase0[k]);
        }
        v *= s->amp * env * 0.6;
        if (t < 0.008) v += s->attack_noise * s->amp * synth_rand(&st) * (1.0 - t / 0.008);
        v += noise * synth_rand(&st);
        out[i * stride] += (float)v;
    }
}

#endif
