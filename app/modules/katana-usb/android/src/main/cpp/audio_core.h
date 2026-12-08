/*
 * Núcleo da gravação do áudio USB do Katana, sem libusb nem JNI (compila e é testado no PC com gcc:
 * test/run.sh). A thread USB (produtora) só copia os quadros para o buffer de anel; a thread de escrita
 * (consumidora) mede o nível e, se houver gravação, escreve os WAV. Assim o callback da libusb nunca
 * aloca memória nem faz IO.
 *
 * Captura do amp: 48 kHz, float32, 4 canais intercalados (1/2 = som processado estéreo, 3/4 = guitarra
 * seca, mono duplicado).
 */
#ifndef KATANA_AUDIO_CORE_H
#define KATANA_AUDIO_CORE_H

#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

#define AC_RATE 48000
#define AC_CH 4
#define AC_FRAME (AC_CH * 4) /* bytes por quadro capturado */
#define AC_PATH 512

/* ---------- buffer de anel SPSC (um produtor, um consumidor, sem trava) ---------- */
typedef struct {
  unsigned char *buf;
  size_t cap;          /* potência de 2 (então também múltiplo de AC_FRAME) */
  _Atomic size_t head; /* total de bytes escritos (só o produtor muda); contadores dão a volta */
  _Atomic size_t tail; /* total de bytes lidos (só o consumidor muda) */
} ac_ring;

int ac_ring_init(ac_ring *r, size_t cap); /* 0 = ok */
void ac_ring_free(ac_ring *r);
/* Produtor: copia os n bytes se couberem inteiros (devolve 1); senão não copia nada (devolve 0). */
int ac_ring_write(ac_ring *r, const void *src, size_t n);
size_t ac_ring_readable(ac_ring *r);
/* Consumidor: ponteiro para até `want` bytes contíguos já escritos; devolve quantos. */
size_t ac_ring_peek(ac_ring *r, const unsigned char **p, size_t want);
void ac_ring_consume(ac_ring *r, size_t n);

/* ---------- WAV float 32 bits (WAVE_FORMAT_IEEE_FLOAT, com chunk fact) ---------- */
/* Relógio: janelas de 1 s (por índice de quadro) com o menor (instante − índice/taxa) visto; 8192 janelas
 * ≈ 2,3 h. Serve para dar a cada quadro capturado um instante em CLOCK_MONOTONIC (o mesmo do player). */
#define AC_TIME_WIN AC_RATE
#define AC_TIME_SLOTS 8192

#define AC_WAV_HEADER 58 /* RIFF(12) + fmt(8+18) + fact(12) + data(8) */
void ac_wav_header(unsigned char h[AC_WAV_HEADER], int channels, int rate, uint32_t frames);
/* Maior número de quadros que cabe num WAV (campos de 32 bits) com `channels` canais float. */
uint64_t ac_wav_max_frames(int channels);

typedef struct {
  int ok;          /* 1 = WAV legível */
  int format;      /* 1 PCM, 3 float */
  int channels, rate, bits;
  uint64_t frames; /* quadros de áudio de verdade (pelo tamanho do arquivo, se reparável) */
  long long dataOffset;
  int needsRepair; /* cabeçalho não bate com o tamanho do arquivo (app morreu gravando) */
  int repaired;
  char error[96];
} ac_wav_info;

/* Lê o cabeçalho. Com repair=1 corrige um WAV nosso (fmt+fact+data no início, data no fim) cujo
 * cabeçalho ficou desatualizado: corta o quadro incompleto do fim e reescreve os tamanhos. */
int ac_wav_inspect(const char *path, int repair, ac_wav_info *out);

/* ---------- medidor ---------- */
typedef struct {
  float peak[AC_CH];
  double sumsq[AC_CH];
  uint32_t clips[AC_CH]; /* amostras com |x| >= 1 (0 dBFS) */
  uint32_t n;            /* quadros */
} ac_meter;

void ac_meter_reset(ac_meter *m);
void ac_meter_merge(ac_meter *dst, const ac_meter *src);
double ac_db(double lin); /* dBFS; -150 para silêncio */
double ac_meter_peak_db(const ac_meter *m, int ch);
double ac_meter_rms_db(const ac_meter *m, int ch);

/* ---------- motor (anel + medidor + gravação) ---------- */
enum { AC_LAYOUT_STEREO = 0, AC_LAYOUT_STEREO_DRY = 1, AC_LAYOUT_QUAD = 2 };
enum {
  AC_END_NONE = 0,
  AC_END_USER = 1,    /* stopRecording */
  AC_END_DEVICE = 2,  /* a captura parou sozinha (amp desconectado) */
  AC_END_IO = 3,      /* erro de escrita (armazenamento cheio...) */
  AC_END_LIMIT = 4,   /* limite de 4 GB do WAV */
  AC_END_CAPTURE = 5, /* a captura foi desligada com a gravação ligada */
};

typedef struct {
  char path[2][AC_PATH]; /* path[1] vazio = sem arquivo do seco */
  int channels[2];
  int layout;
  uint64_t frames;
  int reason;           /* AC_END_* */
  char error[160];
  uint32_t lostFrames;  /* quadros descartados por anel cheio durante a gravação */
  uint32_t pktErrors;   /* pacotes isócronos com erro durante a gravação */
  uint64_t startIndex;  /* índice (quadros desde o início da captura) do 1º quadro do WAV */
  double startNs, endNs; /* CLOCK_MONOTONIC (ns) do 1º quadro e do fim do último; NAN = sem relógio */
} ac_result;

typedef struct ac_rec ac_rec;

