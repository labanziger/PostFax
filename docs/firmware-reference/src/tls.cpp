#include "tls.h"

extern const char ca_pem_start[] asm("_binary_certs_ca_pem_start");

const char* tlsCaPem() {
  return strstr(ca_pem_start, "-----BEGIN CERTIFICATE-----") ? ca_pem_start : nullptr;
}

void tlsConfigure(WiFiClientSecure& client) {
  const char* ca = tlsCaPem();
  if (ca) {
    client.setCACert(ca);
  } else {
    Serial.println("[tls] no CA in certs/ca.pem: HTTPS without server verification");
    client.setInsecure();
  }
}
