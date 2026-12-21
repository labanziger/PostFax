#pragma once
#include <WiFiManager.h>

// The hotspot page beyond choosing Wi-Fi, under "Geavanceerd": printer info, the log as a
// text file and installing a firmware file. Registered before WiFiManager's own routes, so
// these win; /erase is answered here too and never wipes anything.
void portalInstallRoutes(WiFiManager& wm, const String& apName);
// The intro and buttons on the hotspot's first page.
const char* portalMenuHtml(const String& apName);
