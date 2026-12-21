#pragma once
#include <ArduinoJson.h>

// Device log: every line goes to USB serial and into a small ring buffer that
// the HTTPS transport ships to the cloud with each exchange (admin portal → Logboek).
// level: 'i' info, 'w' warning, 'e' error.
//
// The ring lives in RTC memory that a restart does not clear. Lines that had not reached
// the cloud before a crash, watchdog, reboot or (if the voltage held) a brown-out are sent
// after the restart, marked "(voor herstart)". A crash also leaves its reason and code
// addresses, reported at the next start (decode them with: pfx crash <printer>).

// Call first in setup(): restores the surviving lines and reports a crash from the last run.
void logBegin();
void logf(char level, const char* fmt, ...) __attribute__((format(printf, 2, 3)));

// Copies up to `max` unsent lines into `out` and returns the sequence number of the
// last one copied (0 when nothing was copied). Call logAck(seq) after the server
// accepted them; unacknowledged lines are sent again with the next exchange.
uint32_t logCollect(JsonArray out, size_t max);
void logAck(uint32_t seq);

// Every line still in the ring (sent or not), oldest first, as plain text. For the hotspot
// page (Geavanceerd → Logboek), which works without the cloud.
void logDump(Print& out);
