#include "https_transport.h"
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <esp_timer.h>
#include <time.h>
#include "cloud.h"
#include "led.h"
#include "logbuf.h"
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

// Server move (config `server_url`), modelled on OTA: probe a session on the new origin,
// persist it together with the previous one, and commit after the first good exchange.
// Without one within two minutes of Wi-Fi time, go back. After the commit there is no
// automatic fallback: an outage on the new host must not send the printer to an old host
// that may be gone.
enum class OriginChange : uint8_t { None, Switched, Committed, Reverted };
String candidate;                  // proposed, not yet probed (under lock)
String previousOrigin;             // during a trial (under lock)
String trialOrigin;                // the origin on trial (network task; set before it starts)
bool trial = false;
uint32_t trialConnectedMs = 0, trialTick = 0;
volatile OriginChange originChange = OriginChange::None;  // persisted by the main loop
constexpr uint32_t OriginTrialMs = 120000;
const char* DesiredTag = "{\"_desired\"";  // prefix of a declared-LED message in the inbox
const char* volatile status = "disabled";

// Status changes go to the device log, so the admin portal shows why a printer is offline.
void setStatus(const char* next, int code = 0) {
  if (strcmp(status, next)) {
    if (!strcmp(next, "connected")) logf('i', "Cloud verbonden.");
    else if (!strcmp(next, "connecting")) logf('i', "Cloudsessie gestart.");
    else if (!strcmp(next, "no_wifi") || !strcmp(next, "waiting_for_time")) logf('i', "Cloud: %s.", next);
    else if (code > 0) logf('w', "Cloud: %s (HTTP %d).", next, code);
    else if (code < 0) logf('w', "Cloud: %s (%s).", next, HTTPClient::errorToString(code).c_str());
    else logf('w', "Cloud: %s.", next);
  }
  status = next;
}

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
  if (!ok) { storageFault = true; logf('e', "Kon printbevestigingen niet in flash bewaren."); }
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
  // Corrupt storage used to stop the transport for good. Keep what is readable,
  // drop the rest and carry on: the cloud times out anything it never hears about.
  if (deserializeJson(saved, json) || !saved.is<JsonArray>()) {
    logf('e', "Opgeslagen printbevestigingen onleesbaar, gewist.");
    if (prefs.begin("postfax_http", false)) { prefs.remove("terminal"); prefs.end(); }
    return;
  }
  for (JsonObjectConst value : saved.as<JsonArrayConst>()) {
    if (count >= postfax::TerminalSlots) break;
    if (!isTerminal(value) || !postfax::hexId(value["boot_id"] | "") || !value["seq"].is<uint32_t>() || !value["seq"].as<uint32_t>()) continue;
    String encoded;
    serializeJson(value, encoded);
    events[count++] = {encoded, String(value["boot_id"].as<const char*>()), value["seq"].as<uint32_t>(), 0, true, true};
  }
}
struct HttpResult { int code = 0; String body; uint32_t retryMs = 0; };
HttpResult post(const String& base, const char* path, const String& body, const String& token) {
  HttpResult result;
  TlsLock tls;  // never alongside a bitmap or firmware download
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
  } else if (result.code >= 400 && size > 0 && size < 600) {
    result.body = request.getString();  // the server's error message, for the log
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
  unsigned failures = 0, badRequests = 0;
  bool logsEnabled = true;
  uint32_t logsRetryAt = 0;
  for (;;) {
    // Atomically consume wake/config flags relative to the main/printer tasks.
    // A read-then-clear of a volatile flag can otherwise lose a physical press.
    xSemaphoreTake(lock, portMAX_DELAY);
    bool reset = reconfigure, urgent = wakeRequested;
    reconfigure = false; wakeRequested = false;
    xSemaphoreGive(lock);
    if (reset) {
      token = ""; expires = 0; failures = 0; blocked = false; connected = false; nextAt = 0; logsEnabled = true;
      // A different server address saved in the hotspot portal wins over a move in
      // progress; saving the portal without changing it leaves the trial running.
      if (trial) {
        xSemaphoreTake(lock, portMAX_DELAY); bool changed = origin != trialOrigin; xSemaphoreGive(lock);
        if (changed) { trial = false; originChange = OriginChange::Committed; }
      }
    }
    uint32_t now = millis();
    if (urgent && connected && !failures) nextAt = now;
    if (blocked || !postfax::due(now, nextAt)) { vTaskDelay(pdMS_TO_TICKS(50)); continue; }
    if (WiFi.status() != WL_CONNECTED) {
      connected = false; setStatus("no_wifi"); markButtonsRetried(); nextAt = now + 2000;
      if (trial) trialTick = now;  // time without Wi-Fi does not count toward a server move
      vTaskDelay(pdMS_TO_TICKS(100)); continue;
    }
    if (!tlsCaPem()) { connected = false; setStatus("no_ca"); nextAt = now + 5000; continue; }
    if (time(nullptr) < postfax::MinimumClock) { connected = false; setStatus("waiting_for_time"); nextAt = now + 1000; continue; }
    String base, id, secret, snapshot;
    xSemaphoreTake(lock, portMAX_DELAY);
    base = origin; id = deviceId; secret = deviceSecret; snapshot = stateJson;
    xSemaphoreGive(lock);
    if (!validOrigin(base)) { connected = false; blocked = true; setStatus("invalid_url"); continue; }
    // Room for every command plus the declared LED of one reply.
    if (!snapshot.length() || uxQueueSpacesAvailable(inbox) < postfax::MaxCommands + 1) { nextAt = now + 100; continue; }
    if (trial) {
      if (WiFi.status() == WL_CONNECTED) trialConnectedMs += now - trialTick;
      trialTick = now;
      if (trialConnectedMs >= OriginTrialMs) {
        xSemaphoreTake(lock, portMAX_DELAY); origin = previousOrigin; String back = origin; xSemaphoreGive(lock);
        logf('w', "Nieuwe server %s gaf geen antwoord, terug naar %s.", base.c_str(), back.c_str());
        trial = false; token = ""; expires = 0; failures = 0; originChange = OriginChange::Reverted;
        nextAt = millis();
        continue;
      }
    }
    String proposed;
    bool quiet;
    xSemaphoreTake(lock, portMAX_DELAY);
    proposed = candidate; quiet = count == 0;
    xSemaphoreGive(lock);
    if (proposed.length() && !trial && quiet && !printerBusy()) {
      // Probe with the current boot id: if both hosts share a database, a new boot id
      // would end the session the old host still serves.
      xSemaphoreTake(lock, portMAX_DELAY); candidate = ""; xSemaphoreGive(lock);
      JsonDocument session;
      session["v"] = 1; session["device_id"] = id; session["secret"] = secret; session["boot_id"] = bootId;
      String body; serializeJson(session, body);
      HttpResult probe = post(proposed, "/api/device/v1/session", body, "");
      JsonDocument decoded;
      if (probe.code == 200 && !deserializeJson(decoded, probe.body) && decoded["v"] == 1 && goodToken(decoded["token"] | "") && decoded["expires_at"].is<uint64_t>()) {
        logf('i', "Server gewisseld naar %s; bevestigd na de eerste geslaagde poll.", proposed.c_str());
        xSemaphoreTake(lock, portMAX_DELAY); previousOrigin = base; origin = proposed; xSemaphoreGive(lock);
        trialOrigin = proposed;
        token = decoded["token"].as<const char*>(); expires = decoded["expires_at"].as<uint64_t>();
        trial = true; trialConnectedMs = 0; trialTick = millis(); failures = 0;
        originChange = OriginChange::Switched;
      } else {
        logf('w', "Nieuwe server %s weigert of is onbereikbaar (HTTP %d); blijft bij %s.", proposed.c_str(), probe.code, base.c_str());
      }
      nextAt = millis();
      continue;
    }
    // A storage fault no longer stops the transport: it only refuses new print jobs
    // (httpReservePrint), and clears itself once the event queue has drained.
    HttpResult response;
    bool ok = false, sessionRequest = false;
    if (!token.length() || (uint64_t)time(nullptr) * 1000 + 60000 >= expires) {
      sessionRequest = true;
      JsonDocument session;
      session["v"] = 1; session["device_id"] = id; session["secret"] = secret; session["boot_id"] = bootId;
      String body; serializeJson(session, body);
      uint64_t sessionSentTime = (uint64_t)time(nullptr) * 1000ULL;
      response = post(base, "/api/device/v1/session", body, "");
      JsonDocument decoded;
      uint64_t localTime = (uint64_t)time(nullptr) * 1000ULL;
      if (response.code == 200 && !deserializeJson(decoded, response.body) && decoded["v"] == 1 && goodToken(decoded["token"] | "") && decoded["expires_at"].is<uint64_t>() && decoded["server_time_ms"].is<uint64_t>() && postfax::clockWithinRequest(sessionSentTime, localTime, decoded["server_time_ms"].as<uint64_t>()) && decoded["expires_at"].as<uint64_t>() > decoded["server_time_ms"].as<uint64_t>() && decoded["expires_at"].as<uint64_t>() <= decoded["server_time_ms"].as<uint64_t>() + 3605000ULL) {
        token = decoded["token"].as<const char*>(); expires = decoded["expires_at"].as<uint64_t>();
        failures = 0; nextAt = millis(); setStatus("connecting");
        continue;
      }
    } else {
      JsonDocument exchange, state;
      if (deserializeJson(state, snapshot)) { nextAt = now + 1000; continue; }
      exchange["v"] = 1; exchange["boot_id"] = bootId; exchange["request_id"] = randomId(); exchange["state"] = state.as<JsonVariantConst>();
      JsonArray outgoing = exchange["events"].to<JsonArray>();
      String sentBoot[postfax::MaxEvents]; uint32_t sentSeq[postfax::MaxEvents] = {}; size_t sentCount = 0;
      bool wasAttempted[postfax::MaxEvents] = {};
      xSemaphoreTake(lock, portMAX_DELAY);
      for (size_t i = 0; i < count && sentCount < postfax::MaxEvents; ++i) {
        JsonDocument event;
        if (deserializeJson(event, events[i].json)) continue;
        if (event["type"] == "button" && events[i].attempted) { event["queued"] = true; event["age_ms"] = events[i].boot == bootId ? (uint32_t)(millis() - events[i].at) : UINT32_MAX; }
        outgoing.add(event.as<JsonVariantConst>());
        wasAttempted[sentCount] = events[i].attempted;
        sentBoot[sentCount] = events[i].boot; sentSeq[sentCount++] = events[i].seq;
        events[i].attempted = true;
      }
      xSemaphoreGive(lock);
      if (!logsEnabled && postfax::due(millis(), logsRetryAt)) logsEnabled = true;
      JsonArray logs = exchange["logs"].to<JsonArray>();
      uint32_t logSeq = logsEnabled ? logCollect(logs, 25) : 0;
      bool sentLogs = logs.size() > 0;
      if (!sentLogs) exchange.remove("logs");
      String body; serializeJson(exchange, body);
      response = post(base, "/api/device/v1/exchange", body, token);
      if (response.code == 400 && sentLogs) {
        // A server before the friends edition refuses the unknown `logs` key. Resend at
        // once without logs, as if this request never happened: same token, no failure
        // counted, and a fresh button press stays fresh (0.3.0 resent it as "queued",
        // which the cloud ignores). Logs are tried again in an hour.
        logsEnabled = false; logsRetryAt = millis() + 3600000;
        xSemaphoreTake(lock, portMAX_DELAY);
        for (size_t j = 0; j < sentCount; ++j) for (size_t i = 0; i < count; ++i) {
          if (events[i].boot == sentBoot[j] && events[i].seq == sentSeq[j]) { events[i].attempted = wasAttempted[j]; break; }
        }
        xSemaphoreGive(lock);
        logf('w', "Server neemt geen logregels aan; het komende uur zonder logs.");
        nextAt = millis();
        vTaskDelay(pdMS_TO_TICKS(20));
        continue;
      }
      if (response.code == 400 && ++badRequests >= 3) {
        // The server keeps refusing this batch. Drop what was sent instead of retrying
        // the same request forever; the cloud's own timeouts recover the jobs.
        logf('e', "Server weigert berichten (HTTP 400), %u events overgeslagen.", (unsigned)sentCount);
        xSemaphoreTake(lock, portMAX_DELAY);
        bool terminalChanged = false;
        for (size_t j = 0; j < sentCount; ++j) for (size_t i = 0; i < count; ++i) {
          if (events[i].boot == sentBoot[j] && events[i].seq == sentSeq[j]) { terminalChanged |= events[i].terminal; removeAtLocked(i); break; }
        }
        if (terminalChanged) persistLocked();
        xSemaphoreGive(lock);
        logAck(logSeq);
        badRequests = 0;
      }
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
        char* commands[postfax::MaxCommands + 1] = {}; size_t commandCount = 0;
        for (JsonObjectConst command : decoded["commands"].as<JsonArrayConst>()) {
          size_t size = measureJson(command);
          commands[commandCount] = (char*)malloc(size + 1);
          if (!commands[commandCount]) { valid = false; break; }
          serializeJson(command, commands[commandCount++], size + 1);
        }
        // A declared LED goes to the main loop the same way, all or nothing, first in line.
        // The time left on an overlay is counted here in server time and handed on as a
        // duration from the moment of receipt.
        JsonObjectConst desired = decoded["desired"]["led"];
        if (valid && desired["base"].is<JsonObjectConst>()) {
          JsonDocument message;
          message["_desired"] = true;
          message["base"] = desired["base"];
          JsonObjectConst overlay = desired["overlay"];
          int64_t left = 0;
          if (overlay["until_ms"].is<uint64_t>()) left = (int64_t)overlay["until_ms"].as<uint64_t>() - (int64_t)decoded["server_time_ms"].as<uint64_t>();
          if (!overlay.isNull()) message["overlay"] = overlay;
          message["left_ms"] = (int32_t)max<int64_t>(0, min<int64_t>(left, 600000));
          message["at"] = millis();
          size_t size = measureJson(message);
          char* encoded = (char*)malloc(size + 1);
          if (!encoded) valid = false;
          else {
            serializeJson(message, encoded, size + 1);
            memmove(commands + 1, commands, commandCount * sizeof(char*));
            commands[0] = encoded; commandCount++;
          }
        }
        if (valid) {
          xSemaphoreTake(lock, portMAX_DELAY);
          bool terminalChanged = false;
          for (JsonObjectConst ack : decoded["acknowledged_events"].as<JsonArrayConst>()) for (size_t i = 0; i < count; ++i) {
            if (events[i].boot == ack["boot_id"].as<const char*>() && events[i].seq == ack["seq"].as<uint32_t>()) { terminalChanged |= events[i].terminal; removeAtLocked(i); break; }
          }
          bool persisted = !terminalChanged || persistLocked();
          if (storageFault && persisted && count == 0 && persistLocked()) { storageFault = false; logf('i', "Opslag weer in orde."); }
          bool more = count > 0;
          xSemaphoreGive(lock);
          logAck(logSeq);
          for (size_t i = 0; persisted && i < commandCount; ++i) { if (xQueueSend(inbox, &commands[i], 0) != pdTRUE) { free(commands[i]); logf('w', "Commando overgeslagen: wachtrij vol."); } commands[i] = nullptr; }
          connected = true; setStatus("connected"); failures = 0; badRequests = 0;
          if (trial) { trial = false; originChange = OriginChange::Committed; logf('i', "Nieuwe server %s bevestigd.", base.c_str()); }
          nextAt = millis() + (more ? 1000 : decoded["next_poll_ms"].as<uint32_t>());
          ok = true;
        }
        for (size_t i = 0; i < postfax::MaxCommands + 1; ++i) if (commands[i]) free(commands[i]);
      }
    }
    if (!ok) {
      // Never give up for good: a rejected session or request used to block the
      // transport until a reboot. Now it re-sessions and retries, slower if refused.
      connected = false; markButtonsRetried();
      if (response.code >= 400 && response.body.length()) logf('w', "Server: %.90s", response.body.c_str());
      uint32_t wait = postfax::backoff(++failures, esp_random(), response.retryMs);
      if (response.code == 401 || response.code == 403 || response.code == 400) { token = ""; expires = 0; }
      if (response.code == 403) setStatus("auth_failed", 403);
      else if (response.code == 400) setStatus("protocol_error", 400);
      else setStatus("retrying", response.code);
      if (sessionRequest && (response.code == 403 || response.code == 400) && wait < 60000) wait = 60000;
      nextAt = millis() + wait;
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
  if (terminal && terminals >= postfax::TerminalSlots) { storageFault = true; xSemaphoreGive(lock); logf('e', "Geen ruimte voor printbevestiging."); return false; }
  if (!terminal && count - terminals >= postfax::VolatileSlots) {
    // Offline for a while (button presses, acks): forget the oldest ordinary event
    // instead of freezing the whole transport, as 0.2 did.
    for (size_t i = 0; i < count; ++i) if (!events[i].terminal) { removeAtLocked(i); break; }
    logf('w', "Eventbuffer vol, oudste event vergeten.");
  }
  if (count >= Slots) { xSemaphoreGive(lock); return false; }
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
void httpMarkStorageFault() { storageFault = true; connected = false; setStatus("storage_error"); }
bool httpValidOrigin(const String& value) { return validOrigin(value); }
void httpProposeOrigin(const String& value) {
  if (!lock) return;
  xSemaphoreTake(lock, portMAX_DELAY);
  if (value != origin) { candidate = value; wakeRequested = true; }
  xSemaphoreGive(lock);
}
bool httpTransportIdle() {
  if (!lock) return true;
  xSemaphoreTake(lock, portMAX_DELAY);
  bool idle = count == 0;
  xSemaphoreGive(lock);
  return idle;
}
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
  // A move that was not yet confirmed when the printer restarted carries on its trial.
  Preferences prefs;
  if (prefs.begin("postfax_http", true)) {
    String previous = prefs.getString("prev_url", "");
    prefs.end();
    if (validOrigin(previous) && previous != origin) { previousOrigin = previous; trialOrigin = origin; trial = true; trialConnectedMs = 0; trialTick = millis(); }
  }
  // The task starts from a clean state anyway; a pending reconfigure would only end the
  // trial just resumed above.
  reconfigure = false;
  if (xTaskCreate(networkTask, "postfax_https", 16384, nullptr, 1, &networkTaskHandle) != pdPASS) { storageFault = true; status = "storage_error"; }
}
void httpTransportLoop() {
  static bool ntpStarted = false;
  static uint32_t lastSnapshot = 0;
  static String lastSignature;
  if (!lock || !inbox) return;
  if (WiFi.status() == WL_CONNECTED && !ntpStarted) { configTime(0, 0, "pool.ntp.org", "time.google.com"); ntpStarted = true; }
  String signature = String(printerPaper()) + (printerBusy() ? "busy" : "idle");
  if (millis() - lastSnapshot >= 1000 || lastSignature != signature || !stateJson.length()) {
    JsonDocument state;
    cloudStateJson(state);
    state["uptime_ms"] = (uint64_t)esp_timer_get_time() / 1000ULL;
    String encoded; serializeJson(state, encoded);
    xSemaphoreTake(lock, portMAX_DELAY); stateJson = encoded; xSemaphoreGive(lock);
    lastSnapshot = millis();
  }
  if (lastSignature != signature) { lastSignature = signature; httpPublishState(); }
  // Server moves are written to flash here, on the main loop, like every other setting.
  OriginChange change = originChange;
  if (change != OriginChange::None) {
    originChange = OriginChange::None;
    Preferences prefs;
    xSemaphoreTake(lock, portMAX_DELAY);
    String now = origin, previous = previousOrigin;
    xSemaphoreGive(lock);
    // Only the latest change is seen: a switch confirmed before this loop ran shows up as
    // Committed alone, so the current origin is always written, not just on Switched.
    if (prefs.begin("postfax_http", false)) {
      if (change == OriginChange::Switched) prefs.putString("prev_url", previous);
      else prefs.remove("prev_url");
      prefs.end();
    }
    if (settings.mqttUrl != now) { settings.mqttUrl = now; settingsSave(); }
    httpPublishState();
  }
  char* command = nullptr;
  while (xQueueReceive(inbox, &command, 0) == pdTRUE) {
    if (!strncmp(command, DesiredTag, strlen(DesiredTag))) {
      JsonDocument message;
      if (!deserializeJson(message, command)) {
        int32_t left = (message["left_ms"] | 0) - (int32_t)(millis() - (message["at"] | 0UL));
        ledDeclare(message["base"], message["overlay"], left);
      }
    } else cloudHandleCommand(command, strlen(command), "https");
    free(command);
  }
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
