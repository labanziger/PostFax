#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// Grove Chainable RGB LED v2.0 (P9813), driven from its own FreeRTOS task.
//
// Priority, highest first:
//   1. feedback flash   (short local blink, e.g. button acknowledged)
//   2. system state     (no Wi-Fi, hotspot, no cloud, OTA) - set by firmware
//   3. temporary effect (cloud "led" command with duration_ms > 0)
//   4. base effect      (cloud "led" command with duration_ms = 0, persisted)

enum class LedSystem : uint8_t { None, NoWifi, Portal, NoCloud, Ota };

void ledBegin();
void ledSetSystem(LedSystem s);
// Apply a cloud "led" command. Returns false and fills err on invalid input.
bool ledApply(JsonObjectConst cmd, String& err);
void ledFlash(uint32_t rgb, uint8_t times = 1);
// Current base effect as JSON (for the state message).
void ledDescribe(JsonObject out);
