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

bool tlsAllowedUrl(const String& url) {
  // Portal edits happen on the main task while a download uses another task.
  // Read the canonical origin under the transport lock, never a mutable String.
  String origin = httpTransportOrigin();
  while (origin.endsWith("/")) origin.remove(origin.length() - 1);
  if (!origin.startsWith("https://") || origin.indexOf('/', 8) >= 0 || origin.indexOf('@') >= 0 || origin.indexOf('?') >= 0 || origin.indexOf('#') >= 0) return false;
  return url.startsWith(origin + "/") && url.indexOf('\\') < 0;
}
