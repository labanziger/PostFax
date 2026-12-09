#pragma once
#include <WiFiClientSecure.h>

// Root CA for the cloud, embedded from certs/ca.pem at build time.
// If that file holds no PEM certificate, tlsCaPem() returns nullptr:
//   - mqtts:// is refused (use mqtt:// for local development)
//   - https:// downloads run without server verification; OTA images are
//     still checked against the sha256 from the command.
const char* tlsCaPem();
void tlsConfigure(WiFiClientSecure& client);
