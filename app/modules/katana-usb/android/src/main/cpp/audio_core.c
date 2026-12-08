/* Núcleo da gravação (ver audio_core.h). Sem libusb/JNI: testado no PC com test/run.sh. */
#include "audio_core.h"

#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define CHUNK_FRAMES 1024
#define HEADER_EVERY AC_RATE /* reescreve os tamanhos no cabeçalho a cada 1 s gravado */
#define STOP_GRACE_S 0.5     /* parando: espera no máximo isso pelos quadros da rampa de saída */

/* ================= anel ================= */

int ac_ring_init(ac_ring *r, size_t cap) {
  memset(r, 0, sizeof *r);
  if (cap < AC_FRAME || (cap & (cap - 1))) return -1;
  r->buf = (unsigned char *)malloc(cap);
  if (!r->buf) return -1;
  r->cap = cap;
  atomic_init(&r->head, 0);
  atomic_init(&r->tail, 0);
  return 0;
}

void ac_ring_free(ac_ring *r) {
  free(r->buf);
  r->buf = NULL;
  r->cap = 0;
}

int ac_ring_write(ac_ring *r, const void *src, size_t n) {
  size_t head = atomic_load_explicit(&r->head, memory_order_relaxed);
  size_t tail = atomic_load_explicit(&r->tail, memory_order_acquire);
  if (n > r->cap - (head - tail)) return 0;
  size_t off = head & (r->cap - 1);
  size_t first = r->cap - off < n ? r->cap - off : n;
  memcpy(r->buf + off, src, first);
  if (n > first) memcpy(r->buf, (const unsigned char *)src + first, n - first);
  atomic_store_explicit(&r->head, head + n, memory_order_release);
  return 1;
}

size_t ac_ring_readable(ac_ring *r) {
  size_t head = atomic_load_explicit(&r->head, memory_order_acquire);
  size_t tail = atomic_load_explicit(&r->tail, memory_order_relaxed);
  return head - tail;
}

size_t ac_ring_peek(ac_ring *r, const unsigned char **p, size_t want) {
  size_t head = atomic_load_explicit(&r->head, memory_order_acquire);
  size_t tail = atomic_load_explicit(&r->tail, memory_order_relaxed);
  size_t avail = head - tail;
  size_t off = tail & (r->cap - 1);
  size_t n = r->cap - off; /* contíguo até o fim do buffer */
  if (n > avail) n = avail;
  if (n > want) n = want;
  *p = r->buf + off;
  return n;
}

void ac_ring_consume(ac_ring *r, size_t n) {
  size_t tail = atomic_load_explicit(&r->tail, memory_order_relaxed);
  atomic_store_explicit(&r->tail, tail + n, memory_order_release);
}

/* ================= WAV ================= */

static void put16(unsigned char *p, unsigned v) { p[0] = v & 0xFF; p[1] = (v >> 8) & 0xFF; }
static void put32(unsigned char *p, uint32_t v) {
  p[0] = v & 0xFF; p[1] = (v >> 8) & 0xFF; p[2] = (v >> 16) & 0xFF; p[3] = (v >> 24) & 0xFF;
}
static uint32_t get32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static unsigned get16(const unsigned char *p) { return (unsigned)p[0] | ((unsigned)p[1] << 8); }

void ac_wav_header(unsigned char h[AC_WAV_HEADER], int channels, int rate, uint32_t frames) {
  uint32_t data = frames * (uint32_t)channels * 4;
  memcpy(h, "RIFF", 4);
  put32(h + 4, AC_WAV_HEADER - 8 + data);
  memcpy(h + 8, "WAVE", 4);
  memcpy(h + 12, "fmt ", 4);
  put32(h + 16, 18);
  put16(h + 20, 3); /* WAVE_FORMAT_IEEE_FLOAT */
  put16(h + 22, (unsigned)channels);
  put32(h + 24, (uint32_t)rate);
  put32(h + 28, (uint32_t)rate * (uint32_t)channels * 4);
  put16(h + 32, (unsigned)channels * 4);
  put16(h + 34, 32);
  put16(h + 36, 0); /* cbSize */
  memcpy(h + 38, "fact", 4);
  put32(h + 42, 4);
  put32(h + 46, frames);
  memcpy(h + 50, "data", 4);
  put32(h + 54, data);
}

