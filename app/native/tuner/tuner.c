/*
 * Motor do afinador: ver tuner.h para a API.
 *
 * Etapas de cada análise (a cada hop_ms):
 *  1. Entrada (taxa cheia) passa por um bloqueador de DC (20 Hz) e um passa-baixa Butterworth de
 *     4ª ordem em 2 kHz (anti-aliasing da decimação; tira ruído e harmônicos muito altos). Fica num
 *     anel de ~170 ms (quadro de 60 ms + aquecimento do filtro do refinamento).
 *  2. YIN (de Cheveigné & Kawahara 2002) no sinal decimado para ~12 kHz: função diferença d(τ),
 *     diferença normalizada cumulativa d'(τ), primeiro mínimo abaixo de 0,15. Se nenhum passa,
 *     menor mínimo local, preferindo submúltiplos com d' quase igual (evita erro de oitava para
 *     baixo). Mínimo na borda (nota abaixo de fmin) não conta. Janela = 2 × período máximo
 *     (2 períodos de 50 Hz) → quadro de 60 ms. d' > 0,5 = análise sem altura definida.
 *  3. Refinamento em taxa cheia: o quadro passa por um passa-baixa de 4ª ordem em 1,25 × f0 (a
 *     fundamental domina; parciais altos de corda real são inarmônicos, mais agudos, e puxariam a
 *     leitura ~7 cents para cima na corda E grave), d(L) desce até o mínimo perto do período e
 *     depois perto do maior múltiplo do período que cabe no quadro; interpolação parabólica.
 *     Se não achar um mínimo de verdade (acorde, ruído), fica a estimativa do YIN.
 *  4. Gate de nível com histerese (abre em gate_db, fecha 6 dB abaixo) e detecção de ataque
 *     (nível do hop sobe ≥ 6 dB): o ataque recomeça o rastreamento da nota.
 *  5. Rastreamento: nota nova só vale depois de 2 análises concordando (±35 cents). Depois, pico
 *     isolado (> 3 cents da mediana das 3 últimas) é trocado pela mediana, e a leitura segue uma
 *     suavização exponencial em cents com α = 0,45 + 0,07 por cent de desvio (até 0,8): parada,
 *     filtra o tremor; tarraxa girando, acompanha rápido. Saltos > 50 cents sem ataque (legato,
 *     slide) precisam de 2 análises para valer. Com uma nota sendo rastreada, um período novo que
 *     seja metade/dobro do esperado cede ao esperado se ali também houver um mínimo bom (erro de
 *     oitava no decaimento). Nome da nota com histerese de 10 cents além do meio-tom.
 */
#include "tuner.h"

#include <math.h>
#include <string.h>

#define YIN_THRESHOLD 0.15f
#define MAX_DPRIME 0.5f       /* d' acima disso = sem altura definida nesta análise */
#define LP_CUTOFF 2000.0f
#define DC_CUTOFF 20.0f
#define REF_LP_RATIO 1.25f    /* passa-baixa do refinamento: 1,25 × f0 (2º harmônico −18 dB) */
#define REF_WARM_CYCLES 3.5f  /* aquecimento desse filtro antes do quadro: 3,5 ciclos de fc (~8 τ) */
#define ONSET_RATIO 4.0f      /* potência do hop × 4 (+6 dB) = ataque */
#define CONFIRM_ST 0.35f      /* semitons: 2 análises concordando para começar a rastrear */
#define JUMP_ST 0.5f
#define ALPHA_SLOW 0.45f      /* α da suavização com desvio ~0 */
#define ALPHA_GAIN 0.07f      /* + 0,07 por cent de desvio */
#define OUTLIER_ST 0.03f
#define ALPHA_FAST 0.8f       /* teto (desvio ≥ ~7 cents) */
#define NOTE_HYST_ST 0.6f
#define STRING_HYST_ST 0.1f
#define MISS_LIMIT 3
#define PI_F 3.14159265358979f

