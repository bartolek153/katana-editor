/*
 * Teste de captura do áudio USB do Katana Gen 3 (etapas 2 e 3 do PLANO_GRAVACAO.md).
 *
 * O áudio do amp é classe FF: o Android não o oferece como placa de som e a API USB Java não faz
 * transferências isócronas. Aqui a libusb usa o MESMO fd que o Kotlin abriu (UsbDeviceConnection), toma a
 * interface de captura (2, alt 1) e lê o endpoint isócrono 0x8E, gravando os bytes crus num arquivo.
 * A interface MIDI (3) continua com o Kotlin (bulkTransfer síncrono, não disputa URBs com a libusb).
 *
 * Formato esperado (visto no Linux): 4 canais float32 48 kHz intercalados (1/2 processado, 3/4 seco).
 */
#include <jni.h>
#include <android/log.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "libusb.h"

#define TAG "KatanaAudio"
#define LOGW(...) __android_log_print(ANDROID_LOG_WARN, TAG, __VA_ARGS__)

#define NXFER 8     /* transferências em voo */
#define NPKT 32     /* pacotes isócronos por transferência */
#define CH 4        /* canais esperados */
#define FRAME (CH * 4)

static volatile int g_stop = 0;

typedef struct {
  FILE *f;
  int stopping;
  int inflight;
  long long bytes, packets, empty, errors, misaligned, absurd, writeErrors;
  int minLen, maxLen, firstErr, xferErrors, lastXferStatus;
  float peak[CH];
  double t0, tFirst, tLast;
} Rec;

static double now(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec / 1e9;
}

static void LIBUSB_CALL on_xfer(struct libusb_transfer *t) {
  Rec *r = (Rec *)t->user_data;
  if (t->status == LIBUSB_TRANSFER_COMPLETED) {
    double tn = now();
    for (int i = 0; i < t->num_iso_packets; i++) {
      struct libusb_iso_packet_descriptor *p = &t->iso_packet_desc[i];
      r->packets++;
      if (p->status != LIBUSB_TRANSFER_COMPLETED) {
        if (r->errors++ == 0) r->firstErr = p->status;
        continue;
      }
      int n = (int)p->actual_length;
      if (n == 0) { r->empty++; continue; }
      if (r->tFirst == 0) r->tFirst = tn;
      r->tLast = tn;
      if (n < r->minLen) r->minLen = n;
      if (n > r->maxLen) r->maxLen = n;
      if (n % FRAME) r->misaligned++;
      unsigned char *buf = libusb_get_iso_packet_buffer_simple(t, i);
      if (r->f && fwrite(buf, 1, n, r->f) != (size_t)n) r->writeErrors++;
      r->bytes += n;
      const float *s = (const float *)buf;
      int ns = n / 4;
      for (int k = 0; k < ns; k++) {
        float v = fabsf(s[k]);
        if (!(v <= 8.0f)) { r->absurd++; continue; } /* NaN ou enorme: não é float de áudio */
        if (v > r->peak[k % CH]) r->peak[k % CH] = v;
      }
    }
  } else if (t->status != LIBUSB_TRANSFER_CANCELLED) {
    r->xferErrors++;
    r->lastXferStatus = t->status;
  }
  if (!r->stopping && t->status != LIBUSB_TRANSFER_NO_DEVICE && libusb_submit_transfer(t) == 0) return;
  r->inflight--;
}

static double db(float v) { return v > 0 ? 20.0 * log10(v) : -999.0; }

JNIEXPORT void JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeStop(JNIEnv *env, jclass cls) {
  g_stop = 1;
}

