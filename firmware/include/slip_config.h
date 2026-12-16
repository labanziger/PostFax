#pragma once
// Slip firmware: compile-time constants shared by both boards.
// The pin map is deliberately identical on the LOLIN C3 Mini and LOLIN S3 Mini,
// so there is nothing to configure per board.

#ifndef SLIP_FW_VERSION
#define SLIP_FW_VERSION "0.0.0-dev"
#endif
#ifndef SLIP_BOARD
#define SLIP_BOARD "unknown"
#endif
#ifndef SLIP_DEFAULT_LOW_TX
#define SLIP_DEFAULT_LOW_TX 0
#endif
#ifndef SLIP_DEFAULT_MQTT_URL
#define SLIP_DEFAULT_MQTT_URL "https://post-fax.vercel.app"  // cloud origin when none is set
#endif

// ---- Pins (same GPIO numbers on both boards) ----
constexpr int PIN_BUTTON      = 10;  // button to 3.3 V, internal pull-down
constexpr int PIN_LED_DATA    = 1;   // Grove Chainable RGB LED v2.0 (P9813) DI
constexpr int PIN_LED_CLOCK   = 3;   // Grove Chainable RGB LED v2.0 (P9813) CI
constexpr int PIN_PRINTER_TX  = 7;   // ESP -> printer RX. On the C3 Mini this is also the on-board LED.
constexpr int PIN_PRINTER_RX  = 6;   // printer TX -> ESP (via 10k/20k divider if printer is 5 V)
constexpr int PIN_PRINTER_CTS = 5;   // printer busy/CTS -> ESP; -1 = not wired
constexpr int PRINTER_CTS_READY_LEVEL = LOW;   // ESC/POS convention: low = ready to receive
constexpr uint32_t PRINTER_CTS_TIMEOUT_MS = 10000;  // busy this long -> job fails "printer_busy"

// ---- Protocol / limits (see docs/cloud-protocol.md) ----
constexpr int    PROTOCOL_VERSION      = 1;
constexpr size_t MQTT_BUFFER_SIZE      = 4096;   // max payload of one MQTT message
constexpr int    PRINT_WIDTH_PX        = 384;
constexpr int    PRINT_ROW_BYTES       = PRINT_WIDTH_PX / 8;  // 48
constexpr int    PRINT_MAX_ROWS        = 8000;   // ~1 m of paper
constexpr size_t PRINT_MAX_TEXT        = 2000;   // chars
constexpr int    PRINT_BAND_ROWS       = 24;     // rows per GS v 0 command
constexpr int    PRINT_CHUNK_ROWS      = 256;    // rows per HTTPS Range request (12 KB buffer)
constexpr bool   SLIP_SETUP_QR         = true;   // QR on the setup slip (GS ( k); set false if your printer prints garbage

// ---- Timing ----
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS   = 30000;  // then open the hotspot
constexpr uint32_t PORTAL_IDLE_TIMEOUT_MS    = 180000; // no visitor -> retry saved Wi-Fi
constexpr uint32_t STATE_HEARTBEAT_MS        = 60000;
constexpr uint32_t OTA_VALIDATE_TIMEOUT_MS   = 120000; // new firmware must reach the cloud within this much Wi-Fi time
constexpr uint32_t OTA_VALIDATE_CEILING_MS   = 600000; // and within this much time since boot, Wi-Fi or not
constexpr int      OTA_MAX_BOOT_TRIES        = 3;
constexpr uint32_t BUTTON_DEBOUNCE_MS        = 30;
constexpr uint32_t BUTTON_DOUBLE_GAP_MS      = 350;
constexpr uint32_t BUTTON_LONG_MS            = 1500;
constexpr uint32_t BUTTON_PORTAL_MS          = 5000;   // hold -> open hotspot (local only)
constexpr uint32_t BUTTON_FACTORY_RESET_MS   = 10000;  // hold during boot -> factory reset
constexpr int      BUTTON_QUEUE_MAX          = 10;     // presses kept while offline
constexpr uint32_t LOOP_WATCHDOG_MS          = 120000; // main loop stuck this long -> reboot

// Heartbeat of the main loop; long blocking work (OTA download) bumps it too.
extern volatile uint32_t g_loopBeat;