void tuner_default_config(tuner_config_t *cfg) {
    memset(cfg, 0, sizeof *cfg);
    cfg->sample_rate = 48000.0f;
    cfg->a4 = 440.0f;
    cfg->fmin = 50.0f;
    cfg->fmax = 1400.0f;
    cfg->gate_db = -65.0f;
    cfg->hop_ms = 32.0f;
    cfg->n_strings = 0;
}

float tuner_hz_to_midi(float hz, float a4) { return 69.0f + 12.0f * log2f(hz / a4); }
float tuner_midi_to_hz(float midi, float a4) { return a4 * exp2f((midi - 69.0f) / 12.0f); }

void tuner_note_name(int midi, char *buf) {
    static const char *names[12] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
    if (midi < 0 || midi > 127) {
        strcpy(buf, "--");
        return;
    }
    const char *n = names[midi % 12];
    int oct = midi / 12 - 1;
    int i = 0;
    while (*n) buf[i++] = *n++;
    buf[i++] = (char)('0' + (oct < 0 ? 0 : oct));
    buf[i] = 0;
}

static void biquad_lowpass(tuner_biquad_t *f, float fs, float fc, float q) {
    double w = 2.0 * 3.14159265358979 * fc / fs;
    double alpha = sin(w) / (2.0 * q), c = cos(w);
    double a0 = 1.0 + alpha;
    f->b0 = (float)((1.0 - c) / 2.0 / a0);
    f->b1 = (float)((1.0 - c) / a0);
    f->b2 = f->b0;
    f->a1 = (float)(-2.0 * c / a0);
    f->a2 = (float)((1.0 - alpha) / a0);
    f->z1 = f->z2 = 0.0f;
}

static inline float biquad_run(tuner_biquad_t *f, float x) {
    /* forma direta II transposta */
    float y = f->b0 * x + f->z1;
    f->z1 = f->b1 * x - f->a1 * y + f->z2;
    f->z2 = f->b2 * x - f->a2 * y;
    return y;
}

static float db_to_power(float db) { return powf(10.0f, db / 10.0f); }

int tuner_init(tuner_t *t, const tuner_config_t *cfg) {
    memset(t, 0, sizeof *t);
    t->cfg = *cfg;
    if (cfg->sample_rate < 8000.0f || cfg->fmin <= 0.0f || cfg->fmax <= cfg->fmin) return -1;
    int dec = (int)lrintf(cfg->sample_rate / 12000.0f);
    if (dec < 1) dec = 1;
    if (dec > TUNER_MAX_DECIMATE) dec = TUNER_MAX_DECIMATE;
    float dr = cfg->sample_rate / (float)dec;
    t->dec = dec;
    t->max_lag = (int)ceilf(dr / cfg->fmin) + 1;
    t->min_lag = (int)floorf(dr / cfg->fmax);
    if (t->min_lag < 2) t->min_lag = 2;
    t->dec_w = 2 * t->max_lag;
    t->dec_frame = t->dec_w + t->max_lag + 2;
    if (t->max_lag + 2 > TUNER_MAX_DEC_LAG || t->dec_frame > TUNER_MAX_DEC_FRAME) return -1;
    t->warm = TUNER_MAX_FULL_FRAME - t->dec_frame * dec; /* aquecimento máximo que cabe no anel */
    t->hop = (int)lrintf(cfg->hop_ms * cfg->sample_rate / 1000.0f);
    if (t->hop < 16) t->hop = 16;
    if (cfg->n_strings < 0 || cfg->n_strings > TUNER_MAX_STRINGS) return -1;
    t->gate_open = db_to_power(cfg->gate_db);
    t->gate_close = db_to_power(cfg->gate_db - 6.0f);
    t->dc_r = expf(-2.0f * PI_F * DC_CUTOFF / cfg->sample_rate);
    float fc = LP_CUTOFF;
    if (fc > 0.4f * dr) fc = 0.4f * dr;
    biquad_lowpass(&t->lp[0], cfg->sample_rate, fc, 0.54119610f);
    biquad_lowpass(&t->lp[1], cfg->sample_rate, fc, 1.30656296f);
    tuner_reset(t);
    return 0;
}

