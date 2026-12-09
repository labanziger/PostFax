#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// HTTPS link to PostFax. Contract: ../docs/DEVICE-HTTPS-V1.md in parent repo.
void cloudBegin();
void cloudLoop();            // captures state, dispatches validated commands; networking is a separate task
void cloudReconfigure();     // settings changed: establish a new session for the same boot
bool cloudConnected();
const char* cloudStatus();   // "disabled", "no_ca", "invalid_url", "connecting", "connected", "auth_failed"

// Handle a command JSON exactly as if it arrived on the cmd topic (also used by the serial console).
void cloudHandleCommand(const char* json, size_t len, const char* source);
void cloudButton(const char* press);   // offline/retried presses are never fresh authorizations
void cloudJobStatus(const String& jobId, const char* status, const char* error);
void cloudStateJson(JsonDocument& doc);
