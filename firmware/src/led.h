#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// Grove Chainable RGB LED v2.0 (P9813), driven from its own FreeRTOS task.
//
// Priority, highest first:
//   1. feedback flash   (short local blink, e.g. button acknowledged)
//   2. system state     (no Wi-Fi, hotspot, no cloud, OTA) - set by firmware
//   3. temporary effect (cloud "led" command with duration_ms > 0, or declared overlay)
//   4. base effect      (cloud "led" command with duration_ms = 0, or declared base; persisted)
//
// Servers that see the `led_state` capability declare the LED in every poll reply
// instead of sending commands (docs/DEVICE-HTTPS-V1.md).

enum class LedSystem : uint8_t { None, NoWifi, Portal, NoCloud, Ota };

void ledBegin();
void ledSetSystem(LedSystem s);
// Apply a cloud "led" command. Returns false and fills err on invalid input.
bool ledApply(JsonObjectConst cmd, String& err);
// Follow a declared LED: apply the base only when it differs from what is shown (no
// flash write per poll), and start an overlay once per id for leftMs. A null overlay
// ends one the server started earlier.
void ledDeclare(JsonObjectConst base, JsonObjectConst overlay, int32_t leftMs);
void ledFlash(uint32_t rgb, uint8_t times = 1);
// Busy: blinking in the mail colour from a press until the print is out. Local, so it starts at once
// instead of a poll later. It ends by itself after `ms`, or with ledBusyEnd().
void ledBusy(uint32_t ms);
void ledBusyEnd();
// The cloud's light says post is waiting (in the colour the owner picked).
bool ledShowsMail();
// Current base effect as JSON (for the state message), plus the last declared overlay id.
void ledDescribe(JsonObject out);
