/*
 * Testes do motor do afinador com sinais sintéticos (host, gcc): make -C app/native/tuner test
 * Critérios: erro ≤ ±1 cent em regime (a partir de 300 ms do ataque), nenhum erro de oitava,
 * leitura estável rápido, nada no silêncio/ruído.
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "synth.h"
#include "tuner.h"

#define FS 48000.0
#define CH 4
#define SEC(x) ((long)((x) * FS))

static int failures = 0, checks = 0;
#define CHECK(cond, ...)                                  \
    do {                                                  \
        checks++;                                         \
        if (!(cond)) {                                    \
            failures++;                                   \
            printf("  FALHOU (%s:%d): ", __FILE__, __LINE__); \
            printf(__VA_ARGS__);                          \
            printf("\n");                                 \
        }                                                 \
    } while (0)

static tuner_t T;

typedef struct {
    double max_err;      /* maior |erro| em regime (cents) */
    double mean_err;     /* erro médio em regime */
    int octave_errors;   /* leituras ativas com |erro| > 600 cents */
    int wrong_note;      /* leituras em regime com midi diferente do esperado */
    int active_steady;   /* leituras ativas em regime */
    int total_steady;    /* análises em regime */
    double t_first;      /* 1ª leitura ativa (s) */
    double t_stable3;    /* a partir daqui, tudo dentro de ±3 cents (até o fim do regime) */
    double t_stable1;    /* idem ±1 cent */
} stats_t;

/*
 * Toca o buffer mono x (n amostras) pelo afinador, intercalado em 4 canais (canal 3 = índice 2) e em
 * pacotes de 6–7 quadros como o USB. Avalia contra a nota esperada (m_true, midi fracionário) entre
 * t_steady e t_end (s).
 */
static stats_t run(const float *x, long n, double m_true, int expect_midi, double t_steady, double t_end, float a4) {
    stats_t s = {0};
    s.t_first = s.t_stable3 = s.t_stable1 = -1.0;
    float *buf = malloc(sizeof(float) * CH * 7);
    long i = 0;
    int pk = 0;
    int bad3 = 1, bad1 = 1;
    double sum = 0.0;
    while (i < n) {
        int q = (pk++ % 3 == 0) ? 7 : 6;
        if (i + q > n) q = (int)(n - i);
        for (int j = 0; j < q; j++) {
            buf[j * CH + 0] = 0.5f * x[i + j]; /* processado (lixo para o afinador) */
            buf[j * CH + 1] = -0.5f * x[i + j];
            buf[j * CH + 2] = x[i + j];        /* seco */
            buf[j * CH + 3] = x[i + j];
        }
        int got = tuner_push(&T, buf + 2, q, CH);
        i += q;
        if (!got) continue;
        tuner_result_t r;
        tuner_result(&T, &r);
        double t = (double)i / FS;
        if (t > t_end) break;
        double err = r.active ? (tuner_hz_to_midi(r.hz, a4) - m_true) * 100.0 : NAN;
        if (getenv("TUNER_DEBUG"))
            printf("    t=%.3f ativo=%d erro=%+.2f cru=%+.2f conf=%.2f nível=%.1f\n", t, r.active, err,
                   r.raw_hz > 0 ? (tuner_hz_to_midi(r.raw_hz, a4) - m_true) * 100.0 : NAN, r.confidence, r.level_db);
        if (r.active && s.t_first < 0) s.t_first = t;
        if (r.active && fabs(err) > 600.0) s.octave_errors++;
        /* estável = primeira análise depois da última fora da tolerância */
        if (!r.active || fabs(err) > 3.0) bad3 = 1, s.t_stable3 = -1.0;
        else if (bad3) bad3 = 0, s.t_stable3 = t;
        if (!r.active || fabs(err) > 1.0) bad1 = 1, s.t_stable1 = -1.0;
        else if (bad1) bad1 = 0, s.t_stable1 = t;
        if (t >= t_steady) {
            s.total_steady++;
            if (r.active) {
                s.active_steady++;
                if (fabs(err) > s.max_err) s.max_err = fabs(err);
                sum += err;
                if (expect_midi >= 0 && r.midi != expect_midi) s.wrong_note++;
            }
        }
    }
    s.mean_err = s.active_steady ? sum / s.active_steady : NAN;
    free(buf);
    return s;
}

