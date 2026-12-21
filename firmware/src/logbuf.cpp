#include "logbuf.h"
#include <Arduino.h>
#include <esp_attr.h>
#include <esp_rom_crc.h>
#include <esp_spi_flash.h>
#include <soc/soc.h>
#include <soc/soc_memory_types.h>
#include <stdarg.h>
#include <stddef.h>
#include <time.h>
#include "esp_private/panic_internal.h"
#if CONFIG_IDF_TARGET_ARCH_RISCV
#include "riscv/rvruntime-frames.h"
#else
#include "esp_debug_helpers.h"
#include "xtensa/xtensa_context.h"
#endif

namespace {
constexpr size_t Lines = 40, Width = 120, MaxPcs = 8;
// Change StoreMagic whenever Store changes shape: a restart into a build with another
// layout must start empty instead of reading the old bytes the wrong way.
constexpr uint32_t StoreMagic = 0x50464c31;  // "PFL1"
constexpr uint32_t CrashMagic = 0x50464331;  // "PFC1"

struct Line {
  uint32_t seq, ms, unix, boot;  // unix: wall-clock seconds when the clock was set, else 0
  char level;
  char text[Width];
  char pad[3];
  uint32_t crc;  // over everything above: a line a crash cut off halfway is dropped
};
struct Crash {
  uint32_t magic;
  int32_t kind;           // panic_exception_t
  uint32_t abort;         // abort() was called
  uint32_t cause, value;  // RISC-V mcause/mtval, Xtensa exccause/excvaddr
  uint32_t count;
  uint32_t pcs[MaxPcs];
  char reason[40];
  char task[16];
  uint32_t crc;
};
struct Store {
  uint32_t magic, size, boot, ackedSeq;
  char fw[16];  // the version that wrote these lines (and the crash record)
  Crash crash;
  Line ring[Lines];
};
static_assert(sizeof(Line) == 144, "Line must have no hidden padding: the crc covers raw bytes");
static_assert(offsetof(Crash, crc) + sizeof(uint32_t) == sizeof(Crash), "Crash must have no hidden padding");

// RTC memory is not cleared by a restart and the heap stays out of it. Power-on fills it
// with noise, so nothing in it is trusted without the magic, the size and a checksum.
RTC_NOINIT_ATTR Store store;
uint32_t nextSeq = 1;  // rebuilt from the surviving lines at boot
uint32_t dropped = 0;  // unsent lines overwritten because the buffer was full
SemaphoreHandle_t mutex = nullptr;

uint32_t IRAM_ATTR crcOf(const void* data, size_t len) {
  return esp_rom_crc32_le(0, static_cast<const uint8_t*>(data), len);
}

bool lineValid(const Line& line, size_t slot) {
  if (!line.seq || line.seq % Lines != slot) return false;
  if (line.level != 'i' && line.level != 'w' && line.level != 'e') return false;
  if (!memchr(line.text, 0, sizeof line.text)) return false;
  return line.crc == crcOf(&line, offsetof(Line, crc));
}

void copyString(char* out, size_t size, const char* in, size_t inSize) {
  size_t n = strnlen(in, inSize);
  if (n >= size) n = size - 1;
  memcpy(out, in, n);
  out[n] = 0;
}

void reportCrash(const Crash& c, const char* fw) {
  char reason[sizeof c.reason], task[sizeof c.task];
  copyString(reason, sizeof reason, c.reason, sizeof c.reason);
  copyString(task, sizeof task, c.task, sizeof c.task);
  const char* what = c.abort                          ? "abort()"
                     : c.kind == PANIC_EXCEPTION_IWDT ? "interrupt-watchdog"
                     : c.kind == PANIC_EXCEPTION_TWDT ? "taak-watchdog"
                     : reason[0]                      ? reason
                                                      : "fout";
  logf('e', "Crash vorige start (Slip %s): %s, taak %s, oorzaak %u, waarde 0x%x.", fw, what, task[0] ? task : "?",
       (unsigned)c.cause, (unsigned)c.value);
  char list[MaxPcs * 9 + 1] = "";
  size_t used = 0;
  for (uint32_t i = 0; i < c.count && i < MaxPcs; i++)
    used += snprintf(list + used, sizeof list - used, "%s%08x", i ? " " : "", (unsigned)c.pcs[i]);
  if (used) logf('e', "Crash-adressen (%s): %s", fw, list);
}

// ---- Runs inside the panic handler: IRAM only, no locks, no flash, no libc. ----

bool IRAM_ATTR readable(const void* p) { return esp_ptr_in_dram(p) || esp_ptr_in_rtc_dram_fast(p); }

bool IRAM_ATTR codeAddress(uint32_t a) {
  return (a >= SOC_IROM_LOW && a < SOC_IROM_HIGH) || (a >= SOC_IRAM_LOW && a < SOC_IRAM_HIGH);
}

void IRAM_ATTR copyPanicText(char* out, size_t size, const char* in) {
  size_t i = 0;
  // A string in flash is readable only while the flash cache is on; anything else is not read.
  if (in && (readable(in) || (esp_ptr_in_drom(in) && spi_flash_cache_enabled())))
    for (; i + 1 < size && in[i]; ++i) out[i] = in[i];
  for (; i < size; ++i) out[i] = 0;
}

#if !CONFIG_IDF_TARGET_ARCH_RISCV
// Same as esp_cpu_process_stack_pc(), kept here so it is certainly in IRAM.
inline uint32_t IRAM_ATTR callerPc(uint32_t pc) {
  if (pc & 0x80000000) pc = (pc & 0x3fffffff) | 0x40000000;
  return pc - 3;
}
#endif

void IRAM_ATTR recordCrash(const panic_info_t* info) {
  Crash& c = store.crash;
  c.magic = CrashMagic;
  c.kind = info->exception;
  c.abort = g_panic_abort;
  c.cause = c.value = c.count = 0;
  for (uint32_t i = 0; i < MaxPcs; i++) c.pcs[i] = 0;
  const char* task = nullptr;
  if (xTaskGetSchedulerState() != taskSCHEDULER_NOT_STARTED && xTaskGetCurrentTaskHandle()) task = pcTaskGetName(nullptr);
  copyPanicText(c.reason, sizeof c.reason, info->reason);
  copyPanicText(c.task, sizeof c.task, task);
#if CONFIG_IDF_TARGET_ARCH_RISCV
  const RvExcFrame* f = static_cast<const RvExcFrame*>(info->frame);
  if (f && readable(f)) {
    c.cause = f->mcause;
    c.value = f->mtval;
    c.pcs[c.count++] = f->mepc;
    if (codeAddress(f->ra)) c.pcs[c.count++] = f->ra;
    // No unwinder on RISC-V: list the code addresses found on the stack, mostly return addresses.
    uint32_t sp = f->sp;
    if (esp_stack_ptr_is_sane(sp))
      for (uint32_t i = 0; i < 128 && c.count < MaxPcs; i++) {
        const uint32_t* word = reinterpret_cast<const uint32_t*>(sp + 4 * i);
        if (!readable(word)) break;
        if (codeAddress(*word) && *word != c.pcs[c.count - 1]) c.pcs[c.count++] = *word;
      }
  }
#else
  const XtExcFrame* f = static_cast<const XtExcFrame*>(info->frame);
  if (f && readable(f)) {
    c.cause = f->exccause;
    c.value = f->excvaddr;
    esp_backtrace_frame_t frame = {(uint32_t)f->pc, (uint32_t)f->a1, (uint32_t)f->a0, f};
    c.pcs[c.count++] = callerPc(frame.pc);
    while (c.count < MaxPcs && frame.next_pc && esp_backtrace_get_next_frame(&frame)) c.pcs[c.count++] = callerPc(frame.pc);
  }
#endif
  c.crc = crcOf(&c, offsetof(Crash, crc));
}
}  // namespace

