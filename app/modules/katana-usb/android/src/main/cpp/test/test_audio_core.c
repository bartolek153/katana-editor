/*
 * Testes do núcleo da gravação (audio_core.c) no PC: `sh test/run.sh` (ou `npm run test:native` no app).
 * Opcional: KATANA_RAW=captura.raw usa uma captura real do celular (float32 × 4) como entrada e confere
 * que o WAV de 4 canais sai byte a byte igual.
 */
#include "../audio_core.h"

#include <errno.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

static int fails = 0, checks = 0;
#define CHECK(c, ...) do { checks++; if (!(c)) { fails++; printf("FALHOU %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } while (0)

static char dir[256];

static double now_s(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}

/* quadro sintético f: canal 1 = rampa que dá a volta (detecta perda/duplicação), 2 = −1, 3 = 4 = metade */
static float sig(uint64_t f) { return (float)(f % 4096) / 4096.0f - 0.5f; }
static void make_frames(float *x, uint64_t f0, int n) {
  for (int i = 0; i < n; i++) {
    float v = sig(f0 + i);
    x[i * 4 + 0] = v; x[i * 4 + 1] = -v; x[i * 4 + 2] = v * 0.5f; x[i * 4 + 3] = v * 0.5f;
  }
}

/* empurra `n` quadros em pacotes de 6/7 quadros como o amp manda (8000 pacotes/s) */
static uint64_t g_src = 0;
static void push_frames(ac_engine *e, int n) {
  float pkt[7 * 4];
  while (n > 0) {
    int k = (g_src % 3 == 0) ? 7 : 6;
    if (k > n) k = n;
    make_frames(pkt, g_src, k);
    ac_engine_push(e, (unsigned char *)pkt, k * AC_FRAME);
    g_src += k;
    n -= k;
  }
}

static unsigned char *slurp(const char *path, long *len) {
  FILE *f = fopen(path, "rb");
  if (!f) { *len = -1; return NULL; }
  fseek(f, 0, SEEK_END);
  *len = ftell(f);
  fseek(f, 0, SEEK_SET);
  unsigned char *b = malloc(*len ? *len : 1);
  if (fread(b, 1, *len, f) != (size_t)*len) { free(b); fclose(f); *len = -1; return NULL; }
  fclose(f);
  return b;
}

static uint32_t rd32(const unsigned char *p) { return p[0] | p[1] << 8 | p[2] << 16 | (uint32_t)p[3] << 24; }

/* confere cabeçalho e devolve os floats (data) do WAV */
static float *read_wav(const char *path, int ch, uint64_t *frames) {
  long len;
  unsigned char *b = slurp(path, &len);
  CHECK(b != NULL, "não leu %s", path);
  if (!b) return NULL;
  CHECK(len >= AC_WAV_HEADER, "WAV curto");
  CHECK(!memcmp(b, "RIFF", 4) && !memcmp(b + 8, "WAVE", 4), "RIFF/WAVE");
  CHECK(rd32(b + 4) == (uint32_t)len - 8, "tamanho RIFF %u vs %ld", rd32(b + 4), len - 8);
  CHECK(b[20] == 3 && b[22] == ch, "formato/canais");
  uint32_t data = rd32(b + 54);
  CHECK(data == (uint32_t)(len - AC_WAV_HEADER), "data %u vs %ld", data, len - AC_WAV_HEADER);
  *frames = data / (ch * 4);
  CHECK(rd32(b + 46) == *frames, "fact");
  float *x = malloc(data ? data : 4);
  memcpy(x, b + AC_WAV_HEADER, data);
  free(b);
  return x;
}

/* rampa contínua no canal `c` de x (passo 1/4096, dá a volta) = nenhum quadro perdido ou repetido */
static int continuous(const float *x, int ch, uint64_t frames, int c, float scale) {
  for (uint64_t i = 1; i < frames; i++) {
    float d = x[i * ch + c] / scale - x[(i - 1) * ch + c] / scale;
    if (fabsf(d - 1.0f / 4096) > 1e-5f && fabsf(d + 1.0f - 1.0f / 4096) > 1e-5f) {
      printf("  descontinuidade no quadro %llu: %f -> %f\n", (unsigned long long)i, x[(i - 1) * ch + c], x[i * ch + c]);
      return 0;
    }
  }
  return 1;
}