static float cfg_fmin = 0.0f; /* 0 = padrão do motor (50 Hz) */

static void init_default(float a4) {
    tuner_config_t c;
    tuner_default_config(&c);
    c.a4 = a4;
    if (cfg_fmin > 0.0f) c.fmin = cfg_fmin;
    if (tuner_init(&T, &c) != 0) {
        printf("tuner_init falhou\n");
        exit(1);
    }
}

/* Uma nota sintética: silêncio de 100 ms, nota de 1,6 s. Avalia regime de 0,4 s a 1,6 s. */
static double hum_amp = 0.0; /* zumbido de rede 60 Hz (+ 180 Hz) somado ao sinal, amplitude absoluta */

static stats_t note_test(const synth_t *sy, float a4, uint32_t seed) {
    long pre = SEC(0.1), len = SEC(1.6);
    float *x = calloc((size_t)(pre + len), sizeof(float));
    synth_render(sy, FS, x + pre, len, 1, seed);
    for (long i = 0; hum_amp > 0.0 && i < pre + len; i++) {
        double t = (double)i / FS;
        x[i] += (float)(hum_amp * (sin(2 * 3.14159265358979 * 60.0 * t) + 0.5 * sin(2 * 3.14159265358979 * 180.0 * t + 1.0)));
    }
    init_default(a4);
    double m_true = tuner_hz_to_midi((float)sy->f0, a4);
    int expect = (int)lrint(m_true);
    stats_t s = run(x, pre + len, m_true, fabs(m_true - expect) < 0.45 ? expect : -1, 0.1 + 0.3, 0.1 + 1.6, a4);
    if (s.t_first >= 0) s.t_first -= 0.1;
    if (s.t_stable3 >= 0) s.t_stable3 -= 0.1;
    if (s.t_stable1 >= 0) s.t_stable1 -= 0.1;
    free(x);
    return s;
}

static double worst_err = 0.0, worst_t3 = 0.0, worst_t1 = 0.0, sum_t3 = 0.0, sum_t1 = 0.0;
static int n_notes = 0;

static void report_note(const char *label, const synth_t *sy, float a4, stats_t s) {
    char nm[8];
    tuner_note_name((int)lrint(tuner_hz_to_midi((float)sy->f0, a4)), nm);
    printf("  %-26s %-4s %8.2f Hz  erro máx %5.2f c (médio %+5.2f)  1ª %3.0f ms  ±3c %3.0f ms  ±1c %3.0f ms  ativas %d/%d\n",
           label, nm, sy->f0, s.max_err, s.mean_err, s.t_first * 1000, s.t_stable3 * 1000, s.t_stable1 * 1000,
           s.active_steady, s.total_steady);
    n_notes++;
    if (s.max_err > worst_err) worst_err = s.max_err;
    if (s.t_stable3 > worst_t3) worst_t3 = s.t_stable3;
    if (s.t_stable1 > worst_t1) worst_t1 = s.t_stable1;
    sum_t3 += s.t_stable3;
    sum_t1 += s.t_stable1;
}

static void expect_good(const char *label, const synth_t *sy, float a4, uint32_t seed, double tol) {
    stats_t s = note_test(sy, a4, seed);
    report_note(label, sy, a4, s);
    CHECK(s.octave_errors == 0, "%s: %d erros de oitava", label, s.octave_errors);
    CHECK(s.active_steady == s.total_steady, "%s: só %d/%d leituras ativas em regime", label, s.active_steady, s.total_steady);
    CHECK(s.max_err <= tol, "%s: erro %.2f cents > %.2f", label, s.max_err, tol);
    CHECK(s.wrong_note == 0, "%s: %d leituras com nota errada", label, s.wrong_note);
    CHECK(s.t_stable3 >= 0 && s.t_stable3 < 0.25, "%s: estabilizou (±3c) em %.0f ms", label, s.t_stable3 * 1000);
}

static const char *STD_NAMES[6] = {"E2 (6ª)", "A2 (5ª)", "D3 (4ª)", "G3 (3ª)", "B3 (2ª)", "E4 (1ª)"};
static const int STD_MIDI[6] = {40, 45, 50, 55, 59, 64};

