#pragma once
#include <ArduinoJson.h>

// Device log: every line goes to USB serial and into a small ring buffer that
// the HTTPS transport ships to the cloud with each exchange (admin portal → Logboek).
// level: 'i' info, 'w' warning, 'e' error.
void logBegin();
void logf(char level, const char* fmt, ...) __attribute__((format(printf, 2, 3)));

// Copies up to `max` unsent lines into `out` and returns the sequence number of the
// last one copied (0 when nothing was copied). Call logAck(seq) after the server
// accepted them; unacknowledged lines are sent again with the next exchange.
uint32_t logCollect(JsonArray out, size_t max);
void logAck(uint32_t seq);
