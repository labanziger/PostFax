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
