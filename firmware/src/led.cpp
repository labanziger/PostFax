#include "led.h"
#include <math.h>
#include "settings.h"

namespace {

enum class Effect : uint8_t { Off, Solid, Breathe, Blink, Pulse, Rainbow };

struct Anim {
  Effect effect = Effect::Off;
  uint32_t color = 0xFFFFFF;
  uint32_t periodMs = 2000;
  uint8_t brightness = 255;
  uint32_t startMs = 0;
  uint32_t untilMs = 0;  // 0 = no end
};

SemaphoreHandle_t lock;
Anim baseAnim, tempAnim;
bool tempActive = false;
bool overlayRunning = false;  // the temporary effect came from a declared overlay
String overlayId;             // id of the last declared overlay shown
LedSystem sys = LedSystem::None;
Anim busyAnim;             // blinking in the mail colour while a press or a print is under way
bool busyActive = false;
uint32_t flashColor = 0;
uint8_t flashLeft = 0;  // remaining on/off halves
uint32_t flashNextMs = 0;
bool flashOn = false;

const char* effectName(Effect e) {
  switch (e) {
    case Effect::Off: return "off";
    case Effect::Solid: return "solid";
    case Effect::Breathe: return "breathe";
    case Effect::Blink: return "blink";
    case Effect::Pulse: return "pulse";
    case Effect::Rainbow: return "rainbow";
  }
  return "off";
}

bool parseEffect(const char* s, Effect& e) {
  if (!s) return false;
  for (Effect c : {Effect::Off, Effect::Solid, Effect::Breathe, Effect::Blink, Effect::Pulse, Effect::Rainbow}) {
    if (strcmp(s, effectName(c)) == 0) { e = c; return true; }
  }
  return false;
}

bool parseColor(const char* s, uint32_t& out) {
  if (!s || s[0] != '#' || strlen(s) != 7) return false;
  for (int i = 1; i < 7; i++) if (!isxdigit((unsigned char)s[i])) return false;
  out = strtoul(s + 1, nullptr, 16);
  return true;
}

// ---- P9813 bit-bang ----
void sendByte(uint8_t b) {
  for (int i = 7; i >= 0; i--) {
    digitalWrite(PIN_LED_DATA, (b >> i) & 1);
    digitalWrite(PIN_LED_CLOCK, HIGH);
    delayMicroseconds(2);
    digitalWrite(PIN_LED_CLOCK, LOW);
    delayMicroseconds(2);
  }
}

void p9813Write(uint8_t r, uint8_t g, uint8_t b) {
  for (int i = 0; i < 4; i++) sendByte(0);  // start frame
  uint8_t flag = 0xC0 | ((~b >> 6) & 3) << 4 | ((~g >> 6) & 3) << 2 | ((~r >> 6) & 3);
  sendByte(flag);
  sendByte(b);
  sendByte(g);
  sendByte(r);
  for (int i = 0; i < 4; i++) sendByte(0);  // end frame
}

uint32_t scale(uint32_t rgb, float k) {
  if (k < 0) k = 0;
  if (k > 1) k = 1;
  uint8_t r = ((rgb >> 16) & 0xFF) * k, g = ((rgb >> 8) & 0xFF) * k, b = (rgb & 0xFF) * k;
  return (uint32_t)r << 16 | (uint32_t)g << 8 | b;
}

uint32_t hsv(float h) {  // h 0..1, full saturation and value
  float r = fabsf(h * 6 - 3) - 1, g = 2 - fabsf(h * 6 - 2), b = 2 - fabsf(h * 6 - 4);
  auto c = [](float v) { return (uint8_t)(255 * (v < 0 ? 0 : v > 1 ? 1 : v)); };
  return (uint32_t)c(r) << 16 | (uint32_t)c(g) << 8 | c(b);
}

uint32_t render(const Anim& a, uint32_t now) {
  uint32_t t = now - a.startMs;
  uint32_t p = a.periodMs ? a.periodMs : 1;
  float level = a.brightness / 255.0f;
  float phase = (t % p) / (float)p;
  switch (a.effect) {
    case Effect::Off: return 0;
    case Effect::Solid: return scale(a.color, level);
    case Effect::Breathe: {
      float k = (1 - cosf(2 * PI * phase)) / 2;
      return scale(a.color, level * k * k);
    }
    case Effect::Blink: return phase < 0.5f ? scale(a.color, level) : 0;
    case Effect::Pulse: {  // one breathe cycle, then dark
      if (t >= p) return 0;
      float k = (1 - cosf(2 * PI * phase)) / 2;
      return scale(a.color, level * k * k);
    }
    case Effect::Rainbow: return scale(hsv(phase), level);
  }
  return 0;
}

Anim systemAnim(LedSystem s) {
  Anim a;
  a.startMs = 0;
  switch (s) {
    case LedSystem::NoWifi:  a.effect = Effect::Breathe; a.color = 0xFF0000; a.periodMs = 2500; break;
    case LedSystem::Portal:  a.effect = Effect::Breathe; a.color = 0x0040FF; a.periodMs = 2500; break;
    case LedSystem::NoCloud: a.effect = Effect::Breathe; a.color = 0xFF8000; a.periodMs = 4000; a.brightness = 90; break;
    case LedSystem::Ota:     a.effect = Effect::Blink;   a.color = 0xA000FF; a.periodMs = 400; break;
    case LedSystem::None:    break;
  }
  return a;
}

void ledTask(void*) {
  uint32_t last = 0xFFFFFFFF;
  for (;;) {
    uint32_t now = millis();
    uint32_t out;
    xSemaphoreTake(lock, portMAX_DELAY);
    if (tempActive && tempAnim.untilMs && (int32_t)(now - tempAnim.untilMs) >= 0) tempActive = false;
    if (busyActive && (int32_t)(now - busyAnim.untilMs) >= 0) busyActive = false;
    if (flashLeft) {
      if ((int32_t)(now - flashNextMs) >= 0) {
        flashOn = !flashOn;
        flashLeft--;
        flashNextMs = now + 120;
      }
      out = flashOn ? flashColor : 0;
    } else if (sys != LedSystem::None) {
      out = render(systemAnim(sys), now);
    } else if (busyActive) {
      out = render(busyAnim, now);
    } else if (tempActive) {
      out = render(tempAnim, now);
    } else {
      out = render(baseAnim, now);
    }
    xSemaphoreGive(lock);
    out = scale(out, settings.ledMax / 255.0f);
    if (out != last) {
      p9813Write(out >> 16, (out >> 8) & 0xFF, out & 0xFF);
      last = out;
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

}  // namespace

void ledBegin() {
  lock = xSemaphoreCreateMutex();
  pinMode(PIN_LED_DATA, OUTPUT);
  pinMode(PIN_LED_CLOCK, OUTPUT);
  digitalWrite(PIN_LED_CLOCK, LOW);
  p9813Write(0, 0, 0);
  if (settings.ledJson.length()) {  // restore last persistent cloud state
    JsonDocument doc;
    if (!deserializeJson(doc, settings.ledJson)) {
      String err;
      ledApply(doc.as<JsonObjectConst>(), err);
    }
  }
  xTaskCreate(ledTask, "led", 3072, nullptr, 2, nullptr);
}

void ledSetSystem(LedSystem s) {
  xSemaphoreTake(lock, portMAX_DELAY);
  sys = s;
  xSemaphoreGive(lock);
}

bool ledApply(JsonObjectConst cmd, String& err) {
  Anim a;
  if (!parseEffect(cmd["effect"] | "", a.effect)) { err = "invalid_effect"; return false; }
  const char* c = cmd["color"] | "#FFFFFF";
  if (!parseColor(c, a.color)) { err = "invalid_color"; return false; }
  a.periodMs = constrain((long)(cmd["period_ms"] | 2000), 100L, 60000L);
  a.brightness = constrain((int)(cmd["brightness"] | 255), 0, 255);
  uint32_t duration = cmd["duration_ms"] | 0;
  a.startMs = millis();
  xSemaphoreTake(lock, portMAX_DELAY);
  if (duration > 0 || a.effect == Effect::Pulse) {
    if (duration == 0) duration = a.periodMs;
    a.untilMs = a.startMs + duration;
    tempAnim = a;
    tempActive = true;
  } else {
    baseAnim = a;
    tempActive = false;
  }
  overlayRunning = false;
  xSemaphoreGive(lock);
  if (duration == 0 && a.effect != Effect::Pulse) {
    JsonDocument keep;
    keep["effect"] = effectName(a.effect);
    keep["color"] = c;
    keep["period_ms"] = a.periodMs;
    keep["brightness"] = a.brightness;
    String s;
    serializeJson(keep, s);
    settingsSaveLed(s);
  }
  return true;
}

void ledDeclare(JsonObjectConst base, JsonObjectConst overlay, int32_t leftMs) {
  Anim b;
  if (base.isNull() || !parseEffect(base["effect"] | "", b.effect) || b.effect == Effect::Pulse) return;
  if (!parseColor(base["color"] | "#FFFFFF", b.color)) return;
  b.periodMs = constrain((long)(base["period_ms"] | 2000), 100L, 60000L);
  b.brightness = constrain((int)(base["brightness"] | 255), 0, 255);
  // Compare parsed values: a string compare on the colour's case would write flash every poll.
  xSemaphoreTake(lock, portMAX_DELAY);
  bool same = baseAnim.effect == b.effect && (b.effect == Effect::Off ||
    (baseAnim.color == b.color && baseAnim.periodMs == b.periodMs && baseAnim.brightness == b.brightness));
  xSemaphoreGive(lock);
  String err;
  if (!same) ledApply(base, err);  // ends any temporary effect, as a base command always did
  if (overlay.isNull()) {
    xSemaphoreTake(lock, portMAX_DELAY);
    if (overlayRunning) tempActive = false;
    overlayRunning = false;
    xSemaphoreGive(lock);
    return;
  }
  const char* id = overlay["id"] | "";
  Anim a;
  if (!*id || leftMs <= 0 || !parseEffect(overlay["effect"] | "", a.effect) || !parseColor(overlay["color"] | "#FFFFFF", a.color)) return;
  a.periodMs = constrain((long)(overlay["period_ms"] | 2000), 100L, 60000L);
  a.brightness = constrain((int)(overlay["brightness"] | 255), 0, 255);
  a.startMs = millis();
  a.untilMs = a.startMs + (uint32_t)min<int32_t>(leftMs, 600000);
  xSemaphoreTake(lock, portMAX_DELAY);
  // Once per id; again only if something (a base change) cut it short.
  if (overlayId != id || !(tempActive && overlayRunning)) {
    tempAnim = a;
    tempActive = true;
    overlayRunning = true;
    overlayId = id;
  }
  xSemaphoreGive(lock);
}

void ledFlash(uint32_t rgb, uint8_t times) {
  xSemaphoreTake(lock, portMAX_DELAY);
  flashColor = rgb;
  flashLeft = times * 2;
  flashOn = false;
  flashNextMs = millis();
  xSemaphoreGive(lock);
}

void ledBusy(uint32_t ms) {
  uint32_t now = millis();
  xSemaphoreTake(lock, portMAX_DELAY);
  if (!busyActive) {  // keep the rhythm when a press is followed by its print
    busyAnim = Anim();
    busyAnim.effect = Effect::Blink;
    // The owner picks the mail colour on the site; the base shows it while post waits.
    busyAnim.color = baseAnim.effect != Effect::Off ? (baseAnim.color & 0xFFFFFF) : 0x00CC66;
    busyAnim.periodMs = 600;
    busyAnim.startMs = now;
  }
  busyAnim.untilMs = now + ms;
  busyActive = true;
  xSemaphoreGive(lock);
}

void ledBusyEnd() {
  xSemaphoreTake(lock, portMAX_DELAY);
  busyActive = false;
  xSemaphoreGive(lock);
}

bool ledShowsMail() {
  xSemaphoreTake(lock, portMAX_DELAY);
  // Post waits: solid in any colour, or breathing in any colour but white (white breathing
  // means "waiting to be claimed").
  uint32_t c = baseAnim.color & 0xFFFFFF;
  bool mail = baseAnim.effect == Effect::Solid || (baseAnim.effect == Effect::Breathe && c != 0xFFFFFF);
  xSemaphoreGive(lock);
  return mail;
}

void ledDescribe(JsonObject out) {
  xSemaphoreTake(lock, portMAX_DELAY);
  Anim a = baseAnim;
  String overlay = overlayId;
  xSemaphoreGive(lock);
  if (overlay.length()) out["overlay"] = overlay;
  out["effect"] = effectName(a.effect);
  char c[8];
  snprintf(c, sizeof c, "#%06X", (unsigned)(a.color & 0xFFFFFF));
  out["color"] = c;
  out["period_ms"] = a.periodMs;
  out["brightness"] = a.brightness;
}