/* Grava `seconds` segundos de iface/alt/ep em `path`. Devolve um JSON com o resumo. */
JNIEXPORT jstring JNICALL Java_expo_modules_katanausb_KatanaAudio_nativeRecord(
    JNIEnv *env, jclass cls, jint fd, jint iface, jint alt, jint ep, jint seconds, jstring jpath) {
  char out[2048];
  char err[256] = "";
  const char *path = (*env)->GetStringUTFChars(env, jpath, NULL);
  libusb_context *ctx = NULL;
  libusb_device_handle *h = NULL;
  struct libusb_transfer *xf[NXFER] = {0};
  Rec r;
  memset(&r, 0, sizeof r);
  r.minLen = 1 << 30;
  int claimed = 0, maxp = -1, interval = -1, rc;
  g_stop = 0;

  libusb_set_option(NULL, LIBUSB_OPTION_NO_DEVICE_DISCOVERY);
  if ((rc = libusb_init(&ctx)) != 0) { snprintf(err, sizeof err, "libusb_init: %s", libusb_error_name(rc)); goto done; }
  if ((rc = libusb_wrap_sys_device(ctx, (intptr_t)fd, &h)) != 0) {
    snprintf(err, sizeof err, "wrap_sys_device: %s", libusb_error_name(rc)); goto done;
  }
  libusb_device *dev = libusb_get_device(h);
  struct libusb_config_descriptor *cfg = NULL;
  if (libusb_get_active_config_descriptor(dev, &cfg) == 0) {
    for (int i = 0; i < cfg->bNumInterfaces; i++)
      for (int a = 0; a < cfg->interface[i].num_altsetting; a++) {
        const struct libusb_interface_descriptor *d = &cfg->interface[i].altsetting[a];
        if (d->bInterfaceNumber != iface || d->bAlternateSetting != alt) continue;
        for (int e = 0; e < d->bNumEndpoints; e++)
          if (d->endpoint[e].bEndpointAddress == ep) interval = d->endpoint[e].bInterval;
      }
    libusb_free_config_descriptor(cfg);
  }
  /* O snd-usb-audio do Android fica preso às interfaces 1/2: o Kotlin toma a interface à força antes
   * (claimInterface(force) no mesmo fd), e aqui o CLAIMINTERFACE vê que já é nossa. NÃO usar o auto-detach
   * da libusb: o DISCONNECT_CLAIM dela exclui o driver "usbfs" e devolve EBUSY se já tomamos a interface. */
  if ((rc = libusb_claim_interface(h, iface)) != 0) { snprintf(err, sizeof err, "claim %d: %s", iface, libusb_error_name(rc)); goto done; }
  claimed = 1;
  if ((rc = libusb_set_interface_alt_setting(h, iface, alt)) != 0) {
    snprintf(err, sizeof err, "alt %d: %s", alt, libusb_error_name(rc)); goto done;
  }
  maxp = libusb_get_max_alt_packet_size(dev, iface, alt, ep);
  if (maxp <= 0) { snprintf(err, sizeof err, "maxPacket: %s", libusb_error_name(maxp)); goto done; }

  r.f = fopen(path, "wb");
  if (!r.f) { snprintf(err, sizeof err, "não abriu %s", path); goto done; }

  for (int i = 0; i < NXFER; i++) {
    xf[i] = libusb_alloc_transfer(NPKT);
    unsigned char *buf = (unsigned char *)malloc((size_t)maxp * NPKT);
    libusb_fill_iso_transfer(xf[i], h, (unsigned char)ep, buf, maxp * NPKT, NPKT, on_xfer, &r, 1000);
    xf[i]->flags = LIBUSB_TRANSFER_FREE_BUFFER;
    libusb_set_iso_packet_lengths(xf[i], maxp);
    if ((rc = libusb_submit_transfer(xf[i])) != 0) {
      snprintf(err, sizeof err, "submit %d: %s", i, libusb_error_name(rc));
      break;
    }
    r.inflight++;
  }

  r.t0 = now();
  while (!err[0] && !g_stop && now() - r.t0 < seconds) {
    struct timeval tv = {0, 100000};
    rc = libusb_handle_events_timeout_completed(ctx, &tv, NULL);
    if (rc != 0 && rc != LIBUSB_ERROR_INTERRUPTED) { snprintf(err, sizeof err, "eventos: %s", libusb_error_name(rc)); break; }
    if (r.inflight == 0) { snprintf(err, sizeof err, "todas as transferências pararam (status %d)", r.lastXferStatus); break; }
  }
  r.stopping = 1;
  for (int i = 0; i < NXFER; i++) if (xf[i]) libusb_cancel_transfer(xf[i]);
  double tc = now();
  while (r.inflight > 0 && now() - tc < 3) {
    struct timeval tv = {0, 100000};
    libusb_handle_events_timeout_completed(ctx, &tv, NULL);
  }
  if (r.inflight == 0) {
    for (int i = 0; i < NXFER; i++) if (xf[i]) libusb_free_transfer(xf[i]);
  } else {
    LOGW("%d transferências não terminaram; vazando para não corromper memória", r.inflight);
  }

done:
  if (r.f) fclose(r.f);
  if (h && claimed) {
    libusb_set_interface_alt_setting(h, iface, 0);
    libusb_release_interface(h, iface);
  }
  if (h) libusb_close(h); /* fd é do Kotlin: a libusb não fecha fds embrulhados */
  if (ctx && r.inflight == 0) libusb_exit(ctx);
  (*env)->ReleaseStringUTFChars(env, jpath, path);

  double secs = (r.tLast > r.tFirst) ? r.tLast - r.tFirst : 0;
  long long frames = r.bytes / FRAME;
  snprintf(out, sizeof out,
           "{\"ok\":%s,\"error\":\"%s\",\"maxPacket\":%d,\"interval\":%d,\"requested\":%d,\"stopped\":%s,"
           "\"bytes\":%lld,\"frames\":%lld,\"seconds\":%.3f,\"rate\":%.1f,\"packets\":%lld,\"empty\":%lld,"
           "\"errors\":%lld,\"firstErr\":%d,\"xferErrors\":%d,\"misaligned\":%lld,\"absurd\":%lld,"
           "\"writeErrors\":%lld,\"minLen\":%d,\"maxLen\":%d,\"peakDb\":[%.1f,%.1f,%.1f,%.1f]}",
           err[0] ? "false" : "true", err, maxp, interval, seconds, g_stop ? "true" : "false",
           r.bytes, frames, secs, secs > 0 ? frames / secs : 0.0, r.packets, r.empty, r.errors, r.firstErr,
           r.xferErrors, r.misaligned, r.absurd, r.writeErrors, r.minLen == (1 << 30) ? 0 : r.minLen, r.maxLen,
           db(r.peak[0]), db(r.peak[1]), db(r.peak[2]), db(r.peak[3]));
  return (*env)->NewStringUTF(env, out);
}
