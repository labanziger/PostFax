// These tests are evaluated by both actual ESP32 compilers on every build.
// For a desktop compiler: c++ -std=c++11 -Iinclude -DPOSTFAX_HOST_TEST
// src/transport_policy_checks.cpp -o policy-tests && ./policy-tests
#include "transport_policy.h"
static_assert(postfax::PollMs == 30000, "free-tier heartbeat budget");
static_assert(postfax::MaxEvents == 8 && postfax::MaxCommands == 4, "bounded exchange");
static_assert(postfax::hexId("00112233445566778899aabbccddeeff"), "valid boot id");
static_assert(!postfax::hexId("00112233445566778899AABBCCDDEEFF"), "uppercase is not canonical");
static_assert(!postfax::hexId("00112233445566778899aabbccddeef"), "short id rejected");
static_assert(!postfax::hexId("00112233445566778899aabbccddeeff0"), "long id rejected");
static_assert(!postfax::hexId(nullptr) && !postfax::hexId(""), "missing id rejected");
static_assert(postfax::backoff(1, 0) == 2000 && postfax::backoff(2, 0) == 4000, "exponential backoff");
static_assert(postfax::backoff(30, 0) == 60000, "bounded reconnect delay");
static_assert(postfax::backoff(1, 0, 90000) == 90000, "Retry-After takes precedence");
static_assert(postfax::backoff(1, 500) == 2500, "bounded jitter");
static_assert(postfax::due(0, 0) && !postfax::due(1, 2), "deadline boundary");
static_assert(postfax::due(5, UINT32_MAX - 5) && !postfax::due(UINT32_MAX - 5, 5), "millis rollover");
static_assert(postfax::clockWithinRequest(100000, 109000, 101000), "slow valid session response is not clock skew");
static_assert(!postfax::clockWithinRequest(100000, 109000, 94000), "server behind request window rejected");
static_assert(!postfax::clockWithinRequest(100000, 109000, 115000), "server ahead of response window rejected");
#ifdef POSTFAX_HOST_TEST
int main() { return 0; }
#endif
