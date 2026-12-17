// Slip: a deliberately dumb cloud printer. The cloud decides; the device prints,
// lights up, and reports button presses. Protocol: docs/cloud-protocol.md
#include <Arduino.h>
#include <WiFi.h>
#include "button.h"
#include "cloud.h"
#include "led.h"
#include "logbuf.h"
#include "net.h"
#include "ota.h"
#include "printer.h"
#include "settings.h"
#include "tls.h"

volatile uint32_t g_loopBeat = 0;

// The admin portal reads version and board from this marker in firmware.bin.
extern "C" __attribute__((used)) const char postfax_fw_marker[] = "POSTFAX-FW|" SLIP_FW_VERSION "|" SLIP_BOARD "|";

// OTA downloads run in the loop task and may do a TLS handshake: needs more than the default 8 KB.
SET_LOOP_TASK_STACK_SIZE(16 * 1024);

namespace {
String portalAp, portalPass;

const char* resetReasonName(esp_reset_reason_t reason) {
  switch (reason) {
    case ESP_RST_POWERON: return "stroom aan";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "spanningsdip";
    case ESP_RST_DEEPSLEEP: return "slaap";
    case ESP_RST_EXT: return "reset-knop";
    default: return "onbekend";
  }
}

// Called when the hotspot starts. Nothing is printed automatically;
// a button press while the hotspot is open prints the setup slip.
void onPortalStarted(const String& apName, const String& apPassword) {
  portalAp = apName;
  portalPass = apPassword;
  Serial.println("[boot] hotspot open: press the button to print the setup slip");
}

void printSetupSlip() {
  const String& apName = portalAp;
  const String& apPassword = portalPass;
  auto* job = new PrintJob();
  job->text = "SLIP INSTELLEN\n"
              "--------------------------------\n"
              "1. Verbind met wifi\n"
              "   Netwerk:    " + apName + "\n"
              "   Wachtwoord: " + apPassword + "\n"
              "2. Open http://192.168.4.1\n"
              "   (opent meestal vanzelf)\n"
              "--------------------------------\n"
              "Apparaat: " + settings.deviceId + "\n"
              "Firmware: " SLIP_FW_VERSION " (" SLIP_BOARD ")\n";
  job->qr = "WIFI:T:WPA;S:" + apName + ";P:" + apPassword + ";;";
  job->feed = 6;  // room to tear it off
  printerEnqueue(job);
}

void onSettingsSaved() {
  cloudReconfigure();
  printerReinit();
}

void checkBootButton(bool& forcePortal) {
  if (!buttonIsPressed()) return;
  Serial.println("[boot] button held: release before 5 s = nothing, 5-10 s = hotspot, 10 s = factory reset");
  uint32_t start = millis();
  while (buttonIsPressed()) {
    buttonPoll();
    uint32_t held = millis() - start;
    if (held >= BUTTON_FACTORY_RESET_MS) {
      logf('w', "Fabrieksreset met de knop bij het opstarten.");
      ledFlash(0xFF0000, 5);
      delay(1500);
      settingsFactoryReset();
      ESP.restart();
    }
    if (held >= BUTTON_PORTAL_MS) forcePortal = true;
    delay(10);
  }
  // swallow the release so the boot hold is not sent to the cloud as a press
  uint32_t drain = millis();
  while (millis() - drain < BUTTON_DOUBLE_GAP_MS + 50) {
    buttonPoll();
    delay(10);
  }
}

void updateLed() {
  LedSystem s = LedSystem::None;
  if (otaInProgress()) s = LedSystem::Ota;
  else if (netState() == NetState::Portal) s = LedSystem::Portal;
  else if (WiFi.status() != WL_CONNECTED) s = LedSystem::NoWifi;
  else if (!cloudConnected()) s = LedSystem::NoCloud;
  ledSetSystem(s);
}

void printState() {
  JsonDocument doc;
  cloudStateJson(doc);
  doc["cloud"] = cloudStatus();
  serializeJsonPretty(doc, Serial);
  Serial.println();
}

// Serial console: lets you test everything without a cloud.
void serialConsole() {
  static String line;
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (line.length() < MQTT_BUFFER_SIZE) line += c;
      continue;
    }
    line.trim();
    if (line.startsWith("cmd ")) {
      String json = line.substring(4);
      cloudHandleCommand(json.c_str(), json.length(), "serial");
    } else if (line == "state") {
      printState();
    } else if (line.startsWith("button ")) {
      cloudButton(line.substring(7).c_str());
    } else if (line == "portal") {
      netOpenPortal();
    } else if (line == "reboot") {
      ESP.restart();
    } else if (line == "factory-reset") {
      settingsFactoryReset();
      ESP.restart();
    } else if (line.length()) {
      Serial.println("commands: state | cmd {json} | button short|double|long | portal | reboot | factory-reset");
    }
    line = "";
  }
}

void watchdogTask(void*) {
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(5000));
    if (millis() - g_loopBeat > LOOP_WATCHDOG_MS) {
      logf('e', "Hoofdlus hangt al %u s, herstart.", (unsigned)((millis() - g_loopBeat) / 1000));
      delay(100);
      ESP.restart();
    }
  }
}
}  // namespace

void setup() {
  Serial.begin(115200);
  delay(500);  // give USB serial a moment
  logBegin();
  tlsBegin();
  otaBootCheck();
  settingsLoad();
  Serial.printf("\n[boot] %s\n", postfax_fw_marker);
  logf('i', "Opgestart: Slip %s op %s, herstart door %s, %u KB vrij.", SLIP_FW_VERSION, SLIP_BOARD,
       resetReasonName(esp_reset_reason()), (unsigned)(ESP.getFreeHeap() / 1024));

  buttonBegin();
  ledBegin();
  bool forcePortal = false;
  checkBootButton(forcePortal);

  printerBegin(cloudJobStatus);
  cloudBegin();
  NetCallbacks cb;
  cb.portalStarted = onPortalStarted;
  cb.settingsSaved = onSettingsSaved;
  netBegin(forcePortal, cb);

  g_loopBeat = millis();
  xTaskCreate(watchdogTask, "watchdog", 4096, nullptr, 1, nullptr);  // room for logf
  Serial.println("[boot] ready. Type 'help' for console commands.");
}

void loop() {
  g_loopBeat = millis();
  netLoop();
  cloudLoop();
  otaLoop(cloudConnected());

  ButtonEvent e = buttonPoll();
  if (e == ButtonEvent::Portal) {
    netOpenPortal();
  } else if (e != ButtonEvent::None && netState() == NetState::Portal) {
    // Hotspot open: a press prints the setup slip, a long press leaves the hotspot.
    if (e == ButtonEvent::Long && netClosePortal()) ledFlash(0xFFFFFF, 2);
    else if (!printerBusy()) printSetupSlip();
  } else if (e != ButtonEvent::None) {
    cloudButton(buttonEventName(e));
  }

  updateLed();
  serialConsole();
  delay(5);
}