static void test_ring(void) {
  ac_ring r;
  CHECK(ac_ring_init(&r, 100) != 0, "capacidade não potência de 2 deveria falhar");
  CHECK(ac_ring_init(&r, 64) == 0, "init");
  unsigned char a[48], out[64];
  for (int i = 0; i < 48; i++) a[i] = (unsigned char)i;
  CHECK(ac_ring_write(&r, a, 48), "escreve 48");
  CHECK(!ac_ring_write(&r, a, 32), "não cabe: não escreve nada");
  CHECK(ac_ring_readable(&r) == 48, "48 legíveis");
  const unsigned char *p;
  size_t n = ac_ring_peek(&r, &p, 32);
  CHECK(n == 32 && p[0] == 0 && p[31] == 31, "peek");
  ac_ring_consume(&r, 32);
  CHECK(ac_ring_write(&r, a, 48), "escreve dando a volta");
  size_t got = 0;
  while ((n = ac_ring_peek(&r, &p, 64)) > 0) { memcpy(out + got, p, n); got += n; ac_ring_consume(&r, n); }
  CHECK(got == 64, "lê 64 (%zu)", got);
  CHECK(out[0] == 32 && out[15] == 47 && out[16] == 0 && out[63] == 47, "ordem preservada na volta");
  /* contadores dando a volta no size_t */
  atomic_store(&r.head, (size_t)-16);
  atomic_store(&r.tail, (size_t)-16);
  CHECK(ac_ring_write(&r, a, 48) && ac_ring_readable(&r) == 48, "overflow do contador");
  ac_ring_free(&r);
}

static void test_wav_header(void) {
  unsigned char h[AC_WAV_HEADER];
  ac_wav_header(h, 2, 48000, 480000);
  CHECK(!memcmp(h, "RIFF", 4) && rd32(h + 4) == 50 + 3840000, "RIFF");
  CHECK(rd32(h + 16) == 18 && h[20] == 3 && h[22] == 2 && rd32(h + 24) == 48000, "fmt");
  CHECK(rd32(h + 28) == 384000 && h[32] == 8 && h[34] == 32, "byte rate/align/bits");
  CHECK(!memcmp(h + 38, "fact", 4) && rd32(h + 46) == 480000, "fact");
  CHECK(!memcmp(h + 50, "data", 4) && rd32(h + 54) == 3840000, "data");
  CHECK(ac_wav_max_frames(4) * 16 + AC_WAV_HEADER <= 0xFFFFFFFFull, "limite 4 GB");
}

static void test_meter(void) {
  ac_engine e;
  ac_engine_init(&e, 1 << 17);
  float x[4800 * 4];
  for (int i = 0; i < 4800; i++) {
    float v = 0.5f * sinf(2 * (float)M_PI * 1000 * i / 48000.0f);
    x[i * 4] = v; x[i * 4 + 1] = v * 0.1f; x[i * 4 + 2] = 0; x[i * 4 + 3] = (i == 10) ? NAN : 1.5f;
  }
  for (int i = 0; i < 4800; i += 6) ac_engine_push(&e, (unsigned char *)(x + i * 4), 6 * AC_FRAME);
  ac_engine_consume(&e, 0);
  double s[AC_S_COUNT];
  ac_engine_status(&e, s);
  CHECK(fabs(s[AC_S_PEAK] - (-6.02)) < 0.05, "pico canal 1 %.2f", s[AC_S_PEAK]);
  CHECK(fabs(s[AC_S_RMS] - (-9.03)) < 0.05, "RMS canal 1 %.2f", s[AC_S_RMS]);
  CHECK(fabs(s[AC_S_PEAK + 1] - (-26.02)) < 0.05, "pico canal 2 %.2f", s[AC_S_PEAK + 1]);
  CHECK(s[AC_S_PEAK + 2] == -150 && s[AC_S_RMS + 2] == -150, "silêncio = -150");
  CHECK(s[AC_S_CLIPS + 3] == 4799 && s[AC_S_ABSURD] == 1, "clips %g absurdos %g", s[AC_S_CLIPS + 3], s[AC_S_ABSURD]);
  CHECK(s[AC_S_FRAMES_IN] == 4800 && s[AC_S_PACKETS] == 800, "contadores");
  ac_engine_status(&e, s);
  CHECK(s[AC_S_PEAK] == -150, "janela zerada depois da leitura");
  ac_engine_free(&e);
}

