#include "button.h"
#include "settings.h"

namespace {
bool stable = false;        // debounced "pressed"
bool lastRaw = false;
uint32_t rawChangedMs = 0;
uint32_t pressStartMs = 0;
bool portalFired = false;
bool shortPending = false;  // waiting to see if a second press follows
uint32_t shortDeadlineMs = 0;
bool secondPress = false;   // current press started within the double-press gap

bool readRaw() {
  bool high = digitalRead(PIN_BUTTON) == HIGH;
  return settings.buttonNormallyClosed ? !high : high;
}
}  // namespace

void buttonBegin() {
  pinMode(PIN_BUTTON, INPUT_PULLDOWN);
  delay(5);
  lastRaw = stable = readRaw();
  rawChangedMs = millis();
  Serial.printf("[button] GPIO%d level at boot: %s (mode: %s)\n", PIN_BUTTON,
                digitalRead(PIN_BUTTON) ? "HIGH" : "LOW",
                settings.buttonNormallyClosed ? "opens when pressed" : "closes when pressed");
}

bool buttonIsPressed() { return stable; }

ButtonEvent buttonPoll() {
  uint32_t now = millis();
  bool raw = readRaw();
  if (raw != lastRaw) {
    lastRaw = raw;
    rawChangedMs = now;
    Serial.printf("[button] GPIO%d raw %s\n", PIN_BUTTON, digitalRead(PIN_BUTTON) ? "HIGH" : "LOW");
  }

  if (raw != stable && now - rawChangedMs >= BUTTON_DEBOUNCE_MS) {
    stable = raw;
    if (stable) {  // pressed
      pressStartMs = now;
      portalFired = false;
      secondPress = shortPending;
      shortPending = false;
    } else {       // released
      uint32_t held = now - pressStartMs;
      if (portalFired) return ButtonEvent::None;
      if (held >= BUTTON_LONG_MS) return ButtonEvent::Long;
      if (secondPress) { secondPress = false; return ButtonEvent::Double; }
      shortPending = true;
      shortDeadlineMs = now + BUTTON_DOUBLE_GAP_MS;
    }
  }

  if (stable && !portalFired && now - pressStartMs >= BUTTON_PORTAL_MS) {
    portalFired = true;
    secondPress = false;
    return ButtonEvent::Portal;
  }
  if (shortPending && !stable && (int32_t)(now - shortDeadlineMs) >= 0) {
    shortPending = false;
    return ButtonEvent::Short;
  }
  return ButtonEvent::None;
}

const char* buttonEventName(ButtonEvent e) {
  switch (e) {
    case ButtonEvent::Short: return "short";
    case ButtonEvent::Double: return "double";
    case ButtonEvent::Long: return "long";
    case ButtonEvent::Portal: return "portal";
    default: return "none";
  }
}
