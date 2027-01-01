#include "printer.h"
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include "logbuf.h"
#include "printer_baud.h"
#include "settings.h"
#include "tls.h"

namespace {
HardwareSerial uart(1);
QueueHandle_t queue;
SemaphoreHandle_t uartLock;
PrintStatusFn statusFn = nullptr;
volatile bool busy = false;
const char* volatile paper = "unknown";
volatile bool reinitWanted = false;
uint32_t lastPaperCheckMs = 0;

void escInit() {
  const uint8_t reset[] = {0x1B, '@'};
  uart.write(reset, sizeof reset);
  if (settings.heatEnabled) {
    const uint8_t heat[] = {0x1B, '7', settings.heatDots, settings.heatTime, settings.heatInterval};
    uart.write(heat, sizeof heat);
  }
  uart.flush();
}

// DLE EOT 4: paper roll sensor status, or -1. Needs the printer TX line wired.
int askPaper() {
  while (uart.available()) uart.read();
  const uint8_t q[] = {0x10, 0x04, 0x04};
  uart.write(q, sizeof q);
  uart.flush();
  uint32_t start = millis();
  while (millis() - start < 300) {
    if (uart.available()) {
      return uart.read();
    }
    delay(5);
  }
  return -1;
}

const char* queryPaper() {
  int b = askPaper();
  if (b < 0) return "unknown";
  if (b & 0x60) return "out";
  if (b & 0x0C) return "near_end";
  return "ok";
}

struct UartPort {
  void open(uint32_t baud) {
    uart.end();
    uart.begin(baud, SERIAL_8N1, PIN_PRINTER_RX, PIN_PRINTER_TX);
    delay(50);
  }
  int ask() { return askPaper(); }
  // ESC ## SBDR, little endian. The printer keeps it in its own flash.
  void sendBaud(uint32_t baud) {
    const uint8_t cmd[] = {0x1B, '#', '#', 'S', 'B', 'D', 'R', (uint8_t)baud, (uint8_t)(baud >> 8), (uint8_t)(baud >> 16), (uint8_t)(baud >> 24)};
    uart.write(cmd, sizeof cmd);
    uart.flush();
  }
  void pause(uint32_t ms) { delay(ms); }
} uartPort;
PrinterBaud<UartPort> baud(uartPort);

void openUart() {
  baud.use(baud.active);
  escInit();
}

// Look for the printer at the chosen rate, then at the ones it could have fallen back to.
bool findPrinter() {
  bool found = baud.find(settings.printerBaud);
  escInit();  // also wipes whatever a question at a wrong rate left in its line buffer
  if (found && baud.active != settings.printerBaud)
    logf('w', "Printer luistert op %u baud, niet op %u.", (unsigned)baud.active, (unsigned)settings.printerBaud);
  return found;
}

bool ctsReady() {
  return PIN_PRINTER_CTS < 0 || digitalRead(PIN_PRINTER_CTS) == PRINTER_CTS_READY_LEVEL;
}

// Wait until the printer can take data. False after PRINTER_CTS_TIMEOUT_MS of "busy".
bool waitReady() {
  if (PIN_PRINTER_CTS < 0) return true;
  uart.flush();  // let bytes already sent drain first
  uint32_t start = millis();
  while (!ctsReady()) {
    if (millis() - start > PRINTER_CTS_TIMEOUT_MS) return false;
    delay(2);
  }
  return true;
}

// Plain LFs: the EM5820 ignores ESC d n, so slips ended right at the head.
void feed(uint8_t lines) {
  while (lines--) uart.write('\n');
}

void printText(const String& text) {
  for (size_t i = 0; i < text.length(); i++) {
    char c = text[i];
    if (c == '\n' || (c >= 32 && c <= 126)) uart.write((uint8_t)c);
    else if (c == '\r') continue;
    else if ((c & 0xC0) != 0x80) uart.write('?');  // one '?' per non-ASCII UTF-8 character
  }
  if (text.length() && text[text.length() - 1] != '\n') uart.write('\n');
}

// ESC/POS QR (GS ( k). Not every clone supports it; used only on the local setup slip.
void printQr(const String& data) {
  if (!SLIP_SETUP_QR || data.isEmpty()) return;
  const uint8_t center[] = {0x1B, 'a', 1};
  uart.write(center, sizeof center);
  const uint8_t model[] = {0x1D, '(', 'k', 4, 0, 49, 65, 50, 0};
  const uint8_t size[] = {0x1D, '(', 'k', 3, 0, 49, 67, 6};
  const uint8_t ec[] = {0x1D, '(', 'k', 3, 0, 49, 69, 48};
  uart.write(model, sizeof model);
  uart.write(size, sizeof size);
  uart.write(ec, sizeof ec);
  uint16_t len = data.length() + 3;
  const uint8_t store[] = {0x1D, '(', 'k', (uint8_t)(len & 0xFF), (uint8_t)(len >> 8), 49, 80, 48};
  uart.write(store, sizeof store);
  uart.write((const uint8_t*)data.c_str(), data.length());
  const uint8_t print[] = {0x1D, '(', 'k', 3, 0, 49, 81, 48};
  uart.write(print, sizeof print);
  const uint8_t left[] = {0x1B, 'a', 0};
  uart.write(left, sizeof left);
  uart.write('\n');
}

// Bitmaps arrive in chunks: each chunk is one short HTTPS Range request, read
// completely into RAM before a single byte goes to the printer. 0.2 kept one TLS
// stream open while the (slow) printer worked, and a stall halfway through cut
// slips off after the first lines. A failed chunk is retried before giving up.
static uint8_t chunk[PRINT_CHUNK_ROWS * PRINT_ROW_BYTES];
TaskHandle_t printerTaskHandle = nullptr;

// Fetches bytes [start, start+length) of a bitmap of `total` bytes into `into`
// (`chunk`, or the second buffer of the M6 prefetch).
const char* fetchChunk(uint8_t* into, const String& url, size_t start, size_t length, size_t total) {
  const char* err = "download_failed";
  // Five tries: a chunk that fails after earlier ones printed leaves half a slip on paper.
  for (int attempt = 1; attempt <= 5; ++attempt) {
    if (attempt > 1) {
      logf('w', "Download %u-%u mislukt (%s), poging %d.", (unsigned)start, (unsigned)(start + length), err, attempt);
      delay(1500 * (attempt - 1));
    }
    if (WiFi.status() != WL_CONNECTED) { err = "no_wifi"; continue; }
    TlsLock tls(60000);
    if (!tls.held()) { err = "tls_busy"; continue; }
    WiFiClientSecure secure;
    if (!tlsConfigure(secure)) { err = "tls_not_ready"; continue; }
    HTTPClient http;
    http.setConnectTimeout(10000);
    http.setTimeout(15000);
    http.useHTTP10(true);  // no chunked transfer encoding: the body is the bytes
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    const char* responseHeaders[] = {"Content-Encoding", "Transfer-Encoding", "Content-Range"};
    http.collectHeaders(responseHeaders, 3);
    if (!http.begin(secure, url)) { err = "download_failed"; continue; }
    http.addHeader("Accept-Encoding", "identity");
    char range[48];
    snprintf(range, sizeof range, "bytes=%u-%u", (unsigned)start, (unsigned)(start + length - 1));
    http.addHeader("Range", range);
    int code = http.GET();
    String encoding = http.header("Content-Encoding");
    bool plain = !http.header("Transfer-Encoding").length() && (!encoding.length() || encoding == "identity");
    // 206 with the exact range, or a 200 for the whole file when it fits in one chunk.
    char expected[64];
    snprintf(expected, sizeof expected, "bytes %u-%u/%u", (unsigned)start, (unsigned)(start + length - 1), (unsigned)total);
    bool good = plain && ((code == 206 && http.getSize() == (int)length && http.header("Content-Range") == expected) ||
                          (code == 200 && http.getSize() == (int)total));
    if (good && code == 200 && start) {
      // Range ignored (an older server or a proxy): skip to our chunk. Slower, still correct.
      WiFiClient* skip = http.getStreamPtr();
      for (size_t left = start; left && good;) {
        size_t n = tlsReadFully(*skip, into, min(left, sizeof chunk), 15000);
        good = n > 0;
        left -= n;
      }
      if (!good) { http.end(); err = "download_incomplete"; continue; }
    }
    if (!good) {
      err = code == 403 || code == 404 ? "bitmap_gone" : code == 200 || code == 206 ? "size_mismatch" : "download_failed";
      if (code != 200 && code != 206) logf('w', "Bitmap HTTP %d.", code);
      http.end();
      if (code == 403 || code == 404) return err;  // link expired or mail withdrawn: no point retrying
      continue;
    }
    size_t got = tlsReadFully(*http.getStreamPtr(), into, length, 15000);
    http.end();
    if (got == length) return nullptr;
    err = "download_incomplete";
    logf('w', "Download %u-%u: %u van %u bytes binnen.", (unsigned)start, (unsigned)(start + length), (unsigned)got, (unsigned)length);
  }
  return err;
}

// One GS v 0 command of `n` rows. CTS is checked before every row: at a high baud rate the
// data arrives faster than the paper moves. nullptr when the printer took it all.
const char* printBand(const uint8_t* rows, uint32_t n, uint32_t at) {
  for (uint32_t row = 0; row < n; ++row) {
    if (!waitReady()) {
      logf('e', "Printer bleef bezig (CTS) bij rij %u.", (unsigned)(at + row));
      return "printer_busy";
    }
    if (!row) {
      const uint8_t hdr[] = {0x1D, 'v', '0', 0, (uint8_t)PRINT_ROW_BYTES, 0, (uint8_t)(n & 0xFF), (uint8_t)(n >> 8)};
      uart.write(hdr, sizeof hdr);
    }
    uart.write(rows + row * PRINT_ROW_BYTES, PRINT_ROW_BYTES);  // blocks at UART speed
  }
  return nullptr;
}

// The whole slip in memory before the first row prints, so the paper never waits for a
// download. Only when enough memory stays free for a TLS handshake; otherwise nullptr.
constexpr size_t PRINT_HEAP_RESERVE = 90000, PRINT_BLOCK_RESERVE = 45000;
uint8_t* wholeSlipBuffer(size_t total) {
  if (ESP.getFreeHeap() < total + PRINT_HEAP_RESERVE || ESP.getMaxAllocHeap() < total) return nullptr;
  uint8_t* all = (uint8_t*)malloc(total);
  if (all && ESP.getMaxAllocHeap() < PRINT_BLOCK_RESERVE) { free(all); all = nullptr; }
  return all;
}

const char* printWhole(const String& url, uint32_t height, uint32_t& printed, uint8_t* all) {
  if (!tlsAllowedUrl(url)) return "invalid_url";
  const size_t total = (size_t)height * PRINT_ROW_BYTES;
  for (size_t at = 0; at < total;) {
    size_t n = min(total - at, sizeof chunk);
    if (const char* err = fetchChunk(all + at, url, at, n, total)) {
      logf('e', "Bitmap rij %u van %u: %s.", (unsigned)(at / PRINT_ROW_BYTES), (unsigned)height, err);
      return err;
    }
    at += n;
  }
  for (uint32_t row = 0; row < height; row += PRINT_BAND_ROWS) {
    uint32_t n = min<uint32_t>(PRINT_BAND_ROWS, height - row);
    if (const char* err = printBand(all + (size_t)row * PRINT_ROW_BYTES, n, row)) return err;
    printed = row + n;
  }
  return nullptr;
}

const char* printBitmap(const String& url, uint32_t height, uint32_t& printed) {
  if (height == 0 || height > (uint32_t)PRINT_MAX_ROWS) return "invalid_height";
  if (!tlsAllowedUrl(url)) return "invalid_url";
  const size_t total = (size_t)height * PRINT_ROW_BYTES;
  uint32_t done = 0;
  while (done < height) {
    uint32_t rows = min<uint32_t>(PRINT_CHUNK_ROWS, height - done);
    if (const char* err = fetchChunk(chunk, url, (size_t)done * PRINT_ROW_BYTES, (size_t)rows * PRINT_ROW_BYTES, total)) {
      logf('e', "Bitmap rij %u van %u: %s.", (unsigned)done, (unsigned)height, err);
      return err;
    }
    for (uint32_t band = 0; band < rows; band += PRINT_BAND_ROWS) {
      uint32_t n = min<uint32_t>(PRINT_BAND_ROWS, rows - band);
      if (const char* err = printBand(chunk + band * PRINT_ROW_BYTES, n, done + band)) return err;
      printed = done + band + n;
    }
    done += rows;
  }
  return nullptr;
}

// M6 (setting print_prefetch, off by default): the same print, but chunk n+1 downloads
// in a helper task while chunk n goes out over the UART, so the head does not stop for a
// TLS handshake every 256 rows. uart.write blocks on the FIFO and yields, which leaves the
// CPU to the download. Costs a second 12 KB buffer and a 16 KB task stack during a job.
// Untested on hardware: see REVIEW.md before switching it on.
struct Prefetch {
  const String* url;
  size_t start, length, total;
  uint8_t* into;
  const char* err;
  TaskHandle_t waiter;
};
void prefetchTask(void* arg) {
  Prefetch* f = (Prefetch*)arg;
  f->err = fetchChunk(f->into, *f->url, f->start, f->length, f->total);
  xTaskNotifyGive(f->waiter);
  vTaskDelete(nullptr);
}

const char* printBitmapPrefetch(const String& url, uint32_t height, uint32_t& printed, uint8_t* spare) {
  if (height == 0 || height > (uint32_t)PRINT_MAX_ROWS) return "invalid_height";
  if (!tlsAllowedUrl(url)) return "invalid_url";
  const size_t total = (size_t)height * PRINT_ROW_BYTES;
  uint8_t* buffers[2] = {chunk, spare};
  uint32_t rows = min<uint32_t>(PRINT_CHUNK_ROWS, height);
  if (const char* err = fetchChunk(buffers[0], url, 0, (size_t)rows * PRINT_ROW_BYTES, total)) {
    logf('e', "Bitmap rij 0 van %u: %s.", (unsigned)height, err);
    return err;
  }
  uint32_t done = 0;
  int current = 0;
  while (done < height) {
    rows = min<uint32_t>(PRINT_CHUNK_ROWS, height - done);
    const uint32_t next = done + rows, nextRows = next < height ? min<uint32_t>(PRINT_CHUNK_ROWS, height - next) : 0;
    Prefetch f = {&url, (size_t)next * PRINT_ROW_BYTES, (size_t)nextRows * PRINT_ROW_BYTES, total, buffers[current ^ 1], nullptr, xTaskGetCurrentTaskHandle()};
    bool fetching = nextRows && xTaskCreate(prefetchTask, "prefetch", 16384, &f, 2, nullptr) == pdPASS;
    const char* err = nullptr;
    for (uint32_t band = 0; band < rows && !err; band += PRINT_BAND_ROWS) {
      uint32_t n = min<uint32_t>(PRINT_BAND_ROWS, rows - band);
      err = printBand(buffers[current] + band * PRINT_ROW_BYTES, n, done + band);
      if (err) break;
      printed = done + band + n;
    }
    // Always wait: the helper writes into our buffer and reads `f` on this stack.
    if (fetching) ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
    if (err) return err;
    if (nextRows) {
      const char* fetchErr = fetching ? f.err : fetchChunk(buffers[current ^ 1], url, f.start, f.length, total);
      if (fetchErr) {
        logf('e', "Bitmap rij %u van %u: %s.", (unsigned)next, (unsigned)height, fetchErr);
        return fetchErr;
      }
    }
    done = next;
    current ^= 1;
  }
  return nullptr;
}

// A slip that stopped halfway says so, instead of just ending.
void printInterrupted() {
  if (!waitReady()) return;
  const uint8_t center[] = {0x1B, 'a', 1}, left[] = {0x1B, 'a', 0};
  uart.write(center, sizeof center);
  printText("\n- - onderbroken - -\ndruk op de knop om\nopnieuw te printen");
  uart.write(left, sizeof left);
}

void runJob(PrintJob* job) {
  busy = true;
  if (statusFn && job->jobId.length()) statusFn(job->jobId, "printing", nullptr);

  const char* p = queryPaper();
  // A changed rate was only kept because the printer answers, so silence means it is off or moved.
  const bool mustAnswer = settings.printerBaud != PRINTER_FACTORY_BAUD;
  if (mustAnswer && !strcmp(p, "unknown") && findPrinter()) p = queryPaper();
  if (strcmp(p, paper)) logf(strcmp(p, "out") ? 'i' : 'e', "Papier: %s.", p);
  paper = p;
  const char* err = nullptr;
  if (strcmp(p, "out") == 0) {
    err = "paper_out";
  } else if (mustAnswer && !strcmp(p, "unknown")) {
    err = "printer_no_reply";
    logf('e', "Printer geeft geen antwoord.");
  } else if (!waitReady()) {
    err = "printer_busy";
    logf('e', "Printer meldt bezig (CTS) voor het begin.");
  } else {
    escInit();
    uint32_t printed = 0, started = millis();
    if (job->bitmapUrl.length()) {
      const size_t total = (size_t)job->height * PRINT_ROW_BYTES;
      uint8_t* all = job->height && job->height <= (uint32_t)PRINT_MAX_ROWS ? wholeSlipBuffer(total) : nullptr;
      uint8_t* spare = !all && settings.printPrefetch && job->height > (uint32_t)PRINT_CHUNK_ROWS ? (uint8_t*)malloc(sizeof chunk) : nullptr;
      if (all) {
        err = printWhole(job->bitmapUrl, job->height, printed, all);
        free(all);
      } else if (spare) {
        err = printBitmapPrefetch(job->bitmapUrl, job->height, printed, spare);
        free(spare);
      } else {
        err = printBitmap(job->bitmapUrl, job->height, printed);
      }
      if (err && printed) printInterrupted();
      else if (!err) logf('i', "Geprint: %u rijen in %.1f s (%u baud, %s).", (unsigned)job->height, (millis() - started) / 1000.0f, (unsigned)baud.active, all ? "in een keer" : "in delen");
    }
    if (!err && job->text.length()) err = waitReady() ? nullptr : "printer_busy";
    if (!err) {
      printText(job->text);
      printQr(job->qr);
    }
    feed(job->feed);
    uart.flush();
  }

  if (statusFn && job->jobId.length()) statusFn(job->jobId, err ? "failed" : "printed", err);
  Serial.printf("[printer] job %s: %s\n", job->jobId.c_str(), err ? err : "printed");
  delete job;
  busy = false;
}

void printerTask(void*) {
  for (;;) {
    PrintJob* job = nullptr;
    if (xQueueReceive(queue, &job, pdMS_TO_TICKS(1000)) == pdTRUE && job) {
      xSemaphoreTake(uartLock, portMAX_DELAY);
      runJob(job);
      xSemaphoreGive(uartLock);
    }
    if (reinitWanted) {
      reinitWanted = false;
      xSemaphoreTake(uartLock, portMAX_DELAY);
      openUart();
      xSemaphoreGive(uartLock);
    }
    if (millis() - lastPaperCheckMs > 30000) {
      lastPaperCheckMs = millis();
      xSemaphoreTake(uartLock, portMAX_DELAY);
      const char* now = queryPaper();
      if (strcmp(now, paper)) logf(strcmp(now, "out") ? 'i' : 'e', "Papier: %s.", now);
      paper = now;
      xSemaphoreGive(uartLock);
    }
  }
}
}  // namespace

