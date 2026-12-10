/*
 * Captura do áudio USB do Katana Gen 3 (docs/planos/PLANO_GRAVACAO.md, construção item 1).
 *
 * O áudio do amp é classe FF: o Android não o oferece como placa de som e a API USB Java não faz
 * transferências isócronas. Aqui a libusb usa o MESMO fd que o Kotlin abriu (UsbDeviceConnection), toma a
 * interface de captura (2, alt 1) e lê o endpoint isócrono 0x8E com várias transferências em voo.
 * A interface MIDI (3) continua com o Kotlin (bulkTransfer síncrono, não disputa URBs com a libusb).
 *
 * Threads:
 *  - "USB": roda os eventos da libusb; o callback só copia os quadros para o anel (audio_core.c).
 *  - "escrita": tira do anel, mede o nível e, se houver gravação, escreve os WAV.
 * A captura fica ligada enquanto a aba Studio está aberta; gravar só liga/desliga a escrita (sem cortes).
 */
#include <jni.h>
#include <android/log.h>
#include <errno.h>
#include <math.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>
#include "audio_core.h"
#include "libusb.h"
#include "tuner.h"

#define TAG "KatanaAudio"
#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, TAG, __VA_ARGS__)
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

#define NXFER 8                /* transferências em voo */
#define NPKT 32                /* pacotes isócronos por transferência (32 × 125 µs = 4 ms) */
#define RING_BYTES (1u << 22)  /* 4 MiB ≈ 5,4 s de folga para a thread de escrita */

/* Índices extras no vetor de status, depois dos do audio_core.h (iguais em KatanaAudio.kt). */
enum { S_RUNNING = AC_S_COUNT, S_CPU_USB_MS, S_CPU_WRITER_MS, S_TOTAL };

static pthread_mutex_t g_ctl = PTHREAD_MUTEX_INITIALIZER; /* toda entrada JNI; o motor vive sob ela */
static int g_running;
static ac_engine g_e;
static libusb_context *g_ctx;
static libusb_device_handle *g_h;
static int g_iface = -1, g_claimed;
static struct libusb_transfer *g_xf[NXFER];
static int g_inflight; /* só a thread USB mexe depois de criada */
static int g_lastXferStatus;
static _Atomic int g_stopUsb, g_stopWriter;
static _Atomic uint32_t g_cpuUsbMs, g_cpuWriterMs;
static pthread_t g_usbThr, g_wrThr;
static int g_usbStarted, g_wrStarted;
static uint32_t g_seqBase;  /* resultados de capturas anteriores (o motor recomeça do 0) */
static ac_result g_saved;   /* último resultado, guardado quando o motor é desmontado */
static pthread_mutex_t g_errMu = PTHREAD_MUTEX_INITIALIZER;
static char g_err[256];

static double now_s(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}

static uint32_t thread_cpu_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
  return (uint32_t)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}