void tuner_reset(tuner_t *t) {
    t->dc_x1 = t->dc_y1 = 0.0f;
    for (int i = 0; i < 2; i++) t->lp[i].z1 = t->lp[i].z2 = 0.0f;
    memset(t->ring, 0, sizeof t->ring);
    t->ring_pos = t->ring_fill = t->since_hop = 0;
    t->hop_energy = 0.0;
    t->prev_hop_power = 0.0f;
    t->gate_on = t->tracking = t->confirm = t->jump_count = t->miss_count = 0;
    t->hist_n = 0;
    memset(&t->res, 0, sizeof t->res);
    t->res.midi = -1;
    t->res.string_index = -1;
    t->res.level_db = -120.0f;
}

void tuner_set_reference(tuner_t *t, float a4) {
    if (a4 < 400.0f || a4 > 480.0f) return;
    t->cfg.a4 = a4;
    t->tracking = t->confirm = 0;
    t->hist_n = 0;
    t->res.midi = -1;
}

void tuner_set_tuning(tuner_t *t, const float *string_midi, int n_strings) {
    if (n_strings < 0) n_strings = 0;
    if (n_strings > TUNER_MAX_STRINGS) n_strings = TUNER_MAX_STRINGS;
    t->cfg.n_strings = n_strings;
    for (int i = 0; i < n_strings; i++) t->cfg.string_midi[i] = string_midi[i];
    t->res.string_index = -1;
}

void tuner_result(const tuner_t *t, tuner_result_t *out) { *out = t->res; }

/* Soma de (x[j] − x[j+L])² para j em [0, w). */
static float diff_at(const float *x, int w, int lag) {
    float s = 0.0f;
    const float *y = x + lag;
    for (int j = 0; j < w; j++) {
        float e = x[j] - y[j];
        s += e * e;
    }
    return s;
}

/* Vértice da parábola por (−1, a), (0, b), (1, c): deslocamento em [−1, 1]. */
static float parabola(float a, float b, float c) {
    float den = a - 2.0f * b + c;
    if (den <= 0.0f) return 0.0f;
    float p = 0.5f * (a - c) / den;
    if (p > 1.0f) p = 1.0f;
    if (p < -1.0f) p = -1.0f;
    return p;
}

/* Mínimo local de d' em [lo, hi] (limitado à faixa válida); devolve −1 se não houver. */
static int local_min_near(const tuner_t *t, int lo, int hi) {
    if (lo < t->min_lag) lo = t->min_lag;
    if (hi > t->max_lag) hi = t->max_lag;
    int best = -1;
    for (int k = lo; k <= hi; k++) {
        if (t->dn[k] <= t->dn[k - 1] && t->dn[k] <= t->dn[k + 1] && (best < 0 || t->dn[k] < t->dn[best])) best = k;
    }
    return best;
}

/*
 * Refina um atraso em taxa cheia: desce por d(L) a partir de L0 até um mínimo local (no máximo
 * ±max_step amostras: o YIN grosso pode errar alguns décimos de por cento em corda inarmônica) e
 * interpola a parábola. Devolve o atraso fracionário, ou −1 se não achou um mínimo de verdade
 * (acordes, ruído: o sinal integrado tem outra periodicidade).
 */
static float refine_full(const tuner_t *t, float lag0, int frame_len, int max_step) {
    int c = (int)lrintf(lag0);
    if (c < 3) return -1.0f;
    int w = frame_len - (c + max_step + 2);
    if (w < 64) return -1.0f;
    float a = diff_at(t->frame, w, c - 1), b = diff_at(t->frame, w, c), d = diff_at(t->frame, w, c + 1);
    for (int step = 0; step < max_step; step++) {
        if (a < b && a <= d) {
            c--;
            d = b;
            b = a;
            a = diff_at(t->frame, w, c - 1);
        } else if (d < b) {
            c++;
            a = b;
            b = d;
            d = diff_at(t->frame, w, c + 1);
        } else {
            return (float)c + parabola(a, b, d);
        }
    }
    return -1.0f;
}

