#pragma once
#include <stdint.h>

// Which baud rate the EM5820 listens to, and moving it to another one. No Arduino in here, so
// test/printer_baud_test.cpp runs it on a computer against a pretend printer.
//
// Port needs: open(baud), ask() -> status byte or -1, sendBaud(baud), pause(ms).
// Every step is checked by asking the printer something: a rate without an answer is never kept.
constexpr uint32_t PRINTER_FACTORY_BAUD = 9600;
constexpr uint32_t PRINTER_FAST_BAUD = 115200;

enum class BaudMove : uint8_t { Done, AfterPowerCycle, NoReply, Lost };

template <class Port>
struct PrinterBaud {
  Port& port;
  uint32_t active = PRINTER_FACTORY_BAUD;
  bool repaired = false;  // one automatic repair per boot: the printer keeps the rate in flash

  explicit PrinterBaud(Port& p) : port(p) {}

  void use(uint32_t baud) { active = baud; port.open(baud); }

  // Two equal answers; a wrong rate gives silence or noise.
  bool answers() {
    int last = -1;
    for (int i = 0, silent = 0; i < 4 && silent < 2; i++) {
      int reply = port.ask();
      if (reply < 0) { silent++; continue; }
      if (reply == last) return true;
      last = reply;
    }
    return false;
  }

  // The printer answers at `active` now; afterwards `active` is where it really listens.
  BaudMove move(uint32_t to) {
    const uint32_t from = active;
    if (!answers()) return BaudMove::NoReply;
    if (to == from) return BaudMove::Done;
    port.sendBaud(to);
    port.pause(400);
    use(to);
    if (answers()) return BaudMove::Done;
    use(from);
    return answers() ? BaudMove::AfterPowerCycle : BaudMove::Lost;
  }

  // At start, or when the printer went silent. True when it answers at some rate.
  bool find(uint32_t wanted) {
    const uint32_t rates[] = {wanted, wanted, PRINTER_FACTORY_BAUD, PRINTER_FAST_BAUD};  // twice: it may still be starting
    for (int i = 0; i < 4; i++) {
      if (i > 1 && rates[i] == wanted) continue;
      use(rates[i]);
      if (!answers()) continue;
      if (active != wanted && !repaired) { repaired = true; move(wanted); }
      return true;
    }
    use(wanted);
    return false;
  }
};
