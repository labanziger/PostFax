#include "logbuf.h"
#include <Arduino.h>
#include <stdarg.h>
#include <time.h>

namespace {
constexpr size_t Lines = 40, Width = 120;
struct Line { uint32_t seq = 0, ms = 0; char level = 'i'; char text[Width] = {}; };
Line ring[Lines];
uint32_t nextSeq = 1;   // sequence number of the next line
uint32_t ackedSeq = 0;  // every line up to here reached the cloud
uint32_t dropped = 0;   // unsent lines overwritten because the buffer was full
SemaphoreHandle_t mutex = nullptr;
}  // namespace

void logBegin() {
  if (!mutex) mutex = xSemaphoreCreateMutex();
}

void logf(char level, const char* fmt, ...) {
  char text[Width];
  va_list args;
  va_start(args, fmt);
  vsnprintf(text, sizeof text, fmt, args);
  va_end(args);
  Serial.printf("[%c] %s\n", level, text);
  if (!mutex) return;
  xSemaphoreTake(mutex, portMAX_DELAY);
  uint32_t seq = nextSeq++;
  Line& line = ring[seq % Lines];
  if (line.seq > ackedSeq) dropped++;
  line.seq = seq;
  line.ms = millis();
  line.level = level == 'e' || level == 'w' ? level : 'i';
  strlcpy(line.text, text, sizeof line.text);
  xSemaphoreGive(mutex);
}

uint32_t logCollect(JsonArray out, size_t max) {
  if (!mutex || !max) return 0;
  time_t clock = time(nullptr);
  uint64_t nowMs = clock > 1700000000 ? (uint64_t)clock * 1000ULL : 0;
  uint32_t last = 0;
  xSemaphoreTake(mutex, portMAX_DELAY);
  uint32_t oldest = nextSeq > Lines ? nextSeq - Lines : 1;
  uint32_t first = ackedSeq + 1 > oldest ? ackedSeq + 1 : oldest;
  if (dropped && first < nextSeq) {
    JsonObject o = out.add<JsonObject>();
    o["l"] = "w";
    o["m"] = String(dropped) + " logregels overgeslagen (buffer vol)";
  }
  for (uint32_t seq = first; seq < nextSeq && out.size() < max; ++seq) {
    const Line& line = ring[seq % Lines];
    if (line.seq != seq) continue;
    JsonObject o = out.add<JsonObject>();
    o["l"] = line.level == 'e' ? "e" : line.level == 'w' ? "w" : "i";
    o["m"] = String(line.text);
    if (nowMs) o["t"] = nowMs - (uint64_t)(millis() - line.ms);
    last = seq;
  }
  xSemaphoreGive(mutex);
  return last;
}

void logAck(uint32_t seq) {
  if (!mutex || !seq) return;
  xSemaphoreTake(mutex, portMAX_DELAY);
  if (seq > ackedSeq) ackedSeq = seq;
  dropped = 0;
  xSemaphoreGive(mutex);
}
