/*
 * Motor do afinador (detecção da fundamental da guitarra seca do Katana, canal 3 da captura USB).
 *
 * Roda no lado nativo, na mesma thread que recebe o áudio USB: o JS só recebe o resultado
 * (~31 eventos/s), nunca as amostras. C puro (C99), sem dependências, sem alocação: toda a memória
 * fica dentro de tuner_t (≈ 75 KB), que o chamador aloca uma vez (estático ou malloc no início).
 *
 * Algoritmo (detalhes em tuner.c):
 *   48 kHz → filtro (DC + passa-baixa Butterworth 4ª ordem, 2 kHz) → YIN em 12 kHz (decimação 4)
 *   para achar o período → refinamento do período em 48 kHz (passa-baixa em 1,25 × f0, interpolação
 *   parabólica, vários períodos) → gate de nível com histerese → suavização adaptativa em cents →
 *   nota com histerese.
 *
 * Uso (thread de áudio):
 *   static tuner_t t;
 *   tuner_config_t cfg; tuner_default_config(&cfg);   // 48 kHz, A4 = 440, cromático
 *   tuner_init(&t, &cfg);
 *   // a cada pacote USB: quadros intercalados float32 × 4 canais; canal 3 = índice 2
 *   if (tuner_push(&t, buf + 2, quadros, 4)) {           // > 0 = há leitura nova
 *       tuner_result_t r; tuner_result(&t, &r);          // copia (barato) e manda ao JS
 *   }
 * tuner_push e tuner_result devem ser chamados da mesma thread (ou com trava do chamador).
 * Trocar A4 / afinação: tuner_set_reference / tuner_set_tuning (mesma thread, ou recriar).
 */
#ifndef KATANA_TUNER_H
#define KATANA_TUNER_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define TUNER_MAX_STRINGS 8

/* Limites internos (memória fixa). Com os padrões: quadro de 720 amostras em 12 kHz. */
#define TUNER_MAX_DEC_FRAME 1024 /* amostras decimadas por quadro de análise */
#define TUNER_MAX_DEC_LAG 512
#define TUNER_MAX_DECIMATE 4
#define TUNER_MAX_FULL_FRAME (TUNER_MAX_DEC_FRAME * TUNER_MAX_DECIMATE * 2)

typedef struct {
    float sample_rate;   /* Hz da entrada (48000) */
    float a4;            /* referência, 430–450 Hz (padrão 440) */
    float fmin, fmax;    /* faixa procurada (padrão 50–1400 Hz: Drop A de 7 cordas até casa 24 da E aguda) */
    float gate_db;       /* abre acima deste nível RMS (dBFS); fecha 6 dB abaixo. Padrão −65 (ruído do
                            canal seco ~−90; nota palhetada −35 a −50) */
    float hop_ms;        /* intervalo entre análises (padrão 32 ms ≈ 31 leituras/s) */
    int n_strings;       /* 0 = cromático; senão notas-alvo (MIDI, aceita fração) em string_midi */
    float string_midi[TUNER_MAX_STRINGS];
} tuner_config_t;

typedef struct {
    int active;          /* 1 = há nota sendo lida agora; 0 = sem sinal (campos abaixo guardam a última) */
    float hz;            /* frequência suavizada */
    float raw_hz;        /* estimativa crua da última análise (0 se não houve) */
    int midi;            /* nota mais próxima (69 = A4), com histerese; −1 se nunca houve leitura */
    float cents;         /* desvio suavizado da nota, −50..+50 (até ±60 pela histerese) */
    float confidence;    /* 0..1 (1 − d' do YIN na última análise com período) */
    float level_db;      /* nível RMS do quadro (dBFS, entrada filtrada) */
    int string_index;    /* corda mais próxima da afinação; −1 no cromático */
    float string_cents;  /* desvio em relação a essa corda (pode passar de ±100) */
    uint32_t seq;        /* número da análise (cresce a cada análise, com ou sem sinal) */
} tuner_result_t;

typedef struct {
    float b0, b1, b2, a1, a2, z1, z2;
} tuner_biquad_t;

typedef struct {
    tuner_config_t cfg;
    /* parâmetros derivados */
    int dec, dec_frame, dec_w, min_lag, max_lag, hop, warm;
    float gate_open, gate_close; /* em potência linear (RMS²) */
    /* filtro */
    float dc_x1, dc_y1, dc_r;
    tuner_biquad_t lp[2];
    /* anel com a entrada filtrada em taxa cheia (quadro + aquecimento do filtro do refinamento) */
    float ring[TUNER_MAX_FULL_FRAME];
    int ring_pos, ring_fill, since_hop;
    double hop_energy;
    float prev_hop_power;
    /* área de trabalho */
    float frame[TUNER_MAX_FULL_FRAME];
    float dec_buf[TUNER_MAX_DEC_FRAME];
    float d[TUNER_MAX_DEC_LAG + 2];
    float dn[TUNER_MAX_DEC_LAG + 2];
    /* rastreamento */
    int gate_on, tracking, confirm, jump_count, miss_count;
    float hist[3];
    int hist_n;
    float smooth_m, last_m, jump_m;
    tuner_result_t res;
} tuner_t;

void tuner_default_config(tuner_config_t *cfg);
/* 0 = ok; −1 = configuração fora dos limites internos. */
int tuner_init(tuner_t *t, const tuner_config_t *cfg);
void tuner_reset(tuner_t *t);
void tuner_set_reference(tuner_t *t, float a4);
void tuner_set_tuning(tuner_t *t, const float *string_midi, int n_strings);
/* Empurra n quadros (x[0], x[stride], …). Devolve quantas análises novas aconteceram. */
int tuner_push(tuner_t *t, const float *x, int n, int stride);
void tuner_result(const tuner_t *t, tuner_result_t *out);
/* Utilitários */
float tuner_hz_to_midi(float hz, float a4);
float tuner_midi_to_hz(float midi, float a4);
/* "E2", "C#4"… em buf (≥ 5 bytes). */
void tuner_note_name(int midi, char *buf);

#ifdef __cplusplus
}
#endif
#endif