/* grava com captura contínua (inicia/para no meio do fluxo) e confere que não falta nem sobra quadro */
static void test_record(int layout, int fadeMs) {
  ac_engine e;
  ac_engine_init(&e, 1 << 20);
  char p0[300], p1[300], err[200];
  snprintf(p0, sizeof p0, "%s/rec_%d_%d.wav", dir, layout, fadeMs);
  snprintf(p1, sizeof p1, "%s/rec_%d_%d_seco.wav", dir, layout, fadeMs);
  g_src = 12345;
  push_frames(&e, 4000);
  ac_engine_consume(&e, 0);
  CHECK(ac_engine_start_recording(&e, p0, p1, layout, fadeMs, err, sizeof err) == 0, "start: %s", err);
  CHECK(ac_engine_start_recording(&e, p0, p1, layout, fadeMs, err, sizeof err) != 0, "segundo start deveria falhar");
  uint64_t first = g_src; /* o consumidor adota no próximo bloco: grava a partir daqui */
  for (int k = 0; k < 100; k++) { push_frames(&e, 1000 + k); ac_engine_consume(&e, k * 0.01); }
  /* pedido de parada vindo "de outra thread": aqui simulamos com stopReq direto e o consumidor */
  pthread_mutex_lock(&e.mu);
  e.stopReq = 1;
  pthread_mutex_unlock(&e.mu);
  push_frames(&e, 50); /* já no anel quando o pedido chega */
  ac_engine_consume(&e, 1.0);
  for (int k = 0; k < 10; k++) { push_frames(&e, 100); ac_engine_consume(&e, 1.0 + k * 0.001); }
  ac_result res;
  CHECK(ac_engine_stop_recording(&e, 100, &res) == 1, "já parou: devolve a última");
  CHECK(res.reason == AC_END_USER && !res.error[0], "motivo %d erro %s", res.reason, res.error);
  CHECK(res.startIndex == first - 12345, "startIndex %llu esperado %llu", (unsigned long long)res.startIndex,
        (unsigned long long)(first - 12345));
  CHECK(isnan(res.startNs) && isnan(res.endNs), "sem marcas de tempo: startNs/endNs NAN");
  uint64_t fade = (uint64_t)fadeMs * 48;
  uint64_t expected = 0;
  for (int k = 0; k < 100; k++) expected += 1000 + k;
  expected += 50 + fade;
  CHECK(res.frames == expected, "quadros %llu esperado %llu", (unsigned long long)res.frames, (unsigned long long)expected);
  int ch = layout == AC_LAYOUT_QUAD ? 4 : 2;
  uint64_t frames;
  float *x = read_wav(p0, ch, &frames);
  CHECK(frames == res.frames, "WAV tem %llu", (unsigned long long)frames);
  if (x) {
    uint64_t a = fade, b = frames - fade; /* fora das rampas: amostras exatas */
    int exact = 1;
    for (uint64_t i = a; i < b && exact; i++) {
      float v = sig(first + i);
      if (x[i * ch] != v || x[i * ch + 1] != -v) exact = 0;
      if (ch == 4 && (x[i * ch + 2] != v * 0.5f || x[i * ch + 3] != v * 0.5f)) exact = 0;
    }
    CHECK(exact, "amostras iguais à fonte (layout %d)", layout);
    if (!fadeMs) CHECK(continuous(x, ch, frames, 0, 1), "contínuo");
    if (fadeMs) {
      float v0 = sig(first);
      CHECK(fabsf(x[0] - v0 * 0.5f / fade) < 1e-6f, "rampa de entrada começa perto de 0 (%f)", x[0]);
      uint64_t L = frames - 1;
      CHECK(fabsf(x[L * ch]) <= fabsf(sig(first + L)) * 1.0f / fade + 1e-6f, "rampa de saída termina perto de 0");
      CHECK(fabsf(x[(fade / 2) * ch]) < fabsf(sig(first + fade / 2)) * 0.6f, "meio da rampa ~0,5");
    }
    free(x);
  }
  if (layout == AC_LAYOUT_STEREO_DRY) {
    float *d = read_wav(p1, 1, &frames);
    CHECK(frames == res.frames, "seco tem os mesmos quadros");
    if (d && !fadeMs) CHECK(continuous(d, 1, frames, 0, 0.5f), "seco contínuo");
    if (d) CHECK(d[frames / 2] == sig(first + frames / 2) * 0.5f, "seco = canal 3");
    free(d);
  } else {
    CHECK(access(p1, F_OK) != 0, "sem arquivo do seco neste layout");
  }
  ac_engine_free(&e);
}