static void set_err(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void set_err(const char *fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  pthread_mutex_lock(&g_errMu);
  vsnprintf(g_err, sizeof g_err, fmt, ap);
  LOGW("%s", g_err);
  pthread_mutex_unlock(&g_errMu);
  va_end(ap);
}

/* ---------- afinador (app/native/tuner) ----------
 * Roda na thread de escrita, sobre o canal 3 (guitarra seca), pela derivação g_e.tap. O estado do motor
 * (g_tuner) só é tocado por essa thread; ligar/configurar e ler o resultado passam por g_tunMu. */
static tuner_t g_tuner;
static pthread_mutex_t g_tunMu = PTHREAD_MUTEX_INITIALIZER;
static int g_tunOn;              /* sob g_tunMu */
static int g_tunDirty;           /* configuração nova a aplicar na próxima chamada (sob g_tunMu) */
static tuner_config_t g_tunCfg;  /* sob g_tunMu */
static tuner_result_t g_tunRes;  /* último resultado (sob g_tunMu) */
static int g_tunHas;             /* g_tunRes é válido (sob g_tunMu) */

static void tuner_tap(void *ctx, const float *x, size_t n) {
  (void)ctx;
  pthread_mutex_lock(&g_tunMu);
  int on = g_tunOn;
  if (on && g_tunDirty) {
    if (tuner_init(&g_tuner, &g_tunCfg) != 0) { /* fora dos limites: volta ao padrão */
      tuner_default_config(&g_tunCfg);
      tuner_init(&g_tuner, &g_tunCfg);
    }
    g_tunDirty = 0;
    g_tunHas = 0;
  }
  pthread_mutex_unlock(&g_tunMu);
  if (!on) return;
  if (tuner_push(&g_tuner, x + 2, (int)n, AC_CH) > 0) {
    tuner_result_t r;
    tuner_result(&g_tuner, &r);
    pthread_mutex_lock(&g_tunMu);
    g_tunRes = r;
    g_tunHas = 1;
    pthread_mutex_unlock(&g_tunMu);
  }
}

static void LIBUSB_CALL on_xfer(struct libusb_transfer *t) {
  if (t->status == LIBUSB_TRANSFER_COMPLETED) {
    for (int i = 0; i < t->num_iso_packets; i++) {
      struct libusb_iso_packet_descriptor *p = &t->iso_packet_desc[i];
      if (p->status != LIBUSB_TRANSFER_COMPLETED) {
        atomic_fetch_add_explicit(&g_e.packets, 1, memory_order_relaxed);
        atomic_fetch_add_explicit(&g_e.pktErrors, 1, memory_order_relaxed);
        continue;
      }
      ac_engine_push(&g_e, libusb_get_iso_packet_buffer_simple(t, i), (int)p->actual_length);
    }
    ac_engine_mark_time(&g_e, now_s() * 1e9); /* relógio comum com o player (CLOCK_MONOTONIC) */
  } else if (t->status != LIBUSB_TRANSFER_CANCELLED) {
    atomic_fetch_add_explicit(&g_e.xferErrors, 1, memory_order_relaxed);
    g_lastXferStatus = t->status;
  }
  if (!atomic_load(&g_stopUsb) && t->status != LIBUSB_TRANSFER_NO_DEVICE && t->status != LIBUSB_TRANSFER_CANCELLED &&
      libusb_submit_transfer(t) == 0)
    return;
  g_inflight--;
}

/* Cancela as transferências e espera elas voltarem (só da thread USB, ou antes de ela existir). */
static void drain_transfers(void) {
  for (int i = 0; i < NXFER; i++)
    if (g_xf[i]) libusb_cancel_transfer(g_xf[i]);
  double t0 = now_s();
  while (g_inflight > 0 && now_s() - t0 < 3) {
    struct timeval tv = {0, 100000};
    libusb_handle_events_timeout_completed(g_ctx, &tv, NULL);
  }
}

static void *usb_thread(void *arg) {
  (void)arg;
#ifdef __ANDROID__
  /* prioridade de áudio, se o sistema deixar (não é obrigatório: a etapa 3 passou sem isso) */
  if (setpriority(PRIO_PROCESS, gettid(), -16) != 0) LOGW("setpriority: %s", strerror(errno));
#endif
  double lastCpu = 0;
  while (!atomic_load(&g_stopUsb)) {
    struct timeval tv = {0, 100000};
    int rc = libusb_handle_events_timeout_completed(g_ctx, &tv, NULL);
    if (rc != 0 && rc != LIBUSB_ERROR_INTERRUPTED) {
      set_err("eventos da libusb: %s", libusb_error_name(rc));
      break;
    }
    if (g_inflight == 0) {
      set_err("a captura parou (status %d) — amp desconectado?", g_lastXferStatus);
      break;
    }
    double t = now_s();
    if (t - lastCpu > 0.5) {
      atomic_store(&g_cpuUsbMs, thread_cpu_ms());
      lastCpu = t;
    }
  }
  if (!atomic_load(&g_stopUsb)) atomic_store(&g_e.usbDead, 1); /* morreu sozinha: a escrita fecha o WAV */
  atomic_store(&g_stopUsb, 1);
  drain_transfers();
  atomic_store(&g_cpuUsbMs, thread_cpu_ms());
  return NULL;
}

static void *writer_thread(void *arg) {
  (void)arg;
  double lastCpu = 0;
  while (!atomic_load(&g_stopWriter)) {
    size_t n = ac_engine_consume(&g_e, now_s());
    if (!n) usleep(4000); /* 4 ms ≈ 190 quadros; o anel aguenta 5 s */
    double t = now_s();
    if (t - lastCpu > 0.5) {
      atomic_store(&g_cpuWriterMs, thread_cpu_ms());
      lastCpu = t;
    }
  }
  ac_engine_finish(&g_e, atomic_load(&g_e.usbDead) ? AC_END_DEVICE : AC_END_CAPTURE);
  atomic_store(&g_cpuWriterMs, thread_cpu_ms());
  return NULL;
}

/* Desmonta tudo (com g_ctl). As threads já devem ter parado. */
static void teardown(void) {
  if (g_inflight == 0) {
    for (int i = 0; i < NXFER; i++)
      if (g_xf[i]) libusb_free_transfer(g_xf[i]);
  } else {
    LOGW("%d transferências não terminaram; vazando para não corromper memória", g_inflight);
  }
  memset(g_xf, 0, sizeof g_xf);
  if (g_h && g_claimed) {
    libusb_set_interface_alt_setting(g_h, g_iface, 0);
    libusb_release_interface(g_h, g_iface);
  }
  g_claimed = 0;
  if (g_h) libusb_close(g_h); /* fd é do Kotlin: a libusb não fecha fds embrulhados */
  g_h = NULL;
  if (g_ctx && g_inflight == 0) libusb_exit(g_ctx);
  g_ctx = NULL;
  g_inflight = 0;
  if (g_e.resultSeq) ac_engine_last_result(&g_e, &g_saved); /* senão mantém a de uma captura anterior */
  g_seqBase += g_e.resultSeq;
  ac_engine_free(&g_e);
}

static void stop_threads(void) {
  if (g_usbStarted) {
    atomic_store(&g_stopUsb, 1);
    pthread_join(g_usbThr, NULL);
    g_usbStarted = 0;
  } else if (g_inflight > 0) {
    atomic_store(&g_stopUsb, 1);
    drain_transfers();
  }
  if (g_wrStarted) {
    atomic_store(&g_stopWriter, 1);
    pthread_join(g_wrThr, NULL);
    g_wrStarted = 0;
  }
}

/* Liga a captura contínua. Devolve "" ou a mensagem de erro. */
JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStartCapture(
    JNIEnv *env, jclass cls, jint fd, jint iface, jint alt, jint ep) {
  char err[256] = "";
  pthread_mutex_lock(&g_ctl);
  if (g_running) goto out;
  int rc;
  if (ac_engine_init(&g_e, RING_BYTES) != 0) { snprintf(err, sizeof err, "sem memória para o anel"); goto out; }
  g_e.tap = tuner_tap;
  pthread_mutex_lock(&g_tunMu);
  g_tunDirty = 1; /* captura nova: o afinador recomeça do zero */
  pthread_mutex_unlock(&g_tunMu);
  atomic_store(&g_stopUsb, 0);
  atomic_store(&g_stopWriter, 0);
  atomic_store(&g_cpuUsbMs, 0);
  atomic_store(&g_cpuWriterMs, 0);
  g_inflight = 0;
  g_lastXferStatus = 0;
  g_iface = iface;
  pthread_mutex_lock(&g_errMu);
  g_err[0] = 0;
  pthread_mutex_unlock(&g_errMu);

  libusb_set_option(NULL, LIBUSB_OPTION_NO_DEVICE_DISCOVERY);
  if ((rc = libusb_init(&g_ctx)) != 0) { snprintf(err, sizeof err, "libusb_init: %s", libusb_error_name(rc)); g_ctx = NULL; goto fail; }
  if ((rc = libusb_wrap_sys_device(g_ctx, (intptr_t)fd, &g_h)) != 0) {
    snprintf(err, sizeof err, "wrap_sys_device: %s", libusb_error_name(rc));
    g_h = NULL;
    goto fail;
  }
  /* O snd-usb-audio do Android fica preso às interfaces 1/2: o Kotlin toma a interface à força antes
   * (claimInterface(force) no mesmo fd), e aqui o CLAIMINTERFACE vê que já é nossa. NÃO usar o auto-detach
   * da libusb: o DISCONNECT_CLAIM dela exclui o driver "usbfs" e devolve EBUSY se já tomamos a interface. */
  if ((rc = libusb_claim_interface(g_h, iface)) != 0) { snprintf(err, sizeof err, "claim %d: %s", iface, libusb_error_name(rc)); goto fail; }
  g_claimed = 1;
  if ((rc = libusb_set_interface_alt_setting(g_h, iface, alt)) != 0) {
    snprintf(err, sizeof err, "alt %d: %s", alt, libusb_error_name(rc));
    goto fail;
  }
  int maxp = libusb_get_max_alt_packet_size(libusb_get_device(g_h), iface, alt, (unsigned char)ep);
  if (maxp <= 0) { snprintf(err, sizeof err, "maxPacket: %s", libusb_error_name(maxp)); goto fail; }

  for (int i = 0; i < NXFER; i++) {
    g_xf[i] = libusb_alloc_transfer(NPKT);
    unsigned char *buf = (unsigned char *)malloc((size_t)maxp * NPKT);
    if (!g_xf[i] || !buf) { free(buf); snprintf(err, sizeof err, "sem memória"); goto fail; }
    libusb_fill_iso_transfer(g_xf[i], g_h, (unsigned char)ep, buf, maxp * NPKT, NPKT, on_xfer, NULL, 1000);
    g_xf[i]->flags = LIBUSB_TRANSFER_FREE_BUFFER;
    libusb_set_iso_packet_lengths(g_xf[i], (unsigned)maxp);
    if ((rc = libusb_submit_transfer(g_xf[i])) != 0) {
      snprintf(err, sizeof err, "submit %d: %s", i, libusb_error_name(rc));
      goto fail;
    }
    g_inflight++;
  }
  if (pthread_create(&g_wrThr, NULL, writer_thread, NULL) != 0) { snprintf(err, sizeof err, "thread de escrita"); goto fail; }
  g_wrStarted = 1;
  if (pthread_create(&g_usbThr, NULL, usb_thread, NULL) != 0) { snprintf(err, sizeof err, "thread USB"); goto fail; }
  g_usbStarted = 1;
  g_running = 1;
  LOGI("captura ligada: interface %d alt %d ep 0x%02X, maxPacket %d, %d×%d em voo", iface, alt, ep, maxp, NXFER, NPKT);
  goto out;

fail:
  LOGW("startCapture: %s", err);
  stop_threads();
  teardown();
out:
  pthread_mutex_unlock(&g_ctl);
  return (*env)->NewStringUTF(env, err);
}

/* Desliga a captura (fecha a gravação ativa, se houver, com motivo "capture" ou "device"). */
JNIEXPORT void JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStopCapture(JNIEnv *env, jclass cls) {
  pthread_mutex_lock(&g_ctl);
  if (g_running) {
    stop_threads();
    teardown();
    g_running = 0;
    LOGI("captura desligada");
  }
  pthread_mutex_unlock(&g_ctl);
}

/* Começa a gravar. path1 = arquivo do seco (só no layout 1) ou null. Devolve "" ou o erro. */
JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStartRecording(
    JNIEnv *env, jclass cls, jstring jpath0, jstring jpath1, jint layout, jint fadeMs) {
  char err[300] = "";
  const char *p0 = (*env)->GetStringUTFChars(env, jpath0, NULL);
  const char *p1 = jpath1 ? (*env)->GetStringUTFChars(env, jpath1, NULL) : NULL;
  pthread_mutex_lock(&g_ctl);
  if (!g_running) snprintf(err, sizeof err, "a captura não está ligada");
  else ac_engine_start_recording(&g_e, p0, p1, layout, fadeMs, err, sizeof err);
  pthread_mutex_unlock(&g_ctl);
  (*env)->ReleaseStringUTFChars(env, jpath0, p0);
  if (p1) (*env)->ReleaseStringUTFChars(env, jpath1, p1);
  return (*env)->NewStringUTF(env, err);
}

/* Para de gravar e espera o WAV fechar. JSON {"rc":0|1|-1,"result":{...}} (1 = não estava gravando,
 * result = última gravação; -1 = tempo esgotado). */
JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStopRecording(JNIEnv *env, jclass cls, jint timeoutMs) {
  char res[2048], out[2200];
  ac_result r;
  int rc;
  pthread_mutex_lock(&g_ctl);
  if (g_running) rc = ac_engine_stop_recording(&g_e, timeoutMs, &r);
  else { rc = 1; r = g_saved; }
  pthread_mutex_unlock(&g_ctl);
  ac_result_json(&r, res, sizeof res);
  snprintf(out, sizeof out, "{\"rc\":%d,\"result\":%s}", rc, res);
  return (*env)->NewStringUTF(env, out);
}

JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeLastResult(JNIEnv *env, jclass cls) {
  char res[2048];
  ac_result r;
  pthread_mutex_lock(&g_ctl);
  if (g_running) ac_engine_last_result(&g_e, &r);
  else r = g_saved;
  pthread_mutex_unlock(&g_ctl);
  ac_result_json(&r, res, sizeof res);
  return (*env)->NewStringUTF(env, res);
}

/* Relógio da gravação em andamento: out = [início ns, quadros escritos, fim ns]; devolve 1 se gravando. */
JNIEXPORT jint JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeRecordingClock(JNIEnv *env, jclass cls, jdoubleArray jout) {
  double o[3] = {NAN, 0, NAN};
  int on = 0;
  pthread_mutex_lock(&g_ctl);
  if (g_running) on = ac_engine_rec_clock(&g_e, o);
  pthread_mutex_unlock(&g_ctl);
  (*env)->SetDoubleArrayRegion(env, jout, 0, 3, o);
  return on;
}

/* Preenche out (S_TOTAL valores) e zera a janela do medidor. */
JNIEXPORT void JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStatus(JNIEnv *env, jclass cls, jdoubleArray jout) {
  double o[S_TOTAL];
  memset(o, 0, sizeof o);
  pthread_mutex_lock(&g_ctl);
  if (g_running) {
    ac_engine_status(&g_e, o);
    o[AC_S_RESULT_SEQ] += g_seqBase;
  } else {
    o[AC_S_RESULT_SEQ] = g_seqBase;
    for (int c = 0; c < AC_CH; c++) o[AC_S_PEAK + c] = o[AC_S_RMS + c] = -150;
  }
  o[S_RUNNING] = g_running;
  o[S_CPU_USB_MS] = atomic_load(&g_cpuUsbMs);
  o[S_CPU_WRITER_MS] = atomic_load(&g_cpuWriterMs);
  pthread_mutex_unlock(&g_ctl);
  jsize n = (*env)->GetArrayLength(env, jout);
  (*env)->SetDoubleArrayRegion(env, jout, 0, n < S_TOTAL ? n : S_TOTAL, o);
}

JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeError(JNIEnv *env, jclass cls) {
  char e[256];
  pthread_mutex_lock(&g_errMu);
  snprintf(e, sizeof e, "%s", g_err);
  pthread_mutex_unlock(&g_errMu);
  return (*env)->NewStringUTF(env, e);
}

/* Lê o cabeçalho de um WAV (e repara um nosso que ficou com o cabeçalho velho). JSON. */
JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeWavInfo(JNIEnv *env, jclass cls, jstring jpath, jboolean repair) {
  char out[512];
  ac_wav_info w;
  const char *p = (*env)->GetStringUTFChars(env, jpath, NULL);
  ac_wav_inspect(p, repair ? 1 : 0, &w);
  (*env)->ReleaseStringUTFChars(env, jpath, p);
  ac_wav_info_json(&w, out, sizeof out);
  return (*env)->NewStringUTF(env, out);
}

/*
 * Afinador: liga/desliga e configura. a4 = referência (430–450); strings = notas MIDI das cordas, da mais
 * grave para a mais aguda (vazio = cromático); fmin = menor frequência procurada (0 = padrão do motor).
 */
JNIEXPORT void JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeTunerConfig(
    JNIEnv *env, jclass cls, jboolean on, jfloat a4, jfloatArray jstrings, jfloat fmin) {
  tuner_config_t cfg;
  tuner_default_config(&cfg);
  if (a4 >= 400 && a4 <= 480) cfg.a4 = a4;
  if (fmin > 20) cfg.fmin = fmin;
  int n = jstrings ? (*env)->GetArrayLength(env, jstrings) : 0;
  if (n > TUNER_MAX_STRINGS) n = TUNER_MAX_STRINGS;
  if (n > 0) (*env)->GetFloatArrayRegion(env, jstrings, 0, n, cfg.string_midi);
  cfg.n_strings = n;
  pthread_mutex_lock(&g_tunMu);
  if (on && !g_tunOn) g_tunHas = 0;
  g_tunOn = on ? 1 : 0;
  g_tunCfg = cfg;
  g_tunDirty = 1;
  pthread_mutex_unlock(&g_tunMu);
}

/*
 * Último resultado do afinador em out (9): [0] active, [1] hz, [2] midi, [3] cents, [4] confidence,
 * [5] level_db, [6] string_index, [7] string_cents, [8] seq (−1 = sem resultado ainda / desligado).
 */
JNIEXPORT void JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeTunerRead(JNIEnv *env, jclass cls, jdoubleArray jout) {
  double o[9] = {0, 0, -1, 0, 0, -120, -1, 0, -1};
  pthread_mutex_lock(&g_tunMu);
  if (g_tunOn && g_tunHas) {
    tuner_result_t *r = &g_tunRes;
    o[0] = r->active; o[1] = r->hz; o[2] = r->midi; o[3] = r->cents; o[4] = r->confidence;
    o[5] = r->level_db; o[6] = r->string_index; o[7] = r->string_cents; o[8] = r->seq;
  }
  pthread_mutex_unlock(&g_tunMu);
  (*env)->SetDoubleArrayRegion(env, jout, 0, 9, o);
}
