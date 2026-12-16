#pragma once
#include <WiFiClientSecure.h>

// Approved public root bundle embedded at build time. All production paths
// fail closed when no CA or trustworthy clock is available.
const char* tlsCaPem();
bool tlsConfigure(WiFiClientSecure& client);
bool tlsAllowedUrl(const String& url);

void tlsBegin();  // call once from setup()

// One TLS session at a time: the cloud poll, a bitmap chunk and an OTA download
// each need ~40 KB of heap, and two at once starved the ESP32-C3.
class TlsLock {
 public:
  explicit TlsLock(uint32_t waitMs = UINT32_MAX);
  ~TlsLock();
  bool held() const { return ok; }
 private:
  bool ok = false;
};