uint64_t ac_wav_max_frames(int channels) {
  return (0xFFFFFFFFull - AC_WAV_HEADER) / ((uint64_t)channels * 4);
}

int ac_wav_inspect(const char *path, int repair, ac_wav_info *w) {
  memset(w, 0, sizeof *w);
  int fd = open(path, repair ? O_RDWR | O_CLOEXEC : O_RDONLY | O_CLOEXEC);
  if (fd < 0) { snprintf(w->error, sizeof w->error, "abrir: %s", strerror(errno)); return -1; }
  struct stat st;
  if (fstat(fd, &st) != 0) { snprintf(w->error, sizeof w->error, "fstat: %s", strerror(errno)); close(fd); return -1; }
  long long size = (long long)st.st_size;
  unsigned char h[12];
  if (pread(fd, h, 12, 0) != 12 || memcmp(h, "RIFF", 4) || memcmp(h + 8, "WAVE", 4)) {
    snprintf(w->error, sizeof w->error, "não é WAV");
    close(fd);
    return -1;
  }
  long long pos = 12, dataSize = -1;
  int fmtSize = 0;
  while (pos + 8 <= size) {
    unsigned char c[8];
    if (pread(fd, c, 8, pos) != 8) break;
    uint32_t len = get32(c + 4);
    if (!memcmp(c, "fmt ", 4)) {
      unsigned char f[16];
      if (len < 16 || pread(fd, f, 16, pos + 8) != 16) break;
      fmtSize = (int)len;
      w->format = (int)get16(f);
      w->channels = (int)get16(f + 2);
      w->rate = (int)get32(f + 4);
      w->bits = (int)get16(f + 14);
    } else if (!memcmp(c, "data", 4)) {
      w->dataOffset = pos + 8;
      dataSize = len;
      break;
    }
    pos += 8 + (long long)len + (len & 1);
  }
  if (dataSize < 0 || w->channels <= 0 || w->bits <= 0 || w->bits % 8) {
    snprintf(w->error, sizeof w->error, "WAV sem fmt/data");
    close(fd);
    return -1;
  }
  int block = w->channels * w->bits / 8;
  long long real = size - w->dataOffset;
  if (real < 0) real = 0;
  real -= real % block;
  /* "nosso" = escrito por este módulo: float, fmt de 18 bytes, data logo no byte 58 e por último */
  int ours = w->format == 3 && w->bits == 32 && fmtSize == 18 && w->dataOffset == AC_WAV_HEADER;
  if (ours && (dataSize != real || size != w->dataOffset + real)) {
    w->needsRepair = 1;
    uint64_t max = ac_wav_max_frames(w->channels);
    uint64_t frames = (uint64_t)real / (uint64_t)block;
    if (frames > max) frames = max;
    w->frames = frames;
    if (repair) {
      unsigned char hdr[AC_WAV_HEADER];
      ac_wav_header(hdr, w->channels, w->rate, (uint32_t)frames);
      long long end = w->dataOffset + (long long)frames * block;
      if (ftruncate(fd, end) == 0 && pwrite(fd, hdr, AC_WAV_HEADER, 0) == AC_WAV_HEADER && fsync(fd) == 0) {
        w->repaired = 1;
        w->needsRepair = 0;
      } else {
        snprintf(w->error, sizeof w->error, "reparar: %s", strerror(errno));
      }
    }
  } else {
    long long d = dataSize < real ? dataSize : real;
    w->frames = (uint64_t)(d / block);
  }
  w->ok = 1;
  close(fd);
  return 0;
}

