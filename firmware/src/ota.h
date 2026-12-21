#pragma once
#include <Arduino.h>

// Cloud OTA with software rollback.
// After an update the new firmware must reach the cloud within OTA_VALIDATE_TIMEOUT_MS
// and within OTA_MAX_BOOT_TRIES boots; otherwise the previous firmware is restored.

using OtaStatusFn = void (*)(const char* status, const String& version, const char* error);

void otaBootCheck();                       // call early in setup()
void otaLoop(bool cloudConnected);         // call every loop
bool otaInProgress();
// Blocks while downloading. On success it reboots and never returns; otherwise returns an error code.
const char* otaRun(const String& url, const String& sha256, uint32_t size, const String& version,
                   OtaStatusFn onStatus);
// Outcome of the last update ("success" or "rolled_back"), reported once after boot. Empty if none.
String otaTakeReport(String& version);
// After an image was written another way (the hotspot's firmware page): put it on the same
// trial as a cloud update, so it rolls back unless it reaches the cloud.
void otaMarkPending(const String& version);
