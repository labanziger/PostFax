#pragma once
#include <Arduino.h>
#include "slip_config.h"

// Persistent device settings, stored in NVS (namespace "slip").
struct Settings {
  // identity (generated on first boot, kept by factory reset)
  String deviceId;     // "slip-" + 12 hex chars of the MAC, derived, not stored
  String secret;       // Existing device secret, 32 hex chars
  String apPassword;   // hotspot password, 8 digits

  // user settings (hotspot portal and cloud "config" command)
  String name;
  String mqttUrl;      // HTTPS origin; legacy NVS mqtt_url key preserved
  uint8_t ledMax = 128;        // brightness cap 0..255
  uint32_t printerBaud = 9600;
  bool heatEnabled = false;    // send ESC 7 at printer init
  uint8_t heatDots = 11, heatTime = 120, heatInterval = 40;
  bool buttonNormallyClosed = false;  // false: closes to 3.3 V when pressed
  bool lowTxPower = SLIP_DEFAULT_LOW_TX;  // LOLIN C3 Mini v1.0 antenna fix

  // last persistent LED state from the cloud, as JSON
  String ledJson;
};

extern Settings settings;

void settingsLoad();
void settingsSave();
void settingsSaveLed(const String& json);
void settingsFactoryReset();  // wipes NVS + Wi-Fi credentials, keeps the device secret
