#include "net.h"
#include <WiFi.h>
#include <WiFiManager.h>
#include "logbuf.h"
#include "settings.h"

namespace {
WiFiManager wm;
NetCallbacks callbacks;
NetState state = NetState::Connecting;
uint32_t connectDeadlineMs = 0;
uint32_t lastVisitorMs = 0;
String apName;
// Once this boot has been online, a dropout is the router's problem, not a setup
// problem: keep retrying the saved network instead of opening the hotspot (0.3.0 went
// blue after 30 s and stopped trying for 3 minutes).
bool everConnected = false;
unsigned retries = 0;

WiFiManagerParameter* pName;
WiFiManagerParameter* pMqtt;
WiFiManagerParameter* pLedMax;
WiFiManagerParameter* pBaud;
WiFiManagerParameter* pHeatOn;
WiFiManagerParameter* pHeatDots;
WiFiManagerParameter* pHeatTime;
WiFiManagerParameter* pHeatInt;
WiFiManagerParameter* pBtnNc;
WiFiManagerParameter* pLowTx;

const char* CHECKBOX = "type=\"checkbox\" style=\"width:auto\"";
const char* CHECKBOX_ON = "type=\"checkbox\" style=\"width:auto\" checked";

void applyTxPower() {
  if (settings.lowTxPower) WiFi.setTxPower(WIFI_POWER_8_5dBm);
}

WiFiManagerParameter* checkbox(const char* id, const char* label, bool on) {
  return new WiFiManagerParameter(id, label, "1", 2, on ? CHECKBOX_ON : CHECKBOX, WFM_LABEL_AFTER);
}

WiFiManagerParameter* number(const char* id, const char* label, long value, int len) {
  return new WiFiManagerParameter(id, label, String(value).c_str(), len, "type=\"number\"");
}

void onParamsSaved() {
  settings.name = pName->getValue();
  settings.mqttUrl = pMqtt->getValue();
  settings.mqttUrl.trim();
  if (!settings.mqttUrl.length()) settings.mqttUrl = SLIP_DEFAULT_MQTT_URL;
  settings.ledMax = constrain(atoi(pLedMax->getValue()), 0, 255);
  long baud = atol(pBaud->getValue());
  if (baud >= 1200 && baud <= 921600) settings.printerBaud = baud;
  settings.heatEnabled = strlen(pHeatOn->getValue()) > 0;
  settings.heatDots = constrain(atoi(pHeatDots->getValue()), 0, 255);
  settings.heatTime = constrain(atoi(pHeatTime->getValue()), 0, 255);
  settings.heatInterval = constrain(atoi(pHeatInt->getValue()), 0, 255);
  settings.buttonNormallyClosed = strlen(pBtnNc->getValue()) > 0;
  settings.lowTxPower = strlen(pLowTx->getValue()) > 0;
  settingsSave();
  logf('i', "Instellingen opgeslagen via de hotspot.");
  if (callbacks.settingsSaved) callbacks.settingsSaved();
}

void startConnect(uint32_t timeoutMs = WIFI_CONNECT_TIMEOUT_MS) {
  state = NetState::Connecting;
  WiFi.mode(WIFI_STA);
  WiFi.begin();
  applyTxPower();
  connectDeadlineMs = millis() + timeoutMs;
  Serial.println("[net] connecting to saved Wi-Fi");
}

void startPortal() {
  state = NetState::Portal;
  lastVisitorMs = millis();
  wm.startConfigPortal(apName.c_str(), settings.apPassword.c_str());
  applyTxPower();
  logf('w', "Wifi-hotspot %s open (http://192.168.4.1).", apName.c_str());
  if (callbacks.portalStarted) callbacks.portalStarted(apName, settings.apPassword);
}
}  // namespace

