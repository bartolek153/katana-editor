/*
 * Roda o afinador sobre uma gravação (host): mostra as notas detectadas ao longo do tempo.
 *
 *   make -C app/native/tuner tuner_wav
 *   app/native/tuner/build/tuner_wav arquivo.wav|arquivo.raw [--canal N] [--a4 440] [--gate -65]
 *                                     [--fmin 50] [--de S] [--ate S] [-v]
 *
 * WAV: PCM 16 bits ou float 32 bits, qualquer número de canais (padrão: canal 1; 4 canais → canal 3).
 * .raw: captura crua do app (float32 × 4 canais intercalados, 48 kHz; padrão canal 3 = guitarra seca).
 * Segmentos: trechos com a mesma nota ativa; "tremor" = mediana de |Δ| da leitura crua entre análises.
 * -v: uma linha por análise.
 */
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tuner.h"

typedef struct {
    FILE *f;
    int channels, bits, is_float;
    float rate;
    long frames_left;
} src_t;

static int rd32(FILE *f, uint32_t *v) {
    uint8_t b[4];
    if (fread(b, 1, 4, f) != 4) return 0;
    *v = b[0] | b[1] << 8 | b[2] << 16 | (uint32_t)b[3] << 24;
    return 1;
}

static int open_wav(src_t *s, const char *path) {
    s->f = fopen(path, "rb");
    if (!s->f) return 0;
    char id[4];
    uint32_t sz;
    if (fread(id, 1, 4, s->f) != 4 || memcmp(id, "RIFF", 4)) return 0;
    rd32(s->f, &sz);
    if (fread(id, 1, 4, s->f) != 4 || memcmp(id, "WAVE", 4)) return 0;
    int have_fmt = 0;
    for (;;) {
        if (fread(id, 1, 4, s->f) != 4 || !rd32(s->f, &sz)) return 0;
        if (!memcmp(id, "fmt ", 4)) {
            uint8_t b[40] = {0};
            uint32_t n = sz < 40 ? sz : 40;
            if (fread(b, 1, n, s->f) != n) return 0;
            if (sz > n) fseek(s->f, (long)(sz - n), SEEK_CUR);
            int fmt = b[0] | b[1] << 8;
            if (fmt == 0xFFFE) fmt = b[24] | b[25] << 8; /* WAVE_FORMAT_EXTENSIBLE: subformato */
            s->channels = b[2] | b[3] << 8;
            s->rate = (float)(b[4] | b[5] << 8 | b[6] << 16 | (uint32_t)b[7] << 24);
            s->bits = b[14] | b[15] << 8;
            s->is_float = fmt == 3;
            if (!((fmt == 1 && s->bits == 16) || (fmt == 3 && s->bits == 32))) {
                fprintf(stderr, "formato WAV não suportado (fmt %d, %d bits)\n", fmt, s->bits);
                return 0;
            }
            have_fmt = 1;
        } else if (!memcmp(id, "data", 4)) {
            if (!have_fmt) return 0;
            s->frames_left = (long)(sz / (uint32_t)(s->channels * s->bits / 8));
            return 1;
        } else {
            fseek(s->f, (long)(sz + (sz & 1)), SEEK_CUR);
        }
    }
}

/* Lê até n quadros em out (float intercalado). */
static long read_frames(src_t *s, float *out, long n) {
    if (s->frames_left >= 0 && n > s->frames_left) n = s->frames_left;
    long got;
    if (s->is_float || s->bits == 32) {
        got = (long)fread(out, (size_t)(4 * s->channels), (size_t)n, s->f);
    } else {
        static int16_t tmp[4096 * 8];
        if (n * s->channels > (long)(sizeof tmp / 2)) n = (long)(sizeof tmp / 2) / s->channels;
        got = (long)fread(tmp, (size_t)(2 * s->channels), (size_t)n, s->f);
        for (long i = 0; i < got * s->channels; i++) out[i] = tmp[i] / 32768.0f;
    }
    if (s->frames_left >= 0) s->frames_left -= got;
    return got;
}

typedef struct {
    double t0, t1;
    int midi, n;
    float cents[4096];
    double conf, level;
    float jit[4096];
    int nj;
} seg_t;

static int cmpf(const void *a, const void *b) {
    float x = *(const float *)a, y = *(const float *)b;
    return (x > y) - (x < y);
}

static float median(float *v, int n) {
    if (n <= 0) return NAN;
    qsort(v, (size_t)n, sizeof *v, cmpf);
    return n & 1 ? v[n / 2] : 0.5f * (v[n / 2 - 1] + v[n / 2]);
}

static int n_segs = 0;
static double active_time = 0.0;
static float all_jit[1 << 16];
static int n_all_jit = 0;

static void flush(seg_t *g, float hop_s) {
    if (g->n == 0) return;
    char nm[8];
    tuner_note_name(g->midi, nm);
    float lo = 1e9f, hi = -1e9f;
    for (int i = 0; i < g->n; i++) {
        if (g->cents[i] < lo) lo = g->cents[i];
        if (g->cents[i] > hi) hi = g->cents[i];
    }
    double conf = g->conf / g->n, lvl = g->level / g->n;
    int n = g->n, nj = g->nj;
    for (int i = 0; i < nj && n_all_jit < (int)(sizeof all_jit / sizeof *all_jit); i++) all_jit[n_all_jit++] = g->jit[i];
    float jm = median(g->jit, nj);
    float cm = median(g->cents, n);
    printf("%8.2f–%-8.2f %-4s %+6.1f c (faixa %+6.1f..%+6.1f)  tremor %4.2f c  conf %.2f  nível %5.1f dBFS  %d leituras\n",
           g->t0, g->t1 + hop_s, nm, cm, lo, hi, jm, conf, lvl, n);
    n_segs++;
    active_time += g->t1 + hop_s - g->t0;
    g->n = g->nj = 0;
}