static void test_open_strings(void) {
    printf("Cordas soltas (afinação padrão, A4 = 440), várias desafinações:\n");
    const double detune[] = {0.0, -3.0, +7.0, -23.0, +41.0, -45.0};
    for (int i = 0; i < 6; i++) {
        for (int d = 0; d < 6; d++) {
            synth_t sy;
            synth_default(&sy, tuner_midi_to_hz(STD_MIDI[i] + detune[d] / 100.0f, 440.0f));
            char lb[64];
            snprintf(lb, sizeof lb, "%s %+.0f c", STD_NAMES[i], detune[d]);
            expect_good(lb, &sy, 440.0f, 1234u + i * 7 + d, 1.0);
        }
    }
}

/* Afinação padrão escolhida: o app recria o motor com fmin = 4 semitons abaixo do E2 (C2). */
static void test_fmin_standard(void) {
    printf("Afinação padrão com fmin = C2 (65,4 Hz):\n");
    cfg_fmin = 65.41f;
    for (int i = 0; i < 6; i++) {
        synth_t sy;
        synth_default(&sy, tuner_midi_to_hz(STD_MIDI[i] - 0.17f, 440.0f));
        expect_good(STD_NAMES[i], &sy, 440.0f, 700u + i, 1.0);
    }
    cfg_fmin = 0.0f;
}

static void test_low_tunings(void) {
    printf("Afinações baixas:\n");
    struct { const char *nm; int midi; } t[] = {
        {"Drop D: D2", 38}, {"Meio tom abaixo: Eb2", 39}, {"Drop C: C2", 36}, {"7 cordas: B1", 35}, {"Drop A (7c): A1", 33},
    };
    for (unsigned i = 0; i < sizeof t / sizeof t[0]; i++) {
        synth_t sy;
        synth_default(&sy, tuner_midi_to_hz((float)t[i].midi + 0.12f, 440.0f));
        expect_good(t[i].nm, &sy, 440.0f, 99u + i, 1.0);
    }
}

static void test_frets(void) {
    printf("1ª corda (E4), casas 0–12, e 6ª corda casas 0–12 (+5 cents):\n");
    for (int base = 0; base < 2; base++) {
        int open = base ? 40 : 64;
        for (int fret = 0; fret <= 12; fret++) {
            synth_t sy;
            synth_default(&sy, tuner_midi_to_hz((float)(open + fret) + 0.05f, 440.0f));
            if (open + fret >= 64) sy.decay_s = 1.2; /* notas agudas morrem mais rápido */
            char lb[64];
            snprintf(lb, sizeof lb, "%s casa %d", base ? "6ª" : "1ª", fret);
            expect_good(lb, &sy, 440.0f, 555u + fret + base * 100, 1.0);
        }
    }
}

static void test_reference(void) {
    printf("Referência A4 = 432 e 445 (A2 e E4 exatos na referência):\n");
    float refs[] = {432.0f, 445.0f, 430.0f, 450.0f};
    for (int r = 0; r < 4; r++) {
        int midis[] = {45, 64};
        for (int k = 0; k < 2; k++) {
            synth_t sy;
            synth_default(&sy, tuner_midi_to_hz((float)midis[k], refs[r]));
            char lb[64];
            snprintf(lb, sizeof lb, "A4=%.0f", refs[r]);
            expect_good(lb, &sy, refs[r], 77u + r * 3 + k, 1.0);
        }
    }
}

