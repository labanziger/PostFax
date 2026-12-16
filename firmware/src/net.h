#pragma once
#include <Arduino.h>

// Wi-Fi station + hotspot portal (WiFiManager, non-blocking).
// No saved network or 30 s without connection -> hotspot "Slip-XXXX" on 192.168.4.1.
// Hotspot without visitors for 3 minutes -> retry the saved network, and so on.
enum class NetState : uint8_t { Connecting, Connected, Portal };

struct NetCallbacks {
  void (*portalStarted)(const String& apName, const String& apPassword) = nullptr;
  void (*settingsSaved)() = nullptr;
};

void netBegin(bool forcePortal, const NetCallbacks& cb);
void netLoop();
void netOpenPortal();
bool netClosePortal();  // back to the saved Wi-Fi; false if none is saved
NetState netState();
String netApName();