// Linked in with -Wl,--wrap=esp_panic_handler: note the crash, then let ESP-IDF print and restart.
extern "C" void __real_esp_panic_handler(panic_info_t* info);
extern "C" void IRAM_ATTR __wrap_esp_panic_handler(panic_info_t* info) {
  static bool recorded = false;  // if recording itself faults, the second panic goes straight through
  if (info && !recorded) {
    recorded = true;
    recordCrash(info);
  }
  __real_esp_panic_handler(info);
}

void logBegin() {
  if (mutex) return;
  bool powerOn = esp_reset_reason() == ESP_RST_POWERON;
  Crash crash = {};
  bool crashed = !powerOn && store.crash.magic == CrashMagic && store.crash.crc == crcOf(&store.crash, offsetof(Crash, crc));
  if (crashed) crash = store.crash;
  char lastFw[sizeof store.fw] = "?";
  uint32_t highest = 0;
  if (!powerOn && store.magic == StoreMagic && store.size == sizeof(Store)) {
    if (store.fw[0] && memchr(store.fw, 0, sizeof store.fw)) strlcpy(lastFw, store.fw, sizeof lastFw);
    for (size_t i = 0; i < Lines; i++) {
      if (lineValid(store.ring[i], i)) highest = max(highest, store.ring[i].seq);
      else memset(&store.ring[i], 0, sizeof(Line));
    }
    // Lines are never deleted on ack, so the counter cannot run a whole ring ahead of them.
    if (store.ackedSeq > highest + Lines) store.ackedSeq = 0;
    store.boot++;
  } else {
    memset(&store, 0, sizeof store);
    store.magic = StoreMagic;
    store.size = sizeof(Store);
    store.boot = 1;
  }
  memset(&store.crash, 0, sizeof store.crash);
  strlcpy(store.fw, SLIP_FW_VERSION, sizeof store.fw);
  nextSeq = max(highest, store.ackedSeq) + 1;  // new lines always count as unsent
  mutex = xSemaphoreCreateMutex();
  if (crashed) reportCrash(crash, lastFw);
}