/* ================= medidor ================= */

void ac_meter_reset(ac_meter *m) { memset(m, 0, sizeof *m); }

void ac_meter_merge(ac_meter *d, const ac_meter *s) {
  for (int c = 0; c < AC_CH; c++) {
    if (s->peak[c] > d->peak[c]) d->peak[c] = s->peak[c];
    d->sumsq[c] += s->sumsq[c];
    d->clips[c] += s->clips[c];
  }
  d->n += s->n;
}

double ac_db(double v) {
  if (!(v > 0)) return -150.0;
  double d = 20.0 * log10(v);
  return d < -150.0 ? -150.0 : d;
}

double ac_meter_peak_db(const ac_meter *m, int c) { return m->n ? ac_db(m->peak[c]) : -150.0; }

double ac_meter_rms_db(const ac_meter *m, int c) {
  if (!m->n || !(m->sumsq[c] > 0)) return -150.0;
  double d = 10.0 * log10(m->sumsq[c] / m->n);
  return d < -150.0 ? -150.0 : d;
}

/* ================= motor ================= */

struct ac_rec {
  int fd[2];
  int ch[2];
  int nfiles;
  int layout;
  char path[2][AC_PATH];
  uint64_t frames, maxFrames, lastHeader;
  uint64_t fade; /* quadros da rampa (entrada e saída) */
  int stopping;
  uint64_t stopAt;
  double stopReqTime;
  uint32_t overrunAtStart, pktErrAtStart;
  uint64_t startIndex; /* índice de captura do 1º quadro gravado */
  float out0[CHUNK_FRAMES * AC_CH];
  float out1[CHUNK_FRAMES];
};

/* Rascunho do consumidor (cópia limpa de um bloco do anel). Uma só thread consumidora por processo. */
static float g_scratch[CHUNK_FRAMES * AC_CH];

int ac_engine_init(ac_engine *e, size_t ringBytes) {
  memset(e, 0, sizeof *e);
  if (ac_ring_init(&e->ring, ringBytes) != 0) return -1;
  pthread_mutex_init(&e->mu, NULL);
  pthread_cond_init(&e->cv, NULL);
  pthread_mutex_init(&e->tmu, NULL);
  return 0;
}

void ac_engine_mark_time(ac_engine *e, double nowNs) {
  uint32_t idx = atomic_load_explicit(&e->framesIn, memory_order_relaxed);
  if (!idx) return;
  /* o último quadro desta transferência (índice idx − 1) terminou de chegar até nowNs: o deslocamento é
   * instante − índice/taxa; atrasos de agendamento só aumentam esse valor, então o menor da janela vale */
  double off = nowNs - (double)idx * 1e9 / AC_RATE;
  uint32_t w = (idx - 1) / AC_TIME_WIN;
  uint32_t slot = w % AC_TIME_SLOTS;
  pthread_mutex_lock(&e->tmu);
  if (e->timeWin[slot] != w + 1) {
    e->timeWin[slot] = w + 1;
    e->timeOff[slot] = off;
  } else if (off < e->timeOff[slot]) {
    e->timeOff[slot] = off;
  }
  pthread_mutex_unlock(&e->tmu);
}

double ac_engine_index_ns(ac_engine *e, uint64_t idx) {
  /* menor deslocamento da janela do quadro e das vizinhas (a deriva entre os relógios é ~10 ppm: 10 µs/s) */
  int64_t w = (int64_t)(idx / AC_TIME_WIN);
  double best = NAN;
  pthread_mutex_lock(&e->tmu);
  for (int64_t k = w - 1; k <= w + 1; k++) {
    if (k < 0) continue;
    uint32_t slot = (uint32_t)(k % AC_TIME_SLOTS);
    if (e->timeWin[slot] != (uint32_t)k + 1) continue;
    if (isnan(best) || e->timeOff[slot] < best) best = e->timeOff[slot];
  }
  pthread_mutex_unlock(&e->tmu);
  return isnan(best) ? NAN : best + (double)idx * 1e9 / AC_RATE;
}

