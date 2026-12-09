#include "printer.h"
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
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

void openUart() {
  uart.end();
  uart.begin(settings.printerBaud, SERIAL_8N1, PIN_PRINTER_RX, PIN_PRINTER_TX);
  delay(50);
  escInit();
}

// DLE EOT 4: paper roll sensor status. Needs the printer TX line wired.
const char* queryPaper() {
  while (uart.available()) uart.read();
  const uint8_t q[] = {0x10, 0x04, 0x04};
  uart.write(q, sizeof q);
  uart.flush();
  uint32_t start = millis();
  while (millis() - start < 300) {
    if (uart.available()) {
      int b = uart.read();
      if (b & 0x60) return "out";
      if (b & 0x0C) return "near_end";
      return "ok";
    }
    delay(5);
  }
  return "unknown";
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

void feed(uint8_t lines) {
  const uint8_t cmd[] = {0x1B, 'd', lines};
  uart.write(cmd, sizeof cmd);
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

// Streams a raw bitmap from HTTP(S) to the printer in bands. Returns nullptr or an error code.
const char* printBitmap(const String& url, uint32_t height) {
  if (height == 0 || height > (uint32_t)PRINT_MAX_ROWS) return "invalid_height";
  if (WiFi.status() != WL_CONNECTED) return "no_wifi";

  WiFiClientSecure secure;
  if (!tlsAllowedUrl(url)) return "invalid_url";
  if (!tlsConfigure(secure)) return "tls_not_ready";
  WiFiClient* client = &secure;

  HTTPClient http;
  http.setTimeout(15000);
  http.useHTTP10(true);  // no chunked encoding: the raw stream is the file
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  const char* responseHeaders[] = {"Content-Encoding", "Transfer-Encoding"};
  http.collectHeaders(responseHeaders, 2);
  if (!http.begin(*client, url)) return "download_failed";
  http.addHeader("Accept-Encoding", "identity");
  int code = http.GET();
  if (code != 200) {
    http.end();
    return "download_failed";
  }
  int len = http.getSize();
  String encoding = http.header("Content-Encoding");
  if (len <= 0 || (uint32_t)len != height * PRINT_ROW_BYTES || http.header("Transfer-Encoding").length() || (encoding.length() && encoding != "identity")) {
    http.end();
    return "size_mismatch";
  }

  WiFiClient* stream = http.getStreamPtr();
  stream->setTimeout(15000);
  static uint8_t band[PRINT_BAND_ROWS * PRINT_ROW_BYTES];
  uint32_t done = 0;
  const char* err = nullptr;
  while (done < height) {
    uint32_t rows = min<uint32_t>(PRINT_BAND_ROWS, height - done);
    size_t want = rows * PRINT_ROW_BYTES;
    size_t got = stream->readBytes(band, want);
    if (got != want) { err = "download_incomplete"; break; }
    if (!waitReady()) { err = "printer_busy"; break; }
    const uint8_t hdr[] = {0x1D, 'v', '0', 0, (uint8_t)PRINT_ROW_BYTES, 0,
                           (uint8_t)(rows & 0xFF), (uint8_t)(rows >> 8)};
    uart.write(hdr, sizeof hdr);
    uart.write(band, want);  // blocks at UART speed: natural pacing
    done += rows;
  }
  http.end();
  return err;
}

void runJob(PrintJob* job) {
  busy = true;
  if (statusFn && job->jobId.length()) statusFn(job->jobId, "printing", nullptr);

  const char* p = queryPaper();
  paper = p;
  const char* err = nullptr;
  if (strcmp(p, "out") == 0) {
    err = "paper_out";
  } else if (!waitReady()) {
    err = "printer_busy";
  } else {
    escInit();
    if (job->bitmapUrl.length()) err = printBitmap(job->bitmapUrl, job->height);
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
      paper = queryPaper();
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
  openUart();
  if (PIN_PRINTER_CTS >= 0)
    Serial.printf("[printer] CTS GPIO%d is %s (%s)\n", PIN_PRINTER_CTS,
                  digitalRead(PIN_PRINTER_CTS) ? "HIGH" : "LOW", ctsReady() ? "ready" : "busy");
  paper = queryPaper();
  lastPaperCheckMs = millis();
  xTaskCreate(printerTask, "printer", 16384, nullptr, 3, nullptr);  // room for a TLS handshake
}

void printerReinit() { reinitWanted = true; }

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