/* Índices do vetor de status (iguais em KatanaAudio.kt). */
enum {
  AC_S_RECORDING = 0, AC_S_REC_FRAMES, AC_S_FRAMES_IN, AC_S_PACKETS, AC_S_EMPTY, AC_S_PKT_ERRORS,
  AC_S_XFER_ERRORS, AC_S_OVERRUN, AC_S_MISALIGNED, AC_S_ABSURD, AC_S_RING_FRAMES, AC_S_REC_LOST,
  AC_S_REC_PKT_ERRORS, AC_S_USB_DEAD, AC_S_RESULT_SEQ,
  AC_S_PEAK = 15,                /* 4 valores, dBFS (janela desde a última leitura) */
  AC_S_RMS = AC_S_PEAK + AC_CH,  /* 4 valores, dBFS */
  AC_S_CLIPS = AC_S_RMS + AC_CH, /* 4 valores, total desde o início da captura */
  AC_S_COUNT = AC_S_CLIPS + AC_CH,
};

typedef struct {
  ac_ring ring;
  /* contadores do produtor (só a thread USB escreve; uint32 para ser atômico em ABIs de 32 bits) */
  _Atomic uint32_t packets, empty, pktErrors, xferErrors, misaligned, overrunFrames, framesIn;
  _Atomic int usbDead; /* 1 = a captura parou sozinha; o consumidor fecha a gravação */

  pthread_mutex_t mu;
  pthread_cond_t cv;
  /* protegidos por mu */
  ac_meter window;              /* janela do medidor (zerada a cada ac_engine_status) */
  uint32_t clipsTotal[AC_CH];
  uint32_t absurd;
  int armed;                    /* há gravação pedida (pendente ou ativa) */
  ac_rec *pending;              /* gravação aberta, esperando o consumidor adotar */
  int stopReq;
  uint64_t recFrames;           /* cópia de rec->frames para o status */
  uint64_t recStartIndex;       /* cópia de rec->startIndex (gravação adotada pelo consumidor) */
  int recAdopted;               /* a gravação pedida já está sendo escrita */
  uint32_t recLost, recPktErrors;
  ac_result last;
  uint32_t resultSeq;

  /* só o consumidor mexe */
  ac_rec *rec;

  /* Derivação opcional (ex.: afinador): chamada pela thread de escrita com cada bloco de quadros já
   * saneados (float × AC_CH intercalados). Definir depois de ac_engine_init e antes de as threads começarem. */
  void (*tap)(void *ctx, const float *frames, size_t n);
  void *tapCtx;

  /* relógio (produtor escreve com ac_engine_mark_time; o consumidor lê ao fechar a gravação) */
  pthread_mutex_t tmu;
  double timeOff[AC_TIME_SLOTS]; /* menor (instante − índice/taxa) da janela, em ns */
  uint32_t timeWin[AC_TIME_SLOTS]; /* janela guardada no slot + 1 (0 = vazio) */
  uint64_t consumed;             /* só o consumidor: quadros já tirados do anel */
} ac_engine;

int ac_engine_init(ac_engine *e, size_t ringBytes);
/* Produtor, depois de cada transferência: `nowNs` = CLOCK_MONOTONIC agora. O quadro de índice i (contando
 * desde o início da captura) chegou em ≈ i/taxa + menor deslocamento visto na janela de i. */
void ac_engine_mark_time(ac_engine *e, double nowNs);
/* Instante (ns) estimado do quadro de índice `idx`; NAN se não há marcas por perto. */
double ac_engine_index_ns(ac_engine *e, uint64_t idx);
void ac_engine_free(ac_engine *e);

/* Produtor (callback da libusb): um pacote isócrono recebido. Só copia e conta; nunca bloqueia. */
void ac_engine_push(ac_engine *e, const unsigned char *data, int len);

/* Abre os arquivos e arma a gravação; o consumidor começa a escrever no próximo bloco.
 * path1 pode ser NULL/"" (só usado no layout STEREO_DRY). fadeMs = rampa de entrada/saída (0 = sem).
 * Devolve 0 ou -1 com a mensagem em err. */
int ac_engine_start_recording(ac_engine *e, const char *path0, const char *path1, int layout, int fadeMs,
                              char *err, size_t errLen);
/* Pede para parar e espera o consumidor fechar o WAV (até timeoutMs). 0 = ok (out preenchido),
 * 1 = não havia gravação (out = resultado da última), -1 = tempo esgotado. */
int ac_engine_stop_recording(ac_engine *e, int timeoutMs, ac_result *out);

/* Consumidor: processa o que houver no anel. `now` em segundos (relógio monotônico). Devolve quadros. */
size_t ac_engine_consume(ac_engine *e, double now);
/* Consumidor, ao sair: processa o resto e fecha a gravação ativa com `reason`. */
void ac_engine_finish(ac_engine *e, int reason);

/* Qualquer thread: preenche out[AC_S_COUNT] e zera a janela do medidor. */
void ac_engine_status(ac_engine *e, double *out);
void ac_engine_last_result(ac_engine *e, ac_result *out);
/* Qualquer thread: relógio da gravação em andamento (para usar o WAV enquanto cresce, ex. o looper).
 * out[0] = instante (ns) do 1º quadro, out[1] = quadros já escritos, out[2] = instante do fim do último.
 * Devolve 1 se há gravação sendo escrita, senão 0 (out fica NAN/0/NAN). */
int ac_engine_rec_clock(ac_engine *e, double out[3]);
/* JSON do resultado (para o Kotlin). */
void ac_result_json(const ac_result *r, char *buf, size_t len);
void ac_wav_info_json(const ac_wav_info *w, char *buf, size_t len);

#endif
