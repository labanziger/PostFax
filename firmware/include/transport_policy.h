#pragma once
#include <stdint.h>
#include <stddef.h>

namespace postfax {
constexpr uint32_t PollMs = 30000;
constexpr size_t MaxEvents = 8;
constexpr size_t MaxCommands = 4;
constexpr size_t MaxResponse = 16384;
constexpr size_t MaxCommand = 3500;
constexpr size_t TerminalSlots = 8;
constexpr size_t VolatileSlots = 16;
constexpr uint32_t MinimumClock = 1700000000;
constexpr bool due(uint32_t now, uint32_t at) { return static_cast<int32_t>(now - at) >= 0; }
constexpr uint32_t baseBackoff(unsigned failures) { return failures > 5 ? 60000 : 2000U << (failures ? failures - 1 : 0); }
constexpr uint32_t backoff(unsigned failures, uint32_t jitter, uint32_t retryAfter = 0) {
  return retryAfter > baseBackoff(failures) + jitter % 501 ? retryAfter : baseBackoff(failures) + jitter % 501;
}
constexpr bool hexDigit(char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }
constexpr bool hexIdAt(const char* text, size_t n) { return !text ? false : n == 32 ? text[n] == 0 : hexDigit(text[n]) && hexIdAt(text, n + 1); }
constexpr bool hexId(const char* text) { return hexIdAt(text, 0); }
constexpr bool clockWithinRequest(uint64_t sent, uint64_t received, uint64_t server) {
  return sent <= received && server + 5000 >= sent && server <= received + 5000;
}
}