static void test_hard_spectra(void) {
    printf("Espectros difíceis:\n");
    synth_t sy;
    synth_default(&sy, 82.41);
    sy.h1_gain = 0.25;
    sy.h2_gain = 2.0;
    expect_good("E2 fundamental fraca", &sy, 440.0f, 31u, 1.0);
    synth_default(&sy, 110.0);
    sy.h1_gain = 0.3;
    sy.h2_gain = 1.5;
    sy.tilt = 0.5;
    expect_good("A2 harmônicos fortes", &sy, 440.0f, 32u, 1.0);
    synth_default(&sy, 146.83);
    sy.tilt = 0.3; /* brilhante (captador da ponte) */
    expect_good("D3 muito brilhante", &sy, 440.0f, 33u, 1.0);
    synth_default(&sy, 82.41);
    sy.amp = 0.01; /* palhetada fraca (−40 dBFS de pico) */
    sy.noise_db = -78.0;
    expect_good("E2 fraca + ruído", &sy, 440.0f, 34u, 1.0);
    synth_default(&sy, 196.0);
    sy.amp = 0.8;
    sy.attack_noise = 1.0;
    sy.drift_cents = 15.0;
    expect_good("G3 forte, ataque agudo", &sy, 440.0f, 35u, 1.0);
    /* zumbido de 60 Hz (rede no Brasil) a −68 dBFS de pico (20 dB acima do ruído medido no canal seco),
       presente também antes do ataque: abaixo do gate, não pode virar nota */
    hum_amp = 0.0004;
    synth_default(&sy, 82.41);
    expect_good("E2 + zumbido 60 Hz", &sy, 440.0f, 37u, 1.0);
    synth_default(&sy, 110.0);
    expect_good("A2 + zumbido 60 Hz", &sy, 440.0f, 38u, 1.0);
    synth_default(&sy, 329.63);
    expect_good("E4 + zumbido 60 Hz", &sy, 440.0f, 39u, 1.0);
    hum_amp = 0.0;
    /* inarmonicidade real de corda de aço (B ~ 1e-4 nas graves): o período "médio" puxa para cima */
    synth_default(&sy, 82.41);
    sy.inharm = 1e-4;
    stats_t s = note_test(&sy, 440.0f, 36u);
    report_note("E2 inarmônica B=1e-4", &sy, 440.0f, s);
    printf("    (erro médio %+.2f cents: parciais altos de corda real ficam agudos)\n", s.mean_err);
    CHECK(s.octave_errors == 0, "inarmônica: erro de oitava");
    CHECK(s.max_err <= 3.0, "inarmônica: erro %.2f > 3 cents", s.max_err);
}

/* Silêncio, ruído baixo, ruído acima do gate: nenhuma leitura (ou quase nenhuma). */
static void test_silence(void) {
    printf("Silêncio e ruído:\n");
    long n = SEC(3.0);
    float *x = calloc((size_t)n, sizeof(float));
    const double levels[] = {-200.0, -80.0, -66.0, -40.0, -20.0};
    for (int k = 0; k < 5; k++) {
        memset(x, 0, sizeof(float) * (size_t)n);
        if (levels[k] > -150.0) {
            synth_t sy;
            synth_default(&sy, 100.0);
            sy.amp = 0.0;
            sy.attack_noise = 0.0;
            sy.noise_db = levels[k];
            synth_render(&sy, FS, x, n, 1, 4242u + k);
        }
        init_default(440.0f);
        stats_t s = run(x, n, 0.0, -1, 0.0, 3.0, 440.0f);
        printf("  ruído branco %6.0f dBFS: %d leituras ativas de %d\n", levels[k], s.active_steady, s.total_steady);
        CHECK(s.active_steady == 0, "ruído %.0f dB: %d leituras ativas", levels[k], s.active_steady);
    }
    free(x);
}

/* Nota que decai até sumir: sem oitava errada enquanto ativa; desliga depois. */
static void test_decay(void) {
    printf("Decaimento até o silêncio:\n");
    const int midis[] = {40, 45, 52, 64, 76};
    for (int k = 0; k < 5; k++) {
        long n = SEC(6.0);
        float *x = calloc((size_t)n, sizeof(float));
        synth_t sy;
        synth_default(&sy, tuner_midi_to_hz((float)midis[k], 440.0f));
        sy.decay_s = 0.7; /* cai ~12 dB/s: some antes do fim */
        synth_render(&sy, FS, x, n, 1, 900u + k);
        init_default(440.0f);
        double m_true = midis[k];
        stats_t s = run(x, n, m_true, midis[k], 0.3, 6.0, 440.0f);
        /* quando desliga? */
        init_default(440.0f);
        double t_off = -1.0, max_err_active = 0.0;
        int wrong = 0;
        for (long i = 0; i < n; i += 480) {
            if (tuner_push(&T, x + i, 480, 1)) {
                tuner_result_t r;
                tuner_result(&T, &r);
                double t = (double)(i + 480) / FS;
                if (r.active) {
                    t_off = t;
                    double e = fabs((tuner_hz_to_midi(r.hz, 440.0f) - m_true) * 100.0);
                    if (t > 0.3 && e > max_err_active) max_err_active = e;
                    if (t > 0.3 && r.midi != midis[k]) wrong++;
                }
            }
        }
        char nm[8];
        tuner_note_name(midis[k], nm);
        printf("  %-4s ativa até %.2f s (nível ~%.0f dBFS ao desligar), erro máx ativo %.2f c, oitava errada %d\n", nm, t_off,
               20 * log10(sy.amp * 0.6 * exp(-t_off / sy.decay_s) / sqrt(2.0)), max_err_active, s.octave_errors);
        CHECK(s.octave_errors == 0, "%s decaindo: %d erros de oitava", nm, s.octave_errors);
        CHECK(wrong == 0, "%s decaindo: %d leituras de nota errada", nm, wrong);
        CHECK(t_off > 1.5 && t_off < 5.9, "%s decaindo: desligou em %.2f s", nm, t_off);
        free(x);
    }
}