static void test_device_lost(void) {
  ac_engine e;
  ac_engine_init(&e, 1 << 22);
  char p0[300], err[200];
  snprintf(p0, sizeof p0, "%s/perdido.wav", dir);
  CHECK(ac_engine_start_recording(&e, p0, NULL, AC_LAYOUT_STEREO, 0, err, sizeof err) == 0, "start: %s", err);
  push_frames(&e, 48000 * 2 + 100);
  ac_engine_consume(&e, 0);
  atomic_store(&e.usbDead, 1);
  ac_engine_consume(&e, 0.1);
  ac_result res;
  ac_engine_last_result(&e, &res);
  CHECK(res.reason == AC_END_DEVICE && res.frames == 48000 * 2 + 100, "motivo %d quadros %llu", res.reason, (unsigned long long)res.frames);
  uint64_t frames;
  free(read_wav(p0, 2, &frames));
  CHECK(frames == 96100, "WAV válido depois de perder o amp");
  CHECK(ac_engine_start_recording(&e, p0, NULL, AC_LAYOUT_STEREO, 0, err, sizeof err) != 0, "não grava com a captura morta");
  ac_engine_free(&e);
}

/* app morre gravando: cabeçalho fica velho (atualizado a cada 1 s); inspecionar/reparar recupera tudo */
static void test_repair(void) {
  ac_engine e;
  ac_engine_init(&e, 1 << 21);
  char p0[300], err[200];
  snprintf(p0, sizeof p0, "%s/morto.wav", dir);
  CHECK(ac_engine_start_recording(&e, p0, NULL, AC_LAYOUT_STEREO, 0, err, sizeof err) == 0, "start");
  for (int k = 0; k < 25; k++) { push_frames(&e, 4800); ac_engine_consume(&e, 0); } /* 2,5 s */
  /* "morre": copia o arquivo como está agora (cabeçalho velho) e acrescenta um quadro incompleto */
  long ln0;
  unsigned char *snap = slurp(p0, &ln0);
  snprintf(p0, sizeof p0, "%s/morto_copia.wav", dir);
  FILE *f = fopen(p0, "wb");
  fwrite(snap, 1, ln0, f);
  fwrite("\1\2\3", 1, 3, f);
  fclose(f);
  free(snap);
  ac_engine_finish(&e, AC_END_USER);
  ac_wav_info w;
  CHECK(ac_wav_inspect(p0, 0, &w) == 0 && w.ok, "inspeciona: %s", w.error);
  CHECK(w.needsRepair && w.frames == 120000, "precisa reparar, %llu quadros", (unsigned long long)w.frames);
  long len;
  unsigned char *b = slurp(p0, &len);
  CHECK(rd32(b + 54) == 96000 * 8, "cabeçalho velho = último segundo inteiro (%u)", rd32(b + 54));
  free(b);
  CHECK(ac_wav_inspect(p0, 1, &w) == 0 && w.repaired && !w.needsRepair, "repara: %s", w.error);
  uint64_t frames;
  float *x = read_wav(p0, 2, &frames);
  CHECK(frames == 120000, "reparado com %llu", (unsigned long long)frames);
  if (x) CHECK(continuous(x, 2, frames, 0, 1), "contínuo depois de reparar");
  free(x);
  CHECK(ac_wav_inspect(p0, 1, &w) == 0 && !w.needsRepair && !w.repaired, "já estava bom");
  /* não é WAV */
  char bad[300];
  snprintf(bad, sizeof bad, "%s/nao.wav", dir);
  f = fopen(bad, "wb"); fputs("oi", f); fclose(f);
  CHECK(ac_wav_inspect(bad, 1, &w) != 0 && !w.ok, "rejeita lixo");
  ac_engine_free(&e);
}

