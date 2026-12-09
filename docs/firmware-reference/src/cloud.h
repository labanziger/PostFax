#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// MQTT link to the cloud (ESP-IDF esp-mqtt). Protocol: docs/cloud-protocol.md
void cloudBegin();
void cloudLoop();            // starts/stops the client, dispatches queued commands
void cloudReconfigure();     // settings changed: reconnect with the new broker URL
bool cloudConnected();
const char* cloudStatus();   // "disabled", "no_ca", "invalid_url", "connecting", "connected", "auth_failed"

// Handle a command JSON exactly as if it arrived on the cmd topic (also used by the serial console).
void cloudHandleCommand(const char* json, size_t len, const char* source);
void cloudButton(const char* press);   // queues while offline
void cloudJobStatus(const String& jobId, const char* status, const char* error);
void cloudStateJson(JsonDocument& doc);
