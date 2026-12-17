#include "tls.h"
#include <time.h>
#include "https_transport.h"
#include "transport_policy.h"

extern const char ca_pem_start[] asm("_binary_certs_ca_pem_start");

const char* tlsCaPem() {
  return strstr(ca_pem_start, "-----BEGIN CERTIFICATE-----") ? ca_pem_start : nullptr;
}

bool tlsConfigure(WiFiClientSecure& client) {
  const char* ca = tlsCaPem();
  if (!ca || time(nullptr) < postfax::MinimumClock) return false;
  client.setCACert(ca);
  client.setHandshakeTimeout(10);
  return true;
}

namespace {
SemaphoreHandle_t tlsMutex() {
  static SemaphoreHandle_t mutex = xSemaphoreCreateMutex();  // created by tlsBegin() in setup()
  return mutex;
}
}  // namespace

void tlsBegin() { tlsMutex(); }

TlsLock::TlsLock(uint32_t waitMs) {
  SemaphoreHandle_t mutex = tlsMutex();
  ok = mutex && xSemaphoreTake(mutex, waitMs == UINT32_MAX ? portMAX_DELAY : pdMS_TO_TICKS(waitMs)) == pdTRUE;
}
TlsLock::~TlsLock() {
  if (ok) xSemaphoreGive(tlsMutex());
}

size_t tlsReadFully(Client& client, uint8_t* buf, size_t len, uint32_t stallMs) {
  size_t got = 0;
  uint32_t last = millis();
  while (got < len) {
    int avail = client.available();
    if (avail > 0) {
      int n = client.read(buf + got, min((size_t)avail, len - got));
      if (n > 0) {
        got += n;
        last = millis();
        continue;
      }
    }
    if (avail < 0 || !client.connected() || millis() - last >= stallMs) break;
    delay(2);
  }
  return got;
}

bool tlsAllowedUrl(const String& url) {
  // Portal edits happen on the main task while a download uses another task.
  // Read the canonical origin under the transport lock, never a mutable String.
  String origin = httpTransportOrigin();
  while (origin.endsWith("/")) origin.remove(origin.length() - 1);
  if (!origin.startsWith("https://") || origin.indexOf('/', 8) >= 0 || origin.indexOf('@') >= 0 || origin.indexOf('?') >= 0 || origin.indexOf('#') >= 0) return false;
  return url.startsWith(origin + "/") && url.indexOf('\\') < 0;
}