static void test_overrun(void) {
  ac_engine e;
  ac_engine_init(&e, 1024); /* 64 quadros */
  push_frames(&e, 70);
  double s[AC_S_COUNT];
  ac_engine_status(&e, s);
  CHECK(s[AC_S_OVERRUN] > 0 && s[AC_S_FRAMES_IN] + s[AC_S_OVERRUN] == 70, "anel cheio conta perdidos");
  unsigned char odd[20] = {0};
  ac_engine_push(&e, odd, 20);
  ac_engine_push(&e, odd, 0);
  ac_engine_status(&e, s);
  CHECK(s[AC_S_MISALIGNED] == 1 && s[AC_S_EMPTY] == 1, "desalinhado/vazio");
  ac_result res;
  CHECK(ac_engine_stop_recording(&e, 10, &res) == 1, "parar sem gravar");
  ac_engine_free(&e);
}

/* ---- com threads de verdade: produtor no ritmo do amp, consumidor, start/stop da thread principal ---- */
typedef struct { ac_engine *e; _Atomic int quit; } thr_ctx;

static void *producer(void *arg) {
  thr_ctx *c = arg;
  while (!c->quit) {
    push_frames(c->e, 48); /* 1 ms */
    struct timespec ts = {0, 1000000};
    nanosleep(&ts, NULL);
  }
  return NULL;
}

static void *consumer(void *arg) {
  thr_ctx *c = arg;
  while (!c->quit) {
    if (!ac_engine_consume(c->e, now_s())) { struct timespec ts = {0, 3000000}; nanosleep(&ts, NULL); }
  }
  ac_engine_finish(c->e, AC_END_CAPTURE);
  return NULL;
}

