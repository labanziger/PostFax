#include "https_transport.h"
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <esp_timer.h>
#include <time.h>
#include "cloud.h"
#include "printer.h"
#include "settings.h"
#include "tls.h"
#include "transport_policy.h"

namespace {
constexpr size_t Slots = postfax::VolatileSlots + postfax::TerminalSlots;
struct Event {
  String json, boot; uint32_t seq, at; bool terminal, attempted;
  Event(String value = "", String originBoot = "", uint32_t number = 0, uint32_t created = 0, bool finalResult = false, bool sent = false)
    : json(value), boot(originBoot), seq(number), at(created), terminal(finalResult), attempted(sent) {}
};
Event events[Slots];
String reservations[postfax::TerminalSlots];
size_t count = 0;
uint32_t sequence = 0;
String bootId, origin, deviceId, deviceSecret, stateJson;
SemaphoreHandle_t lock;
QueueHandle_t inbox;
TaskHandle_t networkTaskHandle = nullptr;
volatile bool connected = false, wakeRequested = true, reconfigure = false, blocked = false, storageFault = false;
const char* volatile status = "disabled";

String randomId() {
  char result[33];
  for (size_t i = 0; i < 16; ++i) snprintf(result + i * 2, 3, "%02x", (unsigned)(esp_random() & 255));
  return String(result);
}
bool validOrigin(const String& value) {
  return value.startsWith("https://") && value.length() > 8 && value.indexOf('/', 8) < 0 && value.indexOf('@') < 0 && value.indexOf('?') < 0 && value.indexOf('#') < 0 && value.indexOf('\\') < 0 && value.indexOf(' ') < 0;
}
bool isTerminal(JsonVariantConst event) {
  const char* type = event["type"] | "";
  const char* value = event["status"] | "";
  return (!strcmp(type, "job") && (!strcmp(value, "printed") || !strcmp(value, "failed"))) ||
    (!strcmp(type, "ota") && (!strcmp(value, "success") || !strcmp(value, "rolled_back") || !strcmp(value, "failed") || !strcmp(value, "rebooting")));
}
bool persistLocked() {
  JsonDocument saved;
  JsonArray list = saved.to<JsonArray>();
  for (size_t i = 0; i < count; ++i) if (events[i].terminal) {
    JsonDocument event;
    if (deserializeJson(event, events[i].json)) return false;
    list.add(event.as<JsonVariantConst>());
  }
  String json;
  serializeJson(saved, json);
  Preferences prefs;
  if (!prefs.begin("postfax_http", false)) return false;
  bool ok = prefs.putString("terminal", json) == json.length();
  prefs.end();
  if (!ok) { storageFault = true; status = "storage_error"; }
  return ok;
}
void removeAtLocked(size_t at) {
  for (size_t i = at + 1; i < count; ++i) events[i - 1] = events[i];
  events[--count] = Event();
}
void markButtonsRetried() {
  xSemaphoreTake(lock, portMAX_DELAY);
  for (size_t i = 0; i < count; ++i) events[i].attempted = true;
  xSemaphoreGive(lock);
}
void loadTerminals() {
  Preferences prefs;
  if (!prefs.begin("postfax_http", true)) return;
  String json = prefs.getString("terminal", "[]");
  prefs.end();
  JsonDocument saved;
  if (deserializeJson(saved, json) || !saved.is<JsonArray>() || saved.size() > postfax::TerminalSlots) { storageFault = true; return; }
  for (JsonObjectConst value : saved.as<JsonArrayConst>()) {
    if (!isTerminal(value) || !postfax::hexId(value["boot_id"] | "") || !value["seq"].is<uint32_t>() || !value["seq"].as<uint32_t>()) { storageFault = true; return; }
    String encoded;
    serializeJson(value, encoded);
    events[count++] = {encoded, String(value["boot_id"].as<const char*>()), value["seq"].as<uint32_t>(), 0, true, true};
  }
}
struct HttpResult { int code = 0; String body; uint32_t retryMs = 0; };
HttpResult post(const String& base, const char* path, const String& body, const String& token) {
  HttpResult result;
  WiFiClientSecure client;
  if (!tlsConfigure(client)) return result;
  HTTPClient request;
  request.useHTTP10(true);
  request.setConnectTimeout(10000);
  request.setTimeout(10000);
  request.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  const char* headers[] = {"Retry-After", "Content-Encoding", "Transfer-Encoding"};
  request.collectHeaders(headers, 3);
  if (!request.begin(client, base + path)) return result;
  request.addHeader("Content-Type", "application/json");
  request.addHeader("Accept", "application/json");
  request.addHeader("Accept-Encoding", "identity");
  if (token.length()) request.addHeader("Authorization", "Bearer " + token);
  result.code = request.POST(body);
  String after = request.header("Retry-After");
  if (after.length()) {
    bool digits = true;
    for (size_t i = 0; i < after.length(); ++i) if (after[i] < '0' || after[i] > '9') digits = false;
    if (digits) result.retryMs = (uint32_t)min<long>(86400, after.toInt()) * 1000;
    else {
      struct tm retryTime = {};
      if (strptime(after.c_str(), "%a, %d %b %Y %H:%M:%S GMT", &retryTime)) {
        time_t until = mktime(&retryTime) - time(nullptr);
        if (until > 0) result.retryMs = min<uint64_t>((uint64_t)until, 86400) * 1000;
      }
    }
  }
  int size = request.getSize();
  const String encoding = request.header("Content-Encoding");
  if (result.code == 200 && size > 0 && size < (int)postfax::MaxResponse && !request.header("Transfer-Encoding").length() && (!encoding.length() || encoding == "identity")) {
    result.body = request.getString();
    if (result.body.length() != (size_t)size) result.body = "";
  }
  request.end();
  return result;
}
bool goodToken(const char* token) {
  if (!token) return false;
  size_t size = strlen(token);
  if (size < 32 || size > 128) return false;
  for (size_t i = 0; i < size; ++i) if (!isalnum(token[i]) && token[i] != '-' && token[i] != '_') return false;
  return true;
}
void networkTask(void*) {
  String token;
  uint64_t expires = 0;
  uint32_t nextAt = 0;
  unsigned failures = 0;
  for (;;) {
    // Atomically consume wake/config flags relative to the main/printer tasks.
    // A read-then-clear of a volatile flag can otherwise lose a physical press.
    xSemaphoreTake(lock, portMAX_DELAY);
    bool reset = reconfigure, urgent = wakeRequested;
    reconfigure = false; wakeRequested = false;
    xSemaphoreGive(lock);
    if (reset) {
      token = ""; expires = 0; failures = 0; blocked = false; connected = false; nextAt = 0;
    }
    uint32_t now = millis();
    if (urgent && connected && !failures) nextAt = now;
    if (blocked || !postfax::due(now, nextAt)) { vTaskDelay(pdMS_TO_TICKS(50)); continue; }
    if (WiFi.status() != WL_CONNECTED) { connected = false; status = "no_wifi"; markButtonsRetried(); nextAt = now + 2000; vTaskDelay(pdMS_TO_TICKS(100)); continue; }
    if (!tlsCaPem()) { connected = false; status = "no_ca"; nextAt = now + 5000; continue; }
    if (time(nullptr) < postfax::MinimumClock) { connected = false; status = "waiting_for_time"; nextAt = now + 1000; continue; }
    String base, id, secret, snapshot;
    xSemaphoreTake(lock, portMAX_DELAY);
    base = origin; id = deviceId; secret = deviceSecret; snapshot = stateJson;
    xSemaphoreGive(lock);
    if (!validOrigin(base)) { connected = false; blocked = true; status = "invalid_url"; continue; }
    if (!snapshot.length() || uxQueueSpacesAvailable(inbox) < postfax::MaxCommands) { nextAt = now + 100; continue; }
    if (storageFault) { connected = false; status = "storage_error"; nextAt = now + 5000; continue; }
    HttpResult response;
    bool ok = false;
    if (!token.length() || (uint64_t)time(nullptr) * 1000 + 60000 >= expires) {
      JsonDocument session;
      session["v"] = 1; session["device_id"] = id; session["secret"] = secret; session["boot_id"] = bootId;
      String body; serializeJson(session, body);
      uint64_t sessionSentTime = (uint64_t)time(nullptr) * 1000ULL;
      response = post(base, "/api/device/v1/session", body, "");
      JsonDocument decoded;
      uint64_t localTime = (uint64_t)time(nullptr) * 1000ULL;
      if (response.code == 200 && !deserializeJson(decoded, response.body) && decoded["v"] == 1 && goodToken(decoded["token"] | "") && decoded["expires_at"].is<uint64_t>() && decoded["server_time_ms"].is<uint64_t>() && postfax::clockWithinRequest(sessionSentTime, localTime, decoded["server_time_ms"].as<uint64_t>()) && decoded["expires_at"].as<uint64_t>() > decoded["server_time_ms"].as<uint64_t>() && decoded["expires_at"].as<uint64_t>() <= decoded["server_time_ms"].as<uint64_t>() + 3605000ULL) {
        token = decoded["token"].as<const char*>(); expires = decoded["expires_at"].as<uint64_t>();
        failures = 0; nextAt = millis(); status = "connecting";
        continue;
      }
    } else {
      JsonDocument exchange, state;
      if (deserializeJson(state, snapshot)) { nextAt = now + 1000; continue; }
      exchange["v"] = 1; exchange["boot_id"] = bootId; exchange["request_id"] = randomId(); exchange["state"] = state.as<JsonVariantConst>();
      JsonArray outgoing = exchange["events"].to<JsonArray>();
      String sentBoot[postfax::MaxEvents]; uint32_t sentSeq[postfax::MaxEvents] = {}; size_t sentCount = 0;
      xSemaphoreTake(lock, portMAX_DELAY);
      for (size_t i = 0; i < count && sentCount < postfax::MaxEvents; ++i) {
        JsonDocument event;
        if (deserializeJson(event, events[i].json)) continue;
        if (event["type"] == "button" && events[i].attempted) { event["queued"] = true; event["age_ms"] = events[i].boot == bootId ? (uint32_t)(millis() - events[i].at) : UINT32_MAX; }
        outgoing.add(event.as<JsonVariantConst>());
        sentBoot[sentCount] = events[i].boot; sentSeq[sentCount++] = events[i].seq;
        events[i].attempted = true;
      }
      xSemaphoreGive(lock);
      String body; serializeJson(exchange, body);
      response = post(base, "/api/device/v1/exchange", body, token);
      JsonDocument decoded;
      bool valid = response.code == 200 && !deserializeJson(decoded, response.body) && decoded["v"] == 1 && decoded["acknowledged_events"].is<JsonArray>() && decoded["commands"].is<JsonArray>() && decoded["commands"].size() <= postfax::MaxCommands && decoded["acknowledged_events"].size() <= sentCount && decoded["next_poll_ms"].is<uint32_t>() && decoded["next_poll_ms"].as<uint32_t>() >= 1000 && decoded["next_poll_ms"].as<uint32_t>() <= 60000 && decoded["server_time_ms"].is<uint64_t>();
      if (valid) for (JsonObjectConst ack : decoded["acknowledged_events"].as<JsonArrayConst>()) {
        bool found = false;
        for (size_t j = 0; j < sentCount; ++j) if (ack["boot_id"] == sentBoot[j] && ack["seq"].is<uint32_t>() && ack["seq"].as<uint32_t>() == sentSeq[j]) found = true;
        if (!found) valid = false;
      }
      if (valid) for (JsonObjectConst command : decoded["commands"].as<JsonArrayConst>()) {
        if (command["v"] != 1 || !command["id"].is<const char*>() || !strlen(command["id"]) || !command["type"].is<const char*>() || measureJson(command) >= postfax::MaxCommand) valid = false;
      }
      if (valid) {
        // Allocate every command before acknowledging events or executing any.
        char* commands[postfax::MaxCommands] = {}; size_t commandCount = 0;
        for (JsonObjectConst command : decoded["commands"].as<JsonArrayConst>()) {
          size_t size = measureJson(command);
          commands[commandCount] = (char*)malloc(size + 1);
          if (!commands[commandCount]) { valid = false; break; }
          serializeJson(command, commands[commandCount++], size + 1);
        }
        if (valid) {
          xSemaphoreTake(lock, portMAX_DELAY);
          bool terminalChanged = false;
          for (JsonObjectConst ack : decoded["acknowledged_events"].as<JsonArrayConst>()) for (size_t i = 0; i < count; ++i) {
            if (events[i].boot == ack["boot_id"].as<const char*>() && events[i].seq == ack["seq"].as<uint32_t>()) { terminalChanged |= events[i].terminal; removeAtLocked(i); break; }
          }
          bool persisted = !terminalChanged || persistLocked();
          bool more = count > 0;
          xSemaphoreGive(lock);
          for (size_t i = 0; persisted && i < commandCount; ++i) { if (xQueueSend(inbox, &commands[i], 0) != pdTRUE) { free(commands[i]); storageFault = true; } commands[i] = nullptr; }
          connected = !storageFault; status = storageFault ? "storage_error" : "connected"; failures = 0;
          nextAt = millis() + (more ? 1000 : decoded["next_poll_ms"].as<uint32_t>());
          ok = true;
        }
        for (size_t i = 0; i < postfax::MaxCommands; ++i) if (commands[i]) free(commands[i]);
      }
    }
    if (!ok) {
      connected = false; markButtonsRetried();
      if (response.code == 401) { token = ""; expires = 0; }
      if (response.code == 403) { blocked = true; token = ""; status = "auth_failed"; }
      else if (response.code == 400) { blocked = true; status = "protocol_error"; }
      else status = "retrying";
      nextAt = millis() + postfax::backoff(++failures, esp_random(), response.retryMs);
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}
}

bool httpQueueEvent(JsonDocument& event) {
  if (!lock) return false;
  xSemaphoreTake(lock, portMAX_DELAY);
  bool terminal = isTerminal(event.as<JsonVariantConst>());
  size_t terminals = 0;
  for (size_t i = 0; i < count; ++i) if (events[i].terminal) {
    terminals++;
    JsonDocument old;
    if (terminal && !deserializeJson(old, events[i].json) && old["type"] == event["type"] && old["job_id"] == event["job_id"] && old["status"] == event["status"] && old["version"] == event["version"]) { wakeRequested = true; xSemaphoreGive(lock); return true; }
  }
  if (terminal && terminals >= postfax::TerminalSlots) { storageFault = true; xSemaphoreGive(lock); return false; }
  if (!terminal && count - terminals >= postfax::VolatileSlots) { storageFault = true; xSemaphoreGive(lock); return false; }
  if (count >= Slots) { storageFault = true; xSemaphoreGive(lock); return false; }
  event["v"] = 1; event["boot_id"] = bootId; event["seq"] = ++sequence; event["uptime_ms"] = (uint64_t)esp_timer_get_time() / 1000ULL;
  if (time(nullptr) >= postfax::MinimumClock) event["ts"] = (uint64_t)time(nullptr) * 1000ULL;
  String json; serializeJson(event, json);
  events[count++] = {json, bootId, sequence, millis(), terminal, false};
  if (terminal) persistLocked();
  if (terminal && event["type"] == "job") for (auto& id : reservations) if (id == event["job_id"]) { id = ""; break; }
  wakeRequested = true;
  xSemaphoreGive(lock);
  return !storageFault;
}
bool httpReservePrint(const String& jobId) {
  if (!lock) return false;
  xSemaphoreTake(lock, portMAX_DELAY);
  size_t used = 0, ordinary = 0;
  for (size_t i = 0; i < count; ++i) if (events[i].terminal) used++; else ordinary++;
  for (auto& id : reservations) if (id.length()) used++;
  bool ok = !storageFault && used < postfax::TerminalSlots && ordinary <= postfax::VolatileSlots - 4;
  if (ok) { for (auto& id : reservations) if (!id.length()) { id = jobId; break; } }
  xSemaphoreGive(lock);
  return ok;
}
void httpCancelPrint(const String& jobId) {
  if (!lock) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  for (auto& id : reservations) if (id == jobId) { id = ""; break; }
  xSemaphoreGive(lock);
}
void httpPublishState() { if (lock) { xSemaphoreTake(lock, portMAX_DELAY); wakeRequested = true; xSemaphoreGive(lock); } }
void httpMarkStorageFault() { storageFault = true; connected = false; status = "storage_error"; }
void httpTransportReconfigure() {
  if (!lock) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  origin = settings.mqttUrl;
  while (origin.endsWith("/")) origin.remove(origin.length() - 1);
  deviceId = settings.deviceId; deviceSecret = settings.secret;
  reconfigure = true;
  xSemaphoreGive(lock);
}
void httpTransportBegin() {
  lock = xSemaphoreCreateMutex(); inbox = xQueueCreate(8, sizeof(char*)); bootId = randomId();
  if (!lock || !inbox) { storageFault = true; status = "storage_error"; return; }
  loadTerminals();
  httpTransportReconfigure();
  if (xTaskCreate(networkTask, "postfax_https", 16384, nullptr, 1, &networkTaskHandle) != pdPASS) { storageFault = true; status = "storage_error"; }
}
void httpTransportLoop() {
  static bool ntpStarted = false;
  static uint32_t lastSnapshot = 0;
  static String lastSignature;
  if (!lock || !inbox) return;
  if (WiFi.status() == WL_CONNECTED && !ntpStarted) { configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true; }
  String signature = String(printerPaper()) + (printerBusy() ? "busy" : "idle");
  if (millis() - lastSnapshot >= 250 || lastSignature != signature || !stateJson.length()) {
    JsonDocument state;
    cloudStateJson(state);
    state["uptime_ms"] = (uint64_t)esp_timer_get_time() / 1000ULL;
    String encoded; serializeJson(state, encoded);
    xSemaphoreTake(lock, portMAX_DELAY); stateJson = encoded; xSemaphoreGive(lock);
    lastSnapshot = millis();
  }
  if (lastSignature != signature) { lastSignature = signature; httpPublishState(); }
  char* command = nullptr;
  while (xQueueReceive(inbox, &command, 0) == pdTRUE) { cloudHandleCommand(command, strlen(command), "https"); free(command); }
}
bool httpTransportConnected() { return connected && WiFi.status() == WL_CONNECTED; }
const char* httpTransportStatus() { return status; }
String httpTransportOrigin() {
  if (!lock) return "";
  xSemaphoreTake(lock, portMAX_DELAY);
  String value = origin;
  xSemaphoreGive(lock);
  return value;
}
