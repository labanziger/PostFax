#pragma once
#include <WiFiClientSecure.h>

// Approved public root bundle embedded at build time. All production paths
// fail closed when no CA or trustworthy clock is available.
const char* tlsCaPem();
bool tlsConfigure(WiFiClientSecure& client);
bool tlsAllowedUrl(const String& url);
