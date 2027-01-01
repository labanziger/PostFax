#pragma once
#include <Arduino.h>

// EM5820 (ESC/POS over TTL UART) driven from its own FreeRTOS task.
struct PrintJob {
  String jobId;        // from the cloud; empty for local jobs
  String bitmapUrl;    // raw 1-bit bitmap, 48 bytes per row (see docs/cloud-protocol.md)
  uint32_t height = 0; // rows in the bitmap
  String text;         // ASCII text, printed after the bitmap
  String qr;           // optional QR payload (local setup slip only)
  uint8_t feed = 3;    // blank lines after the job
};

// status: "printing", "printed" or "failed"; error is nullptr unless failed.
using PrintStatusFn = void (*)(const String& jobId, const char* status, const char* error);

void printerBegin(PrintStatusFn onStatus);
void printerReinit();                  // re-apply baud / heat settings
// Moves the printer and the UART to another baud rate, checked by asking the printer. nullptr
// when done; note "after_power_cycle" when the printer still listens at the old rate for now.
const char* printerSetBaud(uint32_t rate, const char*& note);
bool printerSetSpeed(uint8_t mmPerSecond);  // ESC ## STSP; false when busy
bool printerEnqueue(PrintJob* job);    // takes ownership; false if the queue is full
bool printerBusy();
const char* printerPaper();            // "ok", "near_end", "out" or "unknown"
const char* printerCts();              // "ready", "busy" or "not_wired" (raw CTS line)