static float median3(const float *h) {
    float a = h[0], b = h[1], c = h[2];
    if (a > b) { float x = a; a = b; b = x; }
    if (b > c) b = c;
    return a > b ? a : b;
}

static void lose_note(tuner_t *t) {
    t->tracking = t->confirm = t->jump_count = 0;
    t->hist_n = 0;
    t->res.active = 0;
}

static void publish(tuner_t *t) {
    tuner_result_t *r = &t->res;
    float m = t->smooth_m;
    if (r->midi < 0 || fabsf(m - (float)r->midi) > NOTE_HYST_ST) r->midi = (int)lrintf(m);
    r->cents = (m - (float)r->midi) * 100.0f;
    r->hz = tuner_midi_to_hz(m, t->cfg.a4);
    r->active = 1;
    int n = t->cfg.n_strings;
    if (n <= 0) {
        r->string_index = -1;
        r->string_cents = 0.0f;
        return;
    }
    int best = 0;
    for (int i = 1; i < n; i++)
        if (fabsf(m - t->cfg.string_midi[i]) < fabsf(m - t->cfg.string_midi[best])) best = i;
    int cur = r->string_index;
    if (cur >= 0 && cur < n && cur != best &&
        fabsf(m - t->cfg.string_midi[cur]) - fabsf(m - t->cfg.string_midi[best]) < STRING_HYST_ST)
        best = cur;
    r->string_index = best;
    r->string_cents = (m - t->cfg.string_midi[best]) * 100.0f;
}

static void track(tuner_t *t, float m) {
    if (!t->tracking) {
        if (t->confirm && fabsf(m - t->last_m) < CONFIRM_ST) {
            t->tracking = 1;
            t->confirm = 0;
            t->jump_count = 0;
            t->smooth_m = m;
            t->hist[0] = t->last_m;
            t->hist[1] = m;
            t->hist_n = 2;
            t->res.midi = -1; /* nota nova: sem histerese da anterior */
            publish(t);
        } else {
            t->confirm = 1;
            t->last_m = m;
        }
        return;
    }
    if (t->hist_n < 3) {
        t->hist[t->hist_n++] = m;
    } else {
        t->hist[0] = t->hist[1];
        t->hist[1] = t->hist[2];
        t->hist[2] = m;
    }
    /* a mediana das 3 últimas só substitui a leitura nova se ela for um pico isolado (> 3 cents da
       mediana): assim a tendência (nota assentando depois do ataque) não ganha atraso */
    float med = m;
    if (t->hist_n == 3) {
        float md = median3(t->hist);
        if (fabsf(m - md) > OUTLIER_ST) med = md;
    }
    float delta = med - t->smooth_m;
    if (fabsf(m - t->smooth_m) > JUMP_ST && fabsf(delta) > JUMP_ST) {
        if (t->jump_count > 0 && fabsf(m - t->jump_m) < CONFIRM_ST) {
            t->smooth_m = m;
            t->hist[0] = t->jump_m;
            t->hist[1] = m;
            t->hist_n = 2;
            t->jump_count = 0;
            t->res.midi = -1;
            publish(t);
        } else {
            t->jump_count = 1;
            t->jump_m = m;
        }
        return;
    }
    if (fabsf(m - t->smooth_m) <= JUMP_ST) t->jump_count = 0;
    if (fabsf(delta) <= JUMP_ST) {
        /* α cresce com o desvio: parado = filtra o tremor; tarraxa girando = acompanha rápido */
        float a = ALPHA_SLOW + ALPHA_GAIN * fabsf(delta) * 100.0f;
        if (a > ALPHA_FAST) a = ALPHA_FAST;
        t->smooth_m += a * delta;
    }
    publish(t);
}