void netBegin(bool forcePortal, const NetCallbacks& cb) {
  callbacks = cb;
  String tail = settings.deviceId.substring(settings.deviceId.length() - 4);
  tail.toUpperCase();
  apName = "Slip-" + tail;

  WiFi.setHostname(settings.deviceId.c_str());
  WiFi.setAutoReconnect(true);

  pName = new WiFiManagerParameter("name", "Naam van dit apparaat", settings.name.c_str(), 32);
  pMqtt = new WiFiManagerParameter("mqtt", "PostFax API (https://production-hostname)",
                                   settings.mqttUrl.c_str(), 128);
  pLedMax = number("led_max", "Maximale helderheid LED (0-255)", settings.ledMax, 4);
  pBaud = number("baud", "Baudrate printer (standaard 9600)", settings.printerBaud, 7);
  pHeatOn = checkbox("heat_on", "Printerwarmte instellen (ESC 7)", settings.heatEnabled);
  pHeatDots = number("heat_dots", "Heating dots", settings.heatDots, 4);
  pHeatTime = number("heat_time", "Heating time", settings.heatTime, 4);
  pHeatInt = number("heat_int", "Heating interval", settings.heatInterval, 4);
  pBtnNc = checkbox("btn_nc", "Knop opent bij indrukken (normally closed)", settings.buttonNormallyClosed);
  pLowTx = checkbox("low_tx", "Laag zendvermogen (LOLIN C3 Mini v1.0)", settings.lowTxPower);
  for (auto* p : {pName, pMqtt, pLedMax, pBaud, pHeatOn, pHeatDots, pHeatTime, pHeatInt, pBtnNc, pLowTx})
    wm.addParameter(p);

  std::vector<const char*> menu = {"wifi", "param", "info", "update", "restart"};
  wm.setMenu(menu);
  wm.setTitle("Slip");
  wm.setConfigPortalBlocking(false);
  wm.setConfigPortalTimeout(0);  // we handle the idle timeout ourselves
  wm.setConnectTimeout(30);
  wm.setSaveParamsCallback(onParamsSaved);
  wm.setHostname(settings.deviceId.c_str());

  // A router that comes back from a power cut is usually slower than the printer:
  // give the first attempt a minute before falling back to the hotspot.
  if (forcePortal || !wm.getWiFiIsSaved()) startPortal();
  else startConnect(2 * WIFI_CONNECT_TIMEOUT_MS);
}

void netLoop() {
  uint32_t now = millis();
  bool up = WiFi.status() == WL_CONNECTED;
  switch (state) {
    case NetState::Connecting:
      if (up) {
        state = NetState::Connected;
        everConnected = true;
        retries = 0;
        logf('i', "Wifi verbonden met %s, %d dBm.", WiFi.SSID().c_str(), WiFi.RSSI());
      } else if ((int32_t)(now - connectDeadlineMs) >= 0) {
        if (everConnected && wm.getWiFiIsSaved()) {
          if (retries++ % 10 == 0) logf('w', "Wifi nog weg, blijf %s proberen.", wm.getWiFiSSID().c_str());
          startConnect();
        } else {
          startPortal();
        }
      }
      break;
    case NetState::Connected:
      if (!up) {
        logf('w', "Wifi kwijt, opnieuw verbinden.");
        startConnect();
      }
      break;
    case NetState::Portal:
      if (wm.process()) {  // new credentials saved and connected
        wm.stopConfigPortal();
        if (WiFi.status() == WL_CONNECTED) {
          WiFi.mode(WIFI_STA);
          state = NetState::Connected;
          logf('i', "Wifi verbonden met %s via de hotspot, %d dBm, ip %s.", WiFi.SSID().c_str(), WiFi.RSSI(),
               WiFi.localIP().toString().c_str());
        } else {
          startConnect();
        }
        break;
      }
      if (WiFi.softAPgetStationNum() > 0) lastVisitorMs = now;
      if (now - lastVisitorMs >= PORTAL_IDLE_TIMEOUT_MS && wm.getWiFiIsSaved()) {
        logf('i', "Hotspot ongebruikt, opnieuw verbinden met het opgeslagen wifi.");
        wm.stopConfigPortal();
        startConnect();
      }
      break;
  }
}

void netOpenPortal() {
  if (state != NetState::Portal) startPortal();
}

bool netClosePortal() {
  if (state != NetState::Portal || !wm.getWiFiIsSaved()) return false;
  logf('i', "Hotspot gesloten met de knop, terug naar het opgeslagen wifi.");
  wm.stopConfigPortal();
  startConnect();
  return true;
}

NetState netState() { return state; }

String netApName() { return apName; }
