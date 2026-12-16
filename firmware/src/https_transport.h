#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

void httpTransportBegin();
void httpTransportLoop();
void httpTransportReconfigure();
bool httpTransportConnected();
const char* httpTransportStatus();
String httpTransportOrigin();
bool httpQueueEvent(JsonDocument& event);
void httpPublishState();
bool httpReservePrint(const String& jobId);
void httpCancelPrint(const String& jobId);
void httpMarkStorageFault();
bool httpTransportIdle();  // no events waiting to be sent
bool httpValidOrigin(const String& value);
// Move to another server (config command `server_url`). Takes effect once the event queue
// is empty and nothing prints: a session is opened there first, with the same boot id, and
// the switch is kept only after a successful exchange (see https_transport.cpp).
void httpProposeOrigin(const String& value);