static void test_threads(void) {
  ac_engine e;
  ac_engine_init(&e, 1 << 22);
  thr_ctx c = {&e, 0};
  g_src = 0;
  pthread_t tp, tc;
  pthread_create(&tp, NULL, producer, &c);
  pthread_create(&tc, NULL, consumer, &c);
  char p0[300], p1[300], err[200];
  for (int take = 0; take < 3; take++) {
    usleep(100000);
    snprintf(p0, sizeof p0, "%s/thr_%d.wav", dir, take);
    snprintf(p1, sizeof p1, "%s/thr_%d_seco.wav", dir, take);
    CHECK(ac_engine_start_recording(&e, p0, p1, AC_LAYOUT_STEREO_DRY, take == 2 ? 3 : 0, err, sizeof err) == 0, "start %s", err);
    usleep(300000);
    ac_result res;
    int rc = ac_engine_stop_recording(&e, 2000, &res);
    CHECK(rc == 0 && res.reason == AC_END_USER, "stop rc %d motivo %d", rc, res.reason);
    CHECK(res.lostFrames == 0 && res.frames > 48000 * 0.2, "quadros %llu perdidos %u", (unsigned long long)res.frames, res.lostFrames);
    uint64_t fr, fr2;
    float *x = read_wav(p0, 2, &fr);
    float *d = read_wav(p1, 1, &fr2);
    CHECK(fr == res.frames && fr2 == res.frames, "tamanhos");
    if (x && take < 2) CHECK(continuous(x, 2, fr, 0, 1), "contínuo com threads");
    free(x);
    free(d);
  }
  /* desligar a captura no meio de uma gravação fecha o WAV */
  snprintf(p0, sizeof p0, "%s/thr_fim.wav", dir);
  CHECK(ac_engine_start_recording(&e, p0, NULL, AC_LAYOUT_QUAD, 0, err, sizeof err) == 0, "start %s", err);
  usleep(100000);
  c.quit = 1;
  pthread_join(tp, NULL);
  pthread_join(tc, NULL);
  ac_result res;
  ac_engine_last_result(&e, &res);
  CHECK(res.reason == AC_END_CAPTURE && res.frames > 0, "motivo %d", res.reason);
  uint64_t fr;
  free(read_wav(p0, 4, &fr));
  CHECK(fr == res.frames, "WAV fechado ao desligar");
  char js[2048];
  ac_result_json(&res, js, sizeof js);
  CHECK(strstr(js, "\"reason\":\"capture\"") && strstr(js, "\"channels\":4"), "json %s", js);
  ac_engine_free(&e);
}

/* captura real do celular (opcional): WAV de 4 canais = bytes crus */
static void test_real(const char *raw) {
  long len;
  unsigned char *b = slurp(raw, &len);
  if (!b) { printf("(sem %s, pulando teste com captura real)\n", raw); return; }
  len -= len % AC_FRAME;
  ac_engine e;
  ac_engine_init(&e, 1 << 22);
  char p0[300], err[200];
  snprintf(p0, sizeof p0, "%s/real.wav", dir);
  CHECK(ac_engine_start_recording(&e, p0, NULL, AC_LAYOUT_QUAD, 0, err, sizeof err) == 0, "start");
  long off = 0;
  int k = 0;
  while (off < len) {
    int n = ((k++ % 3) ? 6 : 7) * AC_FRAME;
    if (off + n > len) n = (int)(len - off);
    ac_engine_push(&e, b + off, n);
    off += n;
    if (k % 64 == 0) ac_engine_consume(&e, 0);
  }
  ac_engine_finish(&e, AC_END_USER);
  long wl;
  unsigned char *w = slurp(p0, &wl);
  CHECK(wl == len + AC_WAV_HEADER && !memcmp(w + AC_WAV_HEADER, b, len), "WAV 4 canais = captura crua (%ld bytes)", len);
  double s[AC_S_COUNT];
  ac_engine_status(&e, s);
  printf("captura real: %.2f s, pico %.1f/%.1f/%.1f/%.1f dBFS, absurdos %g\n", len / 16.0 / 48000, s[AC_S_PEAK],
         s[AC_S_PEAK + 1], s[AC_S_PEAK + 2], s[AC_S_PEAK + 3], s[AC_S_ABSURD]);
  free(w);
  free(b);
  ac_engine_free(&e);
}

/* Relógio: transferências de 8 pacotes de 48 quadros (8 ms) com atraso de agendamento aleatório; o instante
 * de cada quadro deve sair pelo menor deslocamento, independente do atraso. */