void printerBegin(PrintStatusFn onStatus) {
  statusFn = onStatus;
  queue = xQueueCreate(8, sizeof(PrintJob*));
  uartLock = xSemaphoreCreateMutex();
  if (PIN_PRINTER_CTS >= 0) pinMode(PIN_PRINTER_CTS, INPUT_PULLDOWN);  // unpowered printer reads "ready"
  findPrinter();
  if (PIN_PRINTER_CTS >= 0)
    Serial.printf("[printer] CTS GPIO%d is %s (%s)\n", PIN_PRINTER_CTS,
                  digitalRead(PIN_PRINTER_CTS) ? "HIGH" : "LOW", ctsReady() ? "ready" : "busy");
  paper = queryPaper();
  lastPaperCheckMs = millis();
  // Priority 3 unless M5 (setting print_low_priority) asks for 1; room for a TLS handshake.
  xTaskCreate(printerTask, "printer", 16384, nullptr, settings.printLowPriority ? 1 : 3, &printerTaskHandle);
}

void printerReinit() {
  reinitWanted = true;
  if (printerTaskHandle) vTaskPrioritySet(printerTaskHandle, settings.printLowPriority ? 1 : 3);
}

const char* printerSetBaud(uint32_t rate, const char*& note) {
  note = nullptr;
  if (printerBusy() || xSemaphoreTake(uartLock, pdMS_TO_TICKS(3000)) != pdTRUE) return "busy";
  const BaudMove result = baud.move(rate);
  escInit();
  xSemaphoreGive(uartLock);
  if (result == BaudMove::NoReply) return "printer_no_reply";
  if (result == BaudMove::Lost) return "printer_lost";
  if (result == BaudMove::AfterPowerCycle) note = "after_power_cycle";
  logf('i', "Printer: %u baud%s.", (unsigned)rate, note ? " na even zonder stroom" : "");
  return nullptr;
}

bool printerSetSpeed(uint8_t mmPerSecond) {
  if (printerBusy() || xSemaphoreTake(uartLock, pdMS_TO_TICKS(3000)) != pdTRUE) return false;
  const uint8_t cmd[] = {0x1B, '#', '#', 'S', 'T', 'S', 'P', mmPerSecond};  // kept by the printer itself
  uart.write(cmd, sizeof cmd);
  uart.flush();
  xSemaphoreGive(uartLock);
  return true;
}

bool printerEnqueue(PrintJob* job) {
  if (xQueueSend(queue, &job, 0) != pdTRUE) {
    delete job;
    return false;
  }
  return true;
}

bool printerBusy() { return busy || uxQueueMessagesWaiting(queue) > 0; }

const char* printerPaper() { return paper; }

const char* printerCts() {
  if (PIN_PRINTER_CTS < 0) return "not_wired";
  return ctsReady() ? "ready" : "busy";
}