/* Troca de nota: E2 por 1 s, depois A2 (nova palhetada). */
static void test_note_change(void) {
    printf("Troca de nota (E2 → A2, nova palhetada; G3 → A3 em legato sem ataque):\n");
    long n1 = SEC(1.0), n2 = SEC(1.0);
    float *x = calloc((size_t)(n1 + n2), sizeof(float));
    synth_t a, b;
    synth_default(&a, 82.41);
    synth_default(&b, 110.0);
    synth_render(&a, FS, x, n1, 1, 5u);
    synth_render(&b, FS, x + n1, n2, 1, 6u);
    init_default(440.0f);
    double t_switch = -1.0;
    for (long i = 0; i < n1 + n2; i += 480) {
        if (tuner_push(&T, x + i, 480, 1)) {
            tuner_result_t r;
            tuner_result(&T, &r);
            double t = (double)(i + 480) / FS;
            if (t > 1.0 && t_switch < 0 && r.active && r.midi == 45) t_switch = t - 1.0;
        }
    }
    printf("  nova palhetada: leitura passou a A2 em %.0f ms\n", t_switch * 1000);
    CHECK(t_switch > 0 && t_switch < 0.2, "troca com palhetada demorou %.0f ms", t_switch * 1000);
    /* legato: mesma envoltória, frequência muda no meio sem ataque */
    long n = SEC(2.0);
    float *y = calloc((size_t)n, sizeof(float));
    double ph = 0.0;
    for (long i = 0; i < n; i++) {
        double f = i < n1 ? 196.0 : 220.0;
        ph += 2 * 3.14159265358979 * f / FS;
        double env = 0.1 * exp(-(double)i / FS / 3.0);
        y[i] = (float)(env * (sin(ph) + 0.5 * sin(2 * ph + 0.3) + 0.3 * sin(3 * ph + 1.0)));
    }
    init_default(440.0f);
    t_switch = -1.0;
    for (long i = 0; i < n; i += 480) {
        if (tuner_push(&T, y + i, 480, 1)) {
            tuner_result_t r;
            tuner_result(&T, &r);
            double t = (double)(i + 480) / FS;
            if (t > 1.0 && t_switch < 0 && r.active && r.midi == 57) t_switch = t - 1.0;
        }
    }
    printf("  legato: leitura passou a A3 em %.0f ms\n", t_switch * 1000);
    CHECK(t_switch > 0 && t_switch < 0.25, "troca em legato demorou %.0f ms", t_switch * 1000);
    free(x);
    free(y);
}