static void test_time(void) {
  ac_engine e;
  ac_engine_init(&e, 1 << 22);
  CHECK(isnan(ac_engine_index_ns(&e, 0)), "sem marcas: NAN");
  const double t0 = 5e12; /* instante em que chegou o quadro 0 (ns) */
  const double ppm = 20e-6; /* relógio do amp um pouco mais rápido que o do sistema */
  unsigned seed = 7;
  double maxJitter = 0;
  for (int k = 0; k < 48000 * 30 / 384; k++) { /* 30 s */
    push_frames(&e, 384);
    ac_engine_consume(&e, 0);
    uint64_t n = (uint64_t)(k + 1) * 384;
    seed = seed * 1103515245u + 12345u;
    double jitter = (seed >> 16) % 3000 * 1e3; /* 0–3 ms de atraso até a callback rodar */
    if (k % 50 == 0) jitter += 20e6; /* às vezes 20 ms */
    if (jitter > maxJitter) maxJitter = jitter;
    ac_engine_mark_time(&e, t0 + (double)n * 1e9 / 48000 * (1 - ppm) + jitter);
  }
  double worst = 0;
  for (uint64_t i = 48000; i < 48000 * 29; i += 4801) {
    double want = t0 + (double)i * 1e9 / 48000 * (1 - ppm);
    double err = fabs(ac_engine_index_ns(&e, i) - want);
    if (err > worst) worst = err;
  }
  CHECK(worst < 0.2e6, "erro do instante %.3f ms (jitter até %.1f ms)", worst / 1e6, maxJitter / 1e6);
  CHECK(isnan(ac_engine_index_ns(&e, 48000ull * 40)), "longe das marcas: NAN");

  /* relógio da gravação em andamento (looper): bate com o resultado ao parar */
  double rc[3];
  CHECK(ac_engine_rec_clock(&e, rc) == 0 && isnan(rc[0]), "sem gravação: rec_clock 0");
  char err[200], path[600];
  snprintf(path, sizeof path, "%s/relogio.wav", dir);
  CHECK(ac_engine_start_recording(&e, path, NULL, AC_LAYOUT_STEREO, 0, err, sizeof err) == 0, "gravar: %s", err);
  CHECK(ac_engine_rec_clock(&e, rc) == 0, "pedida mas não adotada: 0");
  uint64_t base = 48000ull * 30 / 384 * 384;
  for (int k = 0; k < 250; k++) { /* 2 s */
    push_frames(&e, 384);
    ac_engine_consume(&e, 0);
    ac_engine_mark_time(&e, t0 + (double)(base + (uint64_t)(k + 1) * 384) * 1e9 / 48000 * (1 - ppm));
  }
  CHECK(ac_engine_rec_clock(&e, rc) == 1, "gravando: rec_clock 1");
  CHECK(rc[1] == 250 * 384, "quadros escritos %.0f", rc[1]);
  double want0 = t0 + (double)base * 1e9 / 48000 * (1 - ppm);
  CHECK(fabs(rc[0] - want0) < 0.2e6, "início %.3f ms fora", (rc[0] - want0) / 1e6);
  CHECK(fabs((rc[2] - rc[0]) - rc[1] * 1e9 / 48000 * (1 - ppm)) < 0.2e6, "fim − início");
  ac_result res;
  ac_engine_stop_recording(&e, 0, &res); /* sem thread consumidora: só pede; o finish fecha */
  ac_engine_finish(&e, AC_END_USER);
  ac_engine_last_result(&e, &res);
  CHECK(fabs(res.startNs - rc[0]) < 1, "startNs ao parar = rec_clock");
  CHECK(ac_engine_rec_clock(&e, rc) == 0, "parou: rec_clock 0");
  ac_engine_free(&e);
}

int main(void) {
  snprintf(dir, sizeof dir, "%s/katana_audio_test_XXXXXX", getenv("TMPDIR") ? getenv("TMPDIR") : "/tmp");
  if (!mkdtemp(dir)) { perror("mkdtemp"); return 2; }
  test_ring();
  test_wav_header();
  test_meter();
  test_record(AC_LAYOUT_STEREO, 0);
  test_record(AC_LAYOUT_STEREO_DRY, 0);
  test_record(AC_LAYOUT_QUAD, 0);
  test_record(AC_LAYOUT_STEREO_DRY, 5);
  test_device_lost();
  test_repair();
  test_overrun();
  test_threads();
  test_time();
  if (getenv("KATANA_RAW")) test_real(getenv("KATANA_RAW"));
  printf("%d verificações, %d falhas (arquivos em %s)\n", checks, fails, dir);
  return fails ? 1 : 0;
}
