#include "net.h"
#include <WiFi.h>
#include <WiFiManager.h>
#include "logbuf.h"
#include "portal.h"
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

// The hotspot page only chooses Wi-Fi; brightness, heat and the rest are set on the website.
// Two settings stay here, under Geavanceerd → Server, because without them the printer may
// never reach that website: the server address and low transmit power (some C3 boards).
WiFiManagerParameter* pMqtt;
WiFiManagerParameter* pLowTx;

const char* CHECKBOX = "type=\"checkbox\"";
const char* CHECKBOX_ON = "type=\"checkbox\" checked";

void applyTxPower() {
  if (settings.lowTxPower) WiFi.setTxPower(WIFI_POWER_8_5dBm);
}

void onParamsSaved() {
  settings.mqttUrl = pMqtt->getValue();
  settings.mqttUrl.trim();
  if (!settings.mqttUrl.length()) settings.mqttUrl = SLIP_DEFAULT_MQTT_URL;
  settings.lowTxPower = strlen(pLowTx->getValue()) > 0;
  settingsSave();
  logf('i', "Server of zendvermogen gewijzigd via de hotspot.");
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

  pMqtt = new WiFiManagerParameter("mqtt", "PostFax-server (laat staan, tenzij iemand je een ander adres gaf)",
                                   settings.mqttUrl.c_str(), 128);
  pLowTx = new WiFiManagerParameter("low_tx", "Laag zendvermogen (alleen als wifi met een LOLIN C3 Mini niet lukt)", "1", 2,
                                    settings.lowTxPower ? CHECKBOX_ON : CHECKBOX, WFM_LABEL_AFTER);
  wm.addParameter(pMqtt);
  wm.addParameter(pLowTx);

  wm.setParamsPage(true);  // the two settings above only on /param, not under the Wi-Fi form
  std::vector<const char*> menu = {"custom"};  // portal.cpp: steps, the Wi-Fi button, Geavanceerd
  wm.setMenu(menu);
  wm.setCustomMenuHTML(portalMenuHtml(apName));
  portalInstallRoutes(wm, apName);
  wm.setTitle("Wifi instellen");
  wm.setShowInfoErase(false);
  wm.setShowInfoUpdate(false);
  wm.setRemoveDuplicateAPs(true);
  wm.setScanDispPerc(false);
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