int main(int argc, char **argv) {
    const char *path = NULL;
    int canal = 0, verbose = 0;
    float a4 = 440.0f, gate = -65.0f, fmin = 0.0f;
    double de = 0.0, ate = 1e12;
    for (int i = 1; i < argc; i++) {
        if (!strcmp(argv[i], "--canal") && i + 1 < argc) canal = atoi(argv[++i]);
        else if (!strcmp(argv[i], "--a4") && i + 1 < argc) a4 = (float)atof(argv[++i]);
        else if (!strcmp(argv[i], "--gate") && i + 1 < argc) gate = (float)atof(argv[++i]);
        else if (!strcmp(argv[i], "--fmin") && i + 1 < argc) fmin = (float)atof(argv[++i]);
        else if (!strcmp(argv[i], "--de") && i + 1 < argc) de = atof(argv[++i]);
        else if (!strcmp(argv[i], "--ate") && i + 1 < argc) ate = atof(argv[++i]);
        else if (!strcmp(argv[i], "-v")) verbose = 1;
        else path = argv[i];
    }
    if (!path) {
        fprintf(stderr, "uso: tuner_wav arquivo.wav|.raw [--canal N] [--a4 440] [--gate -65] [--fmin 50] [--de S] [--ate S] [-v]\n");
        return 2;
    }
    src_t s = {0};
    size_t L = strlen(path);
    if (L > 4 && !strcmp(path + L - 4, ".raw")) {
        s.f = fopen(path, "rb");
        s.channels = 4;
        s.bits = 32;
        s.is_float = 1;
        s.rate = 48000.0f;
        s.frames_left = -1;
        if (!canal) canal = 3;
    } else if (!open_wav(&s, path)) {
        fprintf(stderr, "não consegui ler %s\n", path);
        return 1;
    }
    if (!s.f) {
        fprintf(stderr, "não consegui abrir %s\n", path);
        return 1;
    }
    if (!canal) canal = s.channels == 4 ? 3 : 1;
    if (canal < 1 || canal > s.channels) {
        fprintf(stderr, "canal %d não existe (%d canais)\n", canal, s.channels);
        return 1;
    }
    static tuner_t t;
    tuner_config_t cfg;
    tuner_default_config(&cfg);
    cfg.sample_rate = s.rate;
    cfg.a4 = a4;
    cfg.gate_db = gate;
    if (fmin > 0.0f) cfg.fmin = fmin;
    if (tuner_init(&t, &cfg)) {
        fprintf(stderr, "configuração inválida\n");
        return 1;
    }
    printf("%s: %d canais, %.0f Hz, canal %d, A4 = %.1f, gate %.0f dBFS, fmin %.1f Hz\n", path, s.channels, s.rate, canal, a4, gate, cfg.fmin);
    static float buf[4096 * 8];
    static seg_t g;
    long pos = 0;
    float hop_s = cfg.hop_ms / 1000.0f;
    float prev_raw_m = NAN;
    int analyses = 0;
    for (;;) {
        long n = read_frames(&s, buf, 4096);
        if (n <= 0) break;
        for (long i = 0; i < n; i++) {
            if (!tuner_push(&t, buf + i * s.channels + (canal - 1), 1, s.channels)) continue;
            double tt = (double)(pos + i + 1) / s.rate - hop_s;
            if (tt < de) continue;
            if (tt > ate) goto done;
            analyses++;
            tuner_result_t r;
            tuner_result(&t, &r);
            char nm[8];
            tuner_note_name(r.midi, nm);
            float raw_m = r.raw_hz > 0 ? tuner_hz_to_midi(r.raw_hz, a4) : NAN;
            if (verbose)
                printf("  %8.3f %s %-4s %+6.1f c  %8.2f Hz  cru %8.2f Hz  conf %.2f  nível %6.1f\n", tt, r.active ? "ON " : "-- ", r.active ? nm : "",
                       r.cents, r.hz, r.raw_hz, r.confidence, r.level_db);
            if (r.active && g.n > 0 && r.midi == g.midi && g.n < 4096) {
                g.cents[g.n++] = r.cents;
                g.t1 = tt;
                g.conf += r.confidence;
                g.level += r.level_db;
                if (!isnan(raw_m) && !isnan(prev_raw_m) && g.nj < 4096) g.jit[g.nj++] = fabsf(raw_m - prev_raw_m) * 100.0f;
            } else {
                flush(&g, hop_s);
                if (r.active) {
                    g.t0 = g.t1 = tt;
                    g.midi = r.midi;
                    g.cents[0] = r.cents;
                    g.n = 1;
                    g.conf = r.confidence;
                    g.level = r.level_db;
                }
            }
            prev_raw_m = r.active ? raw_m : NAN;
        }
        pos += n;
    }
done:
    flush(&g, hop_s);
    printf("%d análises (%.1f s), %d segmentos, %.1f s com nota; tremor mediano da leitura crua %.2f c\n", analyses,
           analyses * hop_s, n_segs, active_time, median(all_jit, n_all_jit));
    fclose(s.f);
    return 0;
}
