// g++ -std=c++17 -Wall -o /tmp/baud firmware/test/printer_baud_test.cpp && /tmp/baud
#include <cstdio>
#include <cstdlib>
#include "../src/printer_baud.h"

struct Fake {
  uint32_t port = 0, printer = 9600, pending = 0;
  bool replies = true, understands = true, needsPower = false;
  int moves = 0, noise = 0;
  void open(uint32_t b) { port = b; }
  void pause(int) {}
  int ask() { return !replies ? -1 : port == printer ? 0x12 : noise ? noise++ : -1; }
  void sendBaud(uint32_t b) {
    moves++;
    if (port != printer || !understands) return;
    if (needsPower) pending = b; else printer = b;
  }
  void powerCycle() { if (pending) { printer = pending; pending = 0; } }
};
int checks = 0;
#define CHECK(x) do { checks++; if (!(x)) { printf("FAIL line %d: %s\n", __LINE__, #x); exit(1); } } while (0)

int main() {
  { Fake f; PrinterBaud<Fake> b(f); CHECK(b.find(9600)); CHECK(b.active == 9600 && f.moves == 0);
    CHECK(b.move(115200) == BaudMove::Done); CHECK(b.active == 115200 && f.printer == 115200 && f.port == 115200);
    CHECK(b.move(9600) == BaudMove::Done); CHECK(b.active == 9600 && f.port == 9600); }
  { Fake f; f.understands = false; PrinterBaud<Fake> b(f); b.use(9600);  // ignores the command
    CHECK(b.move(115200) == BaudMove::AfterPowerCycle); CHECK(b.active == 9600 && f.port == 9600);
    PrinterBaud<Fake> next(f); CHECK(next.find(115200)); CHECK(next.active == 9600 && f.port == 9600); }
  { Fake f; f.needsPower = true; PrinterBaud<Fake> b(f); b.use(9600);  // new rate only after a power cycle
    CHECK(b.move(115200) == BaudMove::AfterPowerCycle); CHECK(b.active == 9600); f.powerCycle();
    PrinterBaud<Fake> next(f); CHECK(next.find(115200)); CHECK(next.active == 115200 && f.moves == 1); }
  { Fake f; f.replies = false; PrinterBaud<Fake> b(f); b.use(9600);  // answer wire missing: nothing is sent
    CHECK(b.move(115200) == BaudMove::NoReply); CHECK(f.moves == 0 && f.port == 9600);
    CHECK(!b.find(9600)); CHECK(b.active == 9600 && f.port == 9600 && f.moves == 0); }
  { Fake f; f.printer = 115200; PrinterBaud<Fake> b(f);  // board was reset, printer still fast
    CHECK(b.find(9600)); CHECK(b.active == 9600 && f.printer == 9600); }
  { Fake f; PrinterBaud<Fake> b(f);  // printer went back to factory settings: one repair per boot
    CHECK(b.find(115200)); CHECK(f.printer == 115200 && f.moves == 1); f.printer = 9600;
    CHECK(b.find(115200)); CHECK(b.active == 9600 && f.port == 9600 && f.moves == 1); }
  { Fake f; f.noise = 1; PrinterBaud<Fake> b(f); CHECK(b.find(115200)); CHECK(b.active == 115200); }  // noise at a wrong rate
  printf("%d checks ok\n", checks);
}