/* Modo afinação: corda mais próxima e desvio em relação a ela. */
static void test_tuning_mode(void) {
    printf("Modo afinação (Drop D):\n");
    const float drop_d[6] = {38, 45, 50, 55, 59, 64};
    struct { float midi; int string; float cents; } c[] = {
        {38.0f - 0.20f, 0, -20.0f}, {40.0f, 0, 200.0f}, {44.7f, 1, -30.0f}, {64.08f, 5, 8.0f},
    };
    for (unsigned k = 0; k < sizeof c / sizeof c[0]; k++) {
        long n = SEC(1.0);
        float *x = calloc((size_t)n, sizeof(float));
        synth_t sy;
        synth_default(&sy, tuner_midi_to_hz(c[k].midi, 440.0f));
        synth_render(&sy, FS, x, n, 1, 61u + k);
        init_default(440.0f);
        tuner_set_tuning(&T, drop_d, 6);
        tuner_push(&T, x, (int)n, 1);
        tuner_result_t r;
        tuner_result(&T, &r);
        printf("  nota %.2f → corda %d (%+.1f c), cromático %d (%+.1f c)\n", c[k].midi, r.string_index + 1, r.string_cents, r.midi, r.cents);
        CHECK(r.active && r.string_index == c[k].string, "corda esperada %d, veio %d", c[k].string, r.string_index);
        CHECK(fabsf(r.string_cents - c[k].cents) < 1.0f, "desvio da corda %.1f, esperado %.1f", r.string_cents, c[k].cents);
        free(x);
    }
    /* cromático: string_index = −1 */
    init_default(440.0f);
    long n = SEC(0.6);
    float *x = calloc((size_t)n, sizeof(float));
    synth_t sy;
    synth_default(&sy, 110.0);
    synth_render(&sy, FS, x, n, 1, 3u);
    tuner_push(&T, x, (int)n, 1);
    tuner_result_t r;
    tuner_result(&T, &r);
    CHECK(r.active && r.string_index == -1 && r.midi == 45, "cromático: corda %d, nota %d", r.string_index, r.midi);
    free(x);
}

/* Empurrar tudo de uma vez ou em pacotes dá o mesmo resultado. */
static void test_chunking(void) {
    long n = SEC(1.0);
    float *x = calloc((size_t)n, sizeof(float));
    synth_t sy;
    synth_default(&sy, 146.83);
    synth_render(&sy, FS, x, n, 1, 8u);
    init_default(440.0f);
    tuner_push(&T, x, (int)n, 1);
    tuner_result_t a, b;
    tuner_result(&T, &a);
    init_default(440.0f);
    for (long i = 0; i < n; i += 7) tuner_push(&T, x + i, (int)(i + 7 <= n ? 7 : n - i), 1);
    tuner_result(&T, &b);
    CHECK(a.seq == b.seq && a.hz == b.hz && a.midi == b.midi, "pacotes: %u/%u %.4f/%.4f", a.seq, b.seq, a.hz, b.hz);
    free(x);
}

int main(int argc, char **argv) {
    if (argc > 1) { /* depuração: uma nota (midi) */
        synth_t sy;
        synth_default(&sy, tuner_midi_to_hz((float)atof(argv[1]), 440.0f));
        if (argc > 2) sy.inharm = atof(argv[2]);
        if (argc > 3) { sy.amp = atof(argv[3]); sy.attack_noise = 1.0; sy.drift_cents = 15.0; }
        if (argc > 4) { /* decaimento: nota de 6 s */
            sy.decay_s = atof(argv[4]);
            long n = SEC(6.0);
            float *x = calloc((size_t)n, sizeof(float));
            synth_render(&sy, FS, x, n, 1, 900u);
            init_default(440.0f);
            double m_true = tuner_hz_to_midi((float)sy.f0, 440.0f);
            run(x, n, m_true, (int)lrint(m_true), 0.3, 6.0, 440.0f);
            free(x);
            return 0;
        }
        stats_t s = note_test(&sy, 440.0f, 1u);
        report_note("depuração", &sy, 440.0f, s);
        return 0;
    }
    printf("tuner_t ocupa %zu bytes\n", sizeof(tuner_t));
    test_open_strings();
    test_fmin_standard();
    test_low_tunings();
    test_frets();
    test_reference();
    test_hard_spectra();
    test_silence();
    test_decay();
    test_note_change();
    test_tuning_mode();
    test_chunking();
    printf("\nResumo das notas (%d): erro máx %.2f cents; estável ±3 c em média %.0f ms (pior %.0f); ±1 c em média %.0f ms (pior %.0f)\n",
           n_notes, worst_err, sum_t3 / n_notes * 1000, worst_t3 * 1000, sum_t1 / n_notes * 1000, worst_t1 * 1000);
    printf("%d verificações, %d falhas\n", checks, failures);
    return failures ? 1 : 0;
}