void ac_engine_free(ac_engine *e) {
  ac_ring_free(&e->ring);
  pthread_mutex_destroy(&e->tmu);
  if (e->pending) { /* nunca adotada: fecha sem escrever */
    for (int i = 0; i < e->pending->nfiles; i++) close(e->pending->fd[i]);
    free(e->pending);
    e->pending = NULL;
  }
  pthread_mutex_destroy(&e->mu);
  pthread_cond_destroy(&e->cv);
}

void ac_engine_push(ac_engine *e, const unsigned char *data, int len) {
  atomic_fetch_add_explicit(&e->packets, 1, memory_order_relaxed);
  if (len <= 0) { atomic_fetch_add_explicit(&e->empty, 1, memory_order_relaxed); return; }
  int n = len - len % AC_FRAME;
  if (n != len) atomic_fetch_add_explicit(&e->misaligned, 1, memory_order_relaxed);
  if (n <= 0) return;
  if (ac_ring_write(&e->ring, data, (size_t)n))
    atomic_fetch_add_explicit(&e->framesIn, (uint32_t)(n / AC_FRAME), memory_order_relaxed);
  else
    atomic_fetch_add_explicit(&e->overrunFrames, (uint32_t)(n / AC_FRAME), memory_order_relaxed);
}

static int write_all(int fd, const void *buf, size_t n) {
  const unsigned char *p = (const unsigned char *)buf;
  while (n) {
    ssize_t w = write(fd, p, n);
    if (w < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    p += w;
    n -= (size_t)w;
  }
  return 0;
}

static int write_headers(ac_rec *r) {
  int rc = 0;
  for (int i = 0; i < r->nfiles; i++) {
    unsigned char h[AC_WAV_HEADER];
    ac_wav_header(h, r->ch[i], AC_RATE, (uint32_t)r->frames);
    if (pwrite(r->fd[i], h, AC_WAV_HEADER, 0) != AC_WAV_HEADER) rc = -1;
  }
  r->lastHeader = r->frames;
  return rc;
}

static void close_rec_files(ac_rec *r) {
  for (int i = 0; i < r->nfiles; i++) {
    if (r->fd[i] >= 0) close(r->fd[i]);
    r->fd[i] = -1;
  }
}

int ac_engine_start_recording(ac_engine *e, const char *path0, const char *path1, int layout, int fadeMs,
                              char *err, size_t errLen) {
  if (layout < AC_LAYOUT_STEREO || layout > AC_LAYOUT_QUAD) { snprintf(err, errLen, "layout inválido"); return -1; }
  if (!path0 || !path0[0] || strlen(path0) >= AC_PATH) { snprintf(err, errLen, "caminho inválido"); return -1; }
  int dry = layout == AC_LAYOUT_STEREO_DRY;
  if (dry && (!path1 || !path1[0] || strlen(path1) >= AC_PATH)) { snprintf(err, errLen, "caminho do seco inválido"); return -1; }
  pthread_mutex_lock(&e->mu);
  if (e->armed) {
    pthread_mutex_unlock(&e->mu);
    snprintf(err, errLen, "já está gravando");
    return -1;
  }
  if (atomic_load(&e->usbDead)) {
    pthread_mutex_unlock(&e->mu);
    snprintf(err, errLen, "a captura parou (amp desconectado?)");
    return -1;
  }
  e->armed = 1;
  pthread_mutex_unlock(&e->mu);

  ac_rec *r = (ac_rec *)calloc(1, sizeof *r);
  if (!r) { snprintf(err, errLen, "sem memória"); goto fail; }
  r->fd[0] = r->fd[1] = -1;
  r->layout = layout;
  r->nfiles = dry ? 2 : 1;
  r->ch[0] = layout == AC_LAYOUT_QUAD ? 4 : 2;
  r->ch[1] = 1;
  snprintf(r->path[0], AC_PATH, "%s", path0);
  if (dry) snprintf(r->path[1], AC_PATH, "%s", path1);
  r->maxFrames = ac_wav_max_frames(r->ch[0]);
  r->fade = fadeMs > 0 ? (uint64_t)fadeMs * AC_RATE / 1000 : 0;
  for (int i = 0; i < r->nfiles; i++) {
    r->fd[i] = open(r->path[i], O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
    if (r->fd[i] < 0) { snprintf(err, errLen, "não abriu %s: %s", r->path[i], strerror(errno)); goto fail; }
    unsigned char h[AC_WAV_HEADER];
    ac_wav_header(h, r->ch[i], AC_RATE, 0);
    if (write_all(r->fd[i], h, AC_WAV_HEADER) != 0) { snprintf(err, errLen, "escrever cabeçalho: %s", strerror(errno)); goto fail; }
  }
  pthread_mutex_lock(&e->mu);
  e->pending = r;
  e->recFrames = 0;
  e->recLost = e->recPktErrors = 0;
  pthread_mutex_unlock(&e->mu);
  return 0;

fail:
  if (r) {
    close_rec_files(r);
    for (int i = 0; i < r->nfiles; i++) unlink(r->path[i]);
    free(r);
  }
  pthread_mutex_lock(&e->mu);
  e->armed = 0;
  pthread_mutex_unlock(&e->mu);
  return -1;
}

int ac_engine_stop_recording(ac_engine *e, int timeoutMs, ac_result *out) {
  pthread_mutex_lock(&e->mu);
  if (!e->armed) {
    *out = e->last;
    pthread_mutex_unlock(&e->mu);
    return 1;
  }
  uint32_t seq = e->resultSeq;
  e->stopReq = 1;
  struct timespec dl;
  clock_gettime(CLOCK_REALTIME, &dl);
  dl.tv_sec += timeoutMs / 1000;
  dl.tv_nsec += (long)(timeoutMs % 1000) * 1000000L;
  if (dl.tv_nsec >= 1000000000L) { dl.tv_sec++; dl.tv_nsec -= 1000000000L; }
  while (e->resultSeq == seq) {
    if (pthread_cond_timedwait(&e->cv, &e->mu, &dl) == ETIMEDOUT) break;
  }
  int rc = e->resultSeq == seq ? -1 : 0;
  *out = e->last;
  pthread_mutex_unlock(&e->mu);
  return rc;
}

static void finalize(ac_engine *e, int reason, const char *error) {
  ac_rec *r = e->rec;
  if (!r) return;
  char err[160] = "";
  if (error) snprintf(err, sizeof err, "%s", error);
  if (write_headers(r) != 0 && !err[0]) snprintf(err, sizeof err, "cabeçalho: %s", strerror(errno));
  for (int i = 0; i < r->nfiles; i++) {
    if (fsync(r->fd[i]) != 0 && !err[0]) snprintf(err, sizeof err, "fsync: %s", strerror(errno));
  }
  close_rec_files(r);
  ac_result res;
  memset(&res, 0, sizeof res);
  for (int i = 0; i < 2; i++) {
    snprintf(res.path[i], AC_PATH, "%s", i < r->nfiles ? r->path[i] : "");
    res.channels[i] = i < r->nfiles ? r->ch[i] : 0;
  }
  res.layout = r->layout;
  res.frames = r->frames;
  res.reason = reason;
  snprintf(res.error, sizeof res.error, "%s", err);
  res.lostFrames = atomic_load(&e->overrunFrames) - r->overrunAtStart;
  res.pktErrors = atomic_load(&e->pktErrors) - r->pktErrAtStart;
  res.startIndex = r->startIndex;
  res.startNs = ac_engine_index_ns(e, r->startIndex);
  res.endNs = ac_engine_index_ns(e, r->startIndex + r->frames);
  e->rec = NULL;
  pthread_mutex_lock(&e->mu);
  e->armed = 0;
  e->recAdopted = 0;
  e->stopReq = 0;
  e->recFrames = r->frames;
  e->recLost = res.lostFrames;
  e->recPktErrors = res.pktErrors;
  e->last = res;
  e->resultSeq++;
  pthread_cond_broadcast(&e->cv);
  pthread_mutex_unlock(&e->mu);
  free(r);
}

/* Escreve `frames` quadros limpos (4 canais) na gravação ativa; pode fechá-la (fim da rampa, limite,
 * erro). Devolve 1 se a gravação continua. */
static int rec_write(ac_engine *e, const float *x, size_t frames) {
  ac_rec *r = e->rec;
  uint64_t take = frames;
  int limit = 0, done = 0;
  if (r->stopping && r->frames + take >= r->stopAt) { take = r->stopAt - r->frames; done = 1; }
  if (r->frames + take >= r->maxFrames) { take = r->maxFrames - r->frames; limit = 1; }
  int ch0 = r->ch[0];
  for (uint64_t i = 0; i < take; i++) {
    uint64_t f = r->frames + i;
    float g = 1.0f;
    if (r->fade) {
      if (f < r->fade) g = (float)((f + 0.5) / (double)r->fade);
      if (r->stopping && r->stopAt - f <= r->fade) g *= (float)((r->stopAt - f - 0.5) / (double)r->fade);
    }
    const float *s = x + i * AC_CH;
    float *o = r->out0 + i * ch0;
    for (int c = 0; c < ch0; c++) o[c] = s[c] * g;
    if (r->nfiles > 1) r->out1[i] = s[2] * g; /* canal 3 = seco (o 4 é cópia) */
  }
  if (take) {
    if (write_all(r->fd[0], r->out0, (size_t)take * ch0 * 4) != 0 ||
        (r->nfiles > 1 && write_all(r->fd[1], r->out1, (size_t)take * 4) != 0)) {
      char m[160];
      snprintf(m, sizeof m, "erro de escrita: %s", strerror(errno));
      finalize(e, AC_END_IO, m);
      return 0;
    }
    r->frames += take;
  }
  if (limit) { finalize(e, AC_END_LIMIT, "limite de 4 GB do WAV"); return 0; }
  if (done) { finalize(e, AC_END_USER, NULL); return 0; }
  return 1;
}

size_t ac_engine_consume(ac_engine *e, double now) {
  ac_meter local;
  ac_meter_reset(&local);
  uint32_t absurd = 0;

  pthread_mutex_lock(&e->mu);
  if (e->pending && !e->rec) {
    e->rec = e->pending;
    e->pending = NULL;
    e->rec->overrunAtStart = atomic_load(&e->overrunFrames);
    e->rec->pktErrAtStart = atomic_load(&e->pktErrors);
    e->rec->startIndex = e->consumed; /* o 1º quadro gravado é o próximo a sair do anel */
    e->recStartIndex = e->rec->startIndex;
    e->recAdopted = 1;
  }
  if (e->rec && e->stopReq) {
    ac_rec *r = e->rec;
    if (!r->stopping) {
      r->stopping = 1;
      r->stopAt = r->frames + ac_ring_readable(&e->ring) / AC_FRAME + r->fade;
      r->stopReqTime = now;
    }
    e->stopReq = 0; /* só some quando há gravação para atender (start pode estar abrindo os arquivos) */
  }
  pthread_mutex_unlock(&e->mu);

  size_t total = 0;
  for (;;) {
    const unsigned char *p;
    size_t n = ac_ring_peek(&e->ring, &p, CHUNK_FRAMES * AC_FRAME);
    n -= n % AC_FRAME;
    if (!n) break;
    size_t frames = n / AC_FRAME;
    memcpy(g_scratch, p, n);
    float *x = g_scratch;
    for (size_t i = 0; i < frames; i++) {
      float *s = x + i * AC_CH;
      for (int c = 0; c < AC_CH; c++) {
        float v = s[c];
        float a = fabsf(v);
        if (!(a <= 8.0f)) { absurd++; s[c] = 0; continue; } /* NaN/infinito/enorme: não é áudio */
        if (a > local.peak[c]) local.peak[c] = a;
        local.sumsq[c] += (double)v * v;
        if (a >= 1.0f) local.clips[c]++;
      }
    }
    local.n += (uint32_t)frames;
    if (e->tap) e->tap(e->tapCtx, x, frames);
    if (e->rec) rec_write(e, x, frames);
    ac_ring_consume(&e->ring, n);
    e->consumed += frames;
    total += frames;
  }

  ac_rec *r = e->rec;
  if (r) {
    int dead = atomic_load(&e->usbDead);
    int empty = ac_ring_readable(&e->ring) < AC_FRAME;
    if (r->stopping && (r->frames >= r->stopAt || (empty && (dead || now - r->stopReqTime > STOP_GRACE_S)))) {
      finalize(e, AC_END_USER, NULL); /* os quadros da rampa não vieram: fecha com o que tem */
    } else if (dead && empty) {
      finalize(e, AC_END_DEVICE, "a captura parou (amp desconectado?)");
    } else if (r->frames - r->lastHeader >= HEADER_EVERY) {
      write_headers(r); /* se o app morrer, o WAV fica legível até aqui (e reparável por inteiro) */
    }
  }

  pthread_mutex_lock(&e->mu);
  ac_meter_merge(&e->window, &local);
  for (int c = 0; c < AC_CH; c++) e->clipsTotal[c] += local.clips[c];
  e->absurd += absurd;
  if (e->rec) {
    e->recFrames = e->rec->frames;
    e->recLost = atomic_load(&e->overrunFrames) - e->rec->overrunAtStart;
    e->recPktErrors = atomic_load(&e->pktErrors) - e->rec->pktErrAtStart;
  }
  pthread_mutex_unlock(&e->mu);
  return total;
}

void ac_engine_finish(ac_engine *e, int reason) {
  ac_engine_consume(e, 0);
  if (e->rec) finalize(e, reason, reason == AC_END_CAPTURE ? "a captura foi desligada durante a gravação" : NULL);
}

void ac_engine_status(ac_engine *e, double *o) {
  for (int i = 0; i < AC_S_COUNT; i++) o[i] = 0;
  pthread_mutex_lock(&e->mu);
  o[AC_S_RECORDING] = e->armed;
  o[AC_S_REC_FRAMES] = (double)e->recFrames;
  o[AC_S_ABSURD] = e->absurd;
  o[AC_S_REC_LOST] = e->recLost;
  o[AC_S_REC_PKT_ERRORS] = e->recPktErrors;
  o[AC_S_RESULT_SEQ] = e->resultSeq;
  for (int c = 0; c < AC_CH; c++) {
    o[AC_S_PEAK + c] = ac_meter_peak_db(&e->window, c);
    o[AC_S_RMS + c] = ac_meter_rms_db(&e->window, c);
    o[AC_S_CLIPS + c] = e->clipsTotal[c];
  }
  ac_meter_reset(&e->window);
  pthread_mutex_unlock(&e->mu);
  o[AC_S_FRAMES_IN] = atomic_load(&e->framesIn);
  o[AC_S_PACKETS] = atomic_load(&e->packets);
  o[AC_S_EMPTY] = atomic_load(&e->empty);
  o[AC_S_PKT_ERRORS] = atomic_load(&e->pktErrors);
  o[AC_S_XFER_ERRORS] = atomic_load(&e->xferErrors);
  o[AC_S_OVERRUN] = atomic_load(&e->overrunFrames);
  o[AC_S_MISALIGNED] = atomic_load(&e->misaligned);
  o[AC_S_RING_FRAMES] = (double)(ac_ring_readable(&e->ring) / AC_FRAME);
  o[AC_S_USB_DEAD] = atomic_load(&e->usbDead);
}

int ac_engine_rec_clock(ac_engine *e, double out[3]) {
  pthread_mutex_lock(&e->mu);
  int on = e->armed && e->recAdopted;
  uint64_t start = e->recStartIndex, frames = e->recFrames;
  pthread_mutex_unlock(&e->mu);
  if (!on) {
    out[0] = out[2] = NAN;
    out[1] = 0;
    return 0;
  }
  out[0] = ac_engine_index_ns(e, start);
  out[1] = (double)frames;
  out[2] = ac_engine_index_ns(e, start + frames);
  return 1;
}

void ac_engine_last_result(ac_engine *e, ac_result *out) {
  pthread_mutex_lock(&e->mu);
  *out = e->last;
  pthread_mutex_unlock(&e->mu);
}

/* ================= JSON ================= */

static size_t json_str(char *b, size_t len, const char *s) {
  size_t o = 0;
  if (o < len) b[o++] = '"';
  for (; *s && o + 3 < len; s++) {
    unsigned char c = (unsigned char)*s;
    if (c == '"' || c == '\\') { b[o++] = '\\'; b[o++] = (char)c; }
    else if (c < 0x20) b[o++] = ' ';
    else b[o++] = (char)c;
  }
  if (o < len) b[o++] = '"';
  if (o < len) b[o] = 0; else if (len) b[len - 1] = 0;
  return o;
}

static const char *reason_name(int r) {
  switch (r) {
    case AC_END_USER: return "user";
    case AC_END_DEVICE: return "device";
    case AC_END_IO: return "io";
    case AC_END_LIMIT: return "limit";
    case AC_END_CAPTURE: return "capture";
    default: return "none";
  }
}

void ac_result_json(const ac_result *r, char *buf, size_t len) {
  char p0[AC_PATH * 2 + 4], p1[AC_PATH * 2 + 4], er[400];
  json_str(p0, sizeof p0, r->path[0]);
  json_str(p1, sizeof p1, r->path[1]);
  json_str(er, sizeof er, r->error);
  char sn[32] = "null", en[32] = "null";
  if (!isnan(r->startNs)) snprintf(sn, sizeof sn, "%.0f", r->startNs);
  if (!isnan(r->endNs)) snprintf(en, sizeof en, "%.0f", r->endNs);
  snprintf(buf, len,
           "{\"path\":%s,\"dryPath\":%s,\"channels\":%d,\"layout\":%d,\"frames\":%llu,\"seconds\":%.3f,"
           "\"reason\":\"%s\",\"error\":%s,\"lostFrames\":%u,\"pktErrors\":%u,\"startIndex\":%llu,"
           "\"startNs\":%s,\"endNs\":%s}",
           p0, p1, r->channels[0], r->layout, (unsigned long long)r->frames, r->frames / (double)AC_RATE,
           reason_name(r->reason), er, r->lostFrames, r->pktErrors, (unsigned long long)r->startIndex, sn, en);
}

void ac_wav_info_json(const ac_wav_info *w, char *buf, size_t len) {
  char er[200];
  json_str(er, sizeof er, w->error);
  snprintf(buf, len,
           "{\"ok\":%s,\"format\":%d,\"channels\":%d,\"rate\":%d,\"bits\":%d,\"frames\":%llu,\"seconds\":%.3f,"
           "\"needsRepair\":%s,\"repaired\":%s,\"error\":%s}",
           w->ok ? "true" : "false", w->format, w->channels, w->rate, w->bits, (unsigned long long)w->frames,
           w->rate > 0 ? w->frames / (double)w->rate : 0.0, w->needsRepair ? "true" : "false",
           w->repaired ? "true" : "false", er);
}