static void analyze(tuner_t *t, int onset) {
    tuner_result_t *r = &t->res;
    r->seq++;
    r->raw_hz = 0.0f;
    const int dec = t->dec;
    const int full = t->dec_frame * dec;
    if (t->ring_fill < full) return;

    /* quadro decimado (mais antigo primeiro), direto do anel */
    int start = t->ring_pos - full;
    if (start < 0) start += TUNER_MAX_FULL_FRAME;
    float *x = t->dec_buf;
    for (int i = 0, k = start; i < t->dec_frame; i++) {
        x[i] = t->ring[k];
        k += dec;
        if (k >= TUNER_MAX_FULL_FRAME) k -= TUNER_MAX_FULL_FRAME;
    }

    /* nível: últimos dec_w pontos */
    double p = 0.0;
    for (int i = t->dec_frame - t->dec_w; i < t->dec_frame; i++) p += (double)x[i] * x[i];
    float power = (float)(p / t->dec_w);
    r->level_db = power > 1e-12f ? 10.0f * log10f(power) : -120.0f;

    if (t->gate_on ? power < t->gate_close : power > t->gate_open) t->gate_on = !t->gate_on;
    if (!t->gate_on) {
        lose_note(t);
        return;
    }
    if (onset) {
        /* ataque: recomeça o rastreamento, mas mantém a leitura anterior na tela até a nova confirmar */
        t->tracking = t->confirm = t->jump_count = 0;
        t->hist_n = 0;
    }

    /* YIN */
    const int w = t->dec_w, maxl = t->max_lag + 1;
    float *d = t->d, *dn = t->dn;
    d[0] = 0.0f;
    dn[0] = 1.0f;
    double run = 0.0;
    for (int tau = 1; tau <= maxl; tau++) {
        d[tau] = diff_at(x, w, tau);
        run += d[tau];
        dn[tau] = run > 0.0 ? (float)(d[tau] * tau / run) : 1.0f;
    }
    int tau = -1;
    for (int k = t->min_lag; k <= t->max_lag; k++) {
        if (dn[k] < YIN_THRESHOLD) {
            while (k + 1 <= t->max_lag && dn[k + 1] < dn[k]) k++;
            tau = k;
            break;
        }
    }
    if (tau == t->max_lag) tau = -1; /* mínimo na borda: período maior que o permitido */
    if (tau < 0) {
        /* menor mínimo local de verdade (a borda não conta: seria uma nota abaixo de fmin) */
        int g = local_min_near(t, t->min_lag, t->max_lag - 1);
        if (g < 0) {
            r->confidence = 0.0f;
            if (++t->miss_count >= MISS_LIMIT) lose_note(t);
            return;
        }
        tau = g;
        for (int div = 4; div >= 2; div--) {
            int c = (int)lrintf((float)g / div);
            if (c < t->min_lag) continue;
            int lm = local_min_near(t, c - 2, c + 2);
            if (lm > 0 && dn[lm] < dn[g] + 0.06f) {
                tau = lm;
                break;
            }
        }
    }
    /* continuidade: metade/dobro do período esperado cede ao esperado se ele também for bom */
    if (t->tracking) {
        float dr = t->cfg.sample_rate / (float)dec;
        float exp_tau = dr / tuner_midi_to_hz(t->smooth_m, t->cfg.a4);
        float ratio = (float)tau / exp_tau;
        if (fabsf(ratio - 0.5f) < 0.03f || fabsf(ratio - 2.0f) < 0.08f || fabsf(ratio - 1.0f / 3.0f) < 0.02f) {
            int span = (int)ceilf(exp_tau * 0.03f) + 1;
            int lm = local_min_near(t, (int)exp_tau - span, (int)exp_tau + span + 1);
            if (lm > 0 && dn[lm] < 0.35f) tau = lm;
        }
    }
    float dp = dn[tau];
    if (dp > MAX_DPRIME) {
        r->confidence = 1.0f - (dp > 1.0f ? 1.0f : dp);
        if (++t->miss_count >= MISS_LIMIT) lose_note(t);
        return;
    }
    t->miss_count = 0;
    r->confidence = 1.0f - dp;

    /* refinamento em taxa cheia, com passa-baixa em 1,25 × f0 (a fundamental domina a curva de d(L):
       parciais altos de corda real são inarmônicos, agudos, e puxariam a leitura para cima; e o ruído
       fora da banda da nota some). O filtro começa ~3,5 ciclos de fc antes do quadro e o começo é descartado (sem
       isso o transitório da partida puxa notas graves ~0,5 cent para cima). */
    float tc = (float)tau + parabola(d[tau - 1], d[tau], d[tau + 1]);
    {
        tuner_biquad_t f1, f2;
        float fc = REF_LP_RATIO * t->cfg.sample_rate / (tc * (float)dec);
        if (fc > 0.4f * t->cfg.sample_rate) fc = 0.4f * t->cfg.sample_rate;
        int warm = (int)(REF_WARM_CYCLES * t->cfg.sample_rate / fc);
        if (warm > t->warm) warm = t->warm;
        int k = start - warm;
        if (k < 0) k += TUNER_MAX_FULL_FRAME;
        biquad_lowpass(&f1, t->cfg.sample_rate, fc, 0.54119610f);
        biquad_lowpass(&f2, t->cfg.sample_rate, fc, 1.30656296f);
        float *fr = t->frame;
        for (int i = 0; i < warm + full; i++) {
            float v = biquad_run(&f2, biquad_run(&f1, t->ring[k]));
            if (i >= warm) fr[i - warm] = v;
            if (++k == TUNER_MAX_FULL_FRAME) k = 0;
        }
    }
    float lag = refine_full(t, tc * (float)dec, full, 2 * dec + (int)(tc * dec * 0.01f));
    if (lag > 0.0f) {
        int kmax = (int)((float)(full - t->dec_w * dec) / lag);
        float lk = kmax >= 2 ? refine_full(t, lag * (float)kmax, full, 3) : -1.0f;
        if (lk > 0.0f) lag = lk / (float)kmax;
    } else {
        lag = tc * (float)dec; /* sem refinamento: fica a estimativa do YIN */
    }
    float hz = t->cfg.sample_rate / lag;
    r->raw_hz = hz;
    track(t, tuner_hz_to_midi(hz, t->cfg.a4));
}

int tuner_push(tuner_t *t, const float *x, int n, int stride) {
    int analyses = 0;
    const float r = t->dc_r;
    for (int i = 0; i < n; i++) {
        float in = x[(long)i * stride];
        float y = in - t->dc_x1 + r * t->dc_y1;
        t->dc_x1 = in;
        t->dc_y1 = y;
        y = biquad_run(&t->lp[0], y);
        y = biquad_run(&t->lp[1], y);
        t->ring[t->ring_pos] = y;
        if (++t->ring_pos == TUNER_MAX_FULL_FRAME) t->ring_pos = 0;
        if (t->ring_fill < TUNER_MAX_FULL_FRAME) t->ring_fill++;
        t->hop_energy += (double)y * y;
        if (++t->since_hop >= t->hop) {
            float hp = (float)(t->hop_energy / t->since_hop);
            int onset = t->prev_hop_power > 0.0f && hp > ONSET_RATIO * t->prev_hop_power && hp > t->gate_open;
            if (t->prev_hop_power <= 0.0f && hp > t->gate_open) onset = 1;
            t->prev_hop_power = hp;
            t->hop_energy = 0.0;
            t->since_hop = 0;
            analyze(t, onset);
            analyses++;
        }
    }
    return analyses;
}
