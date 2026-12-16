#include "settings.h"
#include <Preferences.h>
#include <WiFi.h>
#include <esp_mac.h>
#include <esp_random.h>
#include <nvs_flash.h>

Settings settings;
static Preferences prefs;

static String randomHex(int bytes) {
  String s;
  for (int i = 0; i < bytes; i++) {
    char b[3];
    snprintf(b, sizeof b, "%02x", (unsigned)(esp_random() & 0xff));
    s += b;
  }
  return s;
}

static String randomDigits(int n) {
  String s;
  for (int i = 0; i < n; i++) s += char('0' + (esp_random() % 10));
  return s;
}

void settingsLoad() {
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_WIFI_STA);
  char id[20];
  snprintf(id, sizeof id, "slip-%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
  settings.deviceId = id;

  prefs.begin("slip", false);
  settings.secret = prefs.getString("secret", "");
  if (settings.secret.length() != 32) {
    settings.secret = randomHex(16);
    prefs.putString("secret", settings.secret);
  }
  settings.apPassword = prefs.getString("ap_pass", "");
  if (settings.apPassword.length() < 8) {
    settings.apPassword = randomDigits(8);
    prefs.putString("ap_pass", settings.apPassword);
  }
  settings.name = prefs.getString("name", settings.deviceId);
  settings.mqttUrl = prefs.getString("mqtt_url", SLIP_DEFAULT_MQTT_URL);
  settings.mqttUrl.trim();
  if (!settings.mqttUrl.length()) settings.mqttUrl = SLIP_DEFAULT_MQTT_URL;  // a blank portal field
  settings.ledMax = prefs.getUChar("led_max", 128);
  settings.printerBaud = prefs.getULong("baud", 9600);
  settings.heatEnabled = prefs.getBool("heat_on", false);
  settings.heatDots = prefs.getUChar("heat_dots", 11);
  settings.heatTime = prefs.getUChar("heat_time", 120);
  settings.heatInterval = prefs.getUChar("heat_int", 40);
  settings.buttonNormallyClosed = prefs.getBool("btn_nc", false);
  settings.lowTxPower = prefs.getBool("low_tx", SLIP_DEFAULT_LOW_TX);
  settings.printLowPriority = prefs.getBool("prt_lowpri", false);
  settings.printPrefetch = prefs.getBool("prt_prefetch", false);
  settings.ledJson = prefs.getString("led", "");
  prefs.end();
}

void settingsSave() {
  prefs.begin("slip", false);
  prefs.putString("name", settings.name);
  prefs.putString("mqtt_url", settings.mqttUrl);
  prefs.putUChar("led_max", settings.ledMax);
  prefs.putULong("baud", settings.printerBaud);
  prefs.putBool("heat_on", settings.heatEnabled);
  prefs.putUChar("heat_dots", settings.heatDots);
  prefs.putUChar("heat_time", settings.heatTime);
  prefs.putUChar("heat_int", settings.heatInterval);
  prefs.putBool("btn_nc", settings.buttonNormallyClosed);
  prefs.putBool("low_tx", settings.lowTxPower);
  prefs.putBool("prt_lowpri", settings.printLowPriority);
  prefs.putBool("prt_prefetch", settings.printPrefetch);
  prefs.end();
}

void settingsSaveLed(const String& json) {
  if (json == settings.ledJson) return;
  settings.ledJson = json;
  prefs.begin("slip", false);
  prefs.putString("led", json);
  prefs.end();
}

void settingsFactoryReset() {
  // Wipe Wi-Fi, settings, LED, job memory and OTA state, but keep the printer's identity.
  // The cloud knows this printer by its secret; a new one locked it out for good on the
  // pilot server. Ownership is released from the website ("Ontkoppelen"), not here.
  prefs.begin("slip", true);
  String secret = prefs.getString("secret", ""), apPass = prefs.getString("ap_pass", "");
  prefs.end();
  WiFi.disconnect(true, true);  // erase saved Wi-Fi credentials
  nvs_flash_erase();
  nvs_flash_init();
  prefs.begin("slip", false);
  if (secret.length() == 32) prefs.putString("secret", secret);
  if (apPass.length() >= 8) prefs.putString("ap_pass", apPass);
  prefs.end();
}