void logf(char level, const char* fmt, ...) {
  Line line;
  memset(&line, 0, sizeof line);
  va_list args;
  va_start(args, fmt);
  vsnprintf(line.text, sizeof line.text, fmt, args);
  va_end(args);
  Serial.printf("[%c] %s\n", level, line.text);
  // Bounded wait: the loop watchdog logs through here just before it restarts the board.
  if (!mutex || xSemaphoreTake(mutex, pdMS_TO_TICKS(250)) != pdTRUE) return;
  time_t clock = time(nullptr);
  line.seq = nextSeq++;
  line.ms = millis();
  line.unix = clock > 1700000000 ? (uint32_t)clock : 0;
  line.boot = store.boot;
  line.level = level == 'e' || level == 'w' ? level : 'i';
  line.crc = crcOf(&line, offsetof(Line, crc));
  Line& slot = store.ring[line.seq % Lines];
  if (slot.seq > store.ackedSeq) dropped++;
  memcpy(&slot, &line, sizeof line);
  xSemaphoreGive(mutex);
}

uint32_t logCollect(JsonArray out, size_t max) {
  if (!mutex || !max) return 0;
  time_t clock = time(nullptr);
  uint64_t nowMs = clock > 1700000000 ? (uint64_t)clock * 1000ULL : 0;
  uint32_t last = 0;
  if (xSemaphoreTake(mutex, pdMS_TO_TICKS(1000)) != pdTRUE) return 0;
  uint32_t oldest = nextSeq > Lines ? nextSeq - Lines : 1;
  uint32_t first = store.ackedSeq + 1 > oldest ? store.ackedSeq + 1 : oldest;
  if (dropped && first < nextSeq) {
    JsonObject o = out.add<JsonObject>();
    o["l"] = "w";
    o["m"] = String(dropped) + " logregels overgeslagen (buffer vol)";
  }
  for (uint32_t seq = first; seq < nextSeq && out.size() < max; ++seq) {
    const Line& line = store.ring[seq % Lines];
    if (line.seq != seq) continue;
    JsonObject o = out.add<JsonObject>();
    o["l"] = line.level == 'e' ? "e" : line.level == 'w' ? "w" : "i";
    if (line.boot == store.boot) {
      o["m"] = String(line.text);
      if (nowMs) o["t"] = nowMs - (uint64_t)(millis() - line.ms);
    } else {  // written before the last restart: millis() from that run means nothing now
      o["m"] = String("(voor herstart) ") + line.text;
      if (line.unix) o["t"] = (uint64_t)line.unix * 1000ULL;
    }
    last = seq;
  }
  xSemaphoreGive(mutex);
  return last;
}

void logAck(uint32_t seq) {
  if (!mutex || !seq) return;
  if (xSemaphoreTake(mutex, pdMS_TO_TICKS(1000)) != pdTRUE) return;
  if (seq > store.ackedSeq) store.ackedSeq = seq;
  dropped = 0;
  xSemaphoreGive(mutex);
}

void logDump(Print& out) {
  if (!mutex || xSemaphoreTake(mutex, pdMS_TO_TICKS(1000)) != pdTRUE) return;
  uint32_t oldest = nextSeq > Lines ? nextSeq - Lines : 1, boot = store.boot, now = millis();
  // Copy first: writing to a network client can block, and logf() must not wait on that.
  static Line copy[Lines];
  size_t n = 0;
  for (uint32_t seq = oldest; seq < nextSeq; ++seq)
    if (store.ring[seq % Lines].seq == seq) copy[n++] = store.ring[seq % Lines];
  xSemaphoreGive(mutex);
  for (size_t i = 0; i < n; ++i) {
    const Line& line = copy[i];
    char when[24];
    if (line.unix) {
      time_t t = line.unix;
      struct tm tm;
      gmtime_r(&t, &tm);
      strftime(when, sizeof when, "%Y-%m-%d %H:%M:%SZ", &tm);
    } else if (line.boot == boot) {
      snprintf(when, sizeof when, "-%lus", (unsigned long)((now - line.ms) / 1000));
    } else {
      snprintf(when, sizeof when, "start %lu", (unsigned long)line.boot);
    }
    out.printf("%s  %c  %s%s\n", when, line.level, line.boot == boot ? "" : "(voor herstart) ", line.text);
  }
}
