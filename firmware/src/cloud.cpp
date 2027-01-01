#include "cloud.h"
#include <Preferences.h>
#include <WiFi.h>
#include <time.h>
#include "led.h"
#include "logbuf.h"
#include "net.h"
#include "ota.h"
#include "printer.h"
#include "settings.h"
#include "tls.h"
#include "https_transport.h"

namespace {
constexpr int JOB_MEMORY = 8;
String recentJobs[JOB_MEMORY], inflightJobs[JOB_MEMORY];
int recentNext = 0;
SemaphoreHandle_t jobsLock;
void loadRecentJobs() {
  Preferences p;
  p.begin("jobs", true);
  for (int i = 0; i < JOB_MEMORY; i++) recentJobs[i] = p.getString(String(i).c_str(), "");
  recentNext = p.getUChar("next", 0) % JOB_MEMORY;
  p.end();
}

void setInflight(const String& id, bool on) {
  for (auto& j : inflightJobs) {
    if (on && j.isEmpty()) { j = id; return; }
    if (!on && j == id) { j = ""; return; }
  }
}

bool rememberJob(const String& id) {
  xSemaphoreTake(jobsLock, portMAX_DELAY);
  recentJobs[recentNext] = id;
  Preferences p;
  p.begin("jobs", false);
  bool saved = p.putString(String(recentNext).c_str(), id) == id.length();
  recentNext = (recentNext + 1) % JOB_MEMORY;
  saved = p.putUChar("next", recentNext) == sizeof(uint8_t) && saved;
  p.end();
  xSemaphoreGive(jobsLock);
  return saved;
}

enum class JobSeen { No, InFlight, Printed };

JobSeen seenJob(const String& id) {
  JobSeen seen = JobSeen::No;
  xSemaphoreTake(jobsLock, portMAX_DELAY);
  for (auto& j : recentJobs) if (j == id) seen = JobSeen::Printed;
  for (auto& j : inflightJobs) if (j == id) seen = JobSeen::InFlight;
  xSemaphoreGive(jobsLock);
  return seen;
}

void stampMessage(JsonDocument& doc) {
  doc["v"] = PROTOCOL_VERSION;
  doc["uptime_ms"] = millis();
  time_t now = time(nullptr);
  if (now > 1700000000) doc["ts"] = (uint64_t)now * 1000ULL;
}

int publishEvent(JsonDocument& doc) { return httpQueueEvent(doc) ? 1 : -1; }
void ack(const char* cmdId, bool ok, const char* error = nullptr, const char* note = nullptr) {
  if (!cmdId || !*cmdId) return;
  JsonDocument doc;
  doc["type"] = "ack"; doc["cmd_id"] = cmdId; doc["ok"] = ok;
  if (error) doc["error"] = error;
  if (note) doc["note"] = note;
  publishEvent(doc);
}
void publishState() { httpPublishState(); }
void otaStatus(const char* st, const String& version, const char* error) {
  JsonDocument doc;
  doc["type"] = "ota"; doc["status"] = st; doc["version"] = version; doc["board"] = SLIP_BOARD;
  if (error) doc["error"] = error;
  publishEvent(doc);
}
// ---- commands ----

void cmdPrint(JsonObjectConst c, const char* id) {
  String jobId = c["job_id"] | "";
  if (jobId.isEmpty() || jobId.length() > 64) return ack(id, false, "invalid_job_id");
  JobSeen seen = seenJob(jobId);
  if (seen == JobSeen::InFlight) return ack(id, true, nullptr, "duplicate");  // its events will follow
  if (seen == JobSeen::Printed) {  // the earlier "printed" event may have been lost: repeat it
    ack(id, true, nullptr, "duplicate");
    JsonDocument doc;
    doc["type"] = "job";
    doc["job_id"] = jobId;
    doc["status"] = "printed";
    doc["duplicate"] = true;
    publishEvent(doc);
    return;
  }
  auto* job = new PrintJob();
  job->jobId = jobId;
  JsonObjectConst bmp = c["bitmap"];
  if (!bmp.isNull()) {
    job->bitmapUrl = bmp["url"] | "";
    job->height = bmp["height"] | 0;
    int width = bmp["width"] | PRINT_WIDTH_PX;
    if (width != PRINT_WIDTH_PX) { delete job; return ack(id, false, "invalid_width"); }
    if (job->bitmapUrl.isEmpty() || job->height == 0 || job->height > 3900) {
      delete job;
      return ack(id, false, "invalid_bitmap");
    }
  }
  job->text = c["text"] | "";
  if (job->text.length() > PRINT_MAX_TEXT) { delete job; return ack(id, false, "text_too_long"); }
  if (job->bitmapUrl.isEmpty() && job->text.isEmpty()) { delete job; return ack(id, false, "empty_job"); }
  job->feed = constrain((int)(c["feed_lines"] | 3), 0, 20);
  if (job->bitmapUrl.length() && !tlsAllowedUrl(job->bitmapUrl)) { delete job; return ack(id, false, "invalid_url"); }
  if (!httpReservePrint(jobId)) { delete job; return ack(id, false, "event_storage_full"); }
  xSemaphoreTake(jobsLock, portMAX_DELAY);
  setInflight(jobId, true);
  xSemaphoreGive(jobsLock);
  if (!printerEnqueue(job)) {
    httpCancelPrint(jobId);
    xSemaphoreTake(jobsLock, portMAX_DELAY);
    setInflight(jobId, false);
    xSemaphoreGive(jobsLock);
    return ack(id, false, "queue_full");
  }
  ledBusy(180000);  // until printed or failed (cloudJobStatus); 3 min at most
  ack(id, true);
}

void cmdOta(JsonObjectConst c, const char* id) {
  String board = c["board"] | "";
  String version = c["version"] | "";
  String url = c["url"] | "";
  String sha = c["sha256"] | "";
  uint32_t size = c["size"] | 0;
  if (board != SLIP_BOARD) return ack(id, false, "board_mismatch");
  if (version.isEmpty() || url.isEmpty()) return ack(id, false, "invalid_ota");
  if (version == SLIP_FW_VERSION && !(c["force"] | false)) return ack(id, false, "already_running");
  if (printerBusy()) return ack(id, false, "busy");
  ack(id, true);
  ledSetSystem(LedSystem::Ota);
  const char* err = otaRun(url, sha, size, version, otaStatus);  // reboots on success
  logf('e', "Firmware-update %s mislukt: %s.", version.c_str(), err ? err : "?");
  otaStatus("failed", version, err);
  ledSetSystem(LedSystem::None);
}

void cmdConfig(JsonObjectConst c, const char* id) {
  // Validate everything before changing anything: a refused command leaves no half-applied settings.
  if (c["printer_baud"].is<long>()) {
    long b = c["printer_baud"];
    if (b < 9600 || b > 460800) return ack(id, false, "invalid_baud");
  }
  if (c["printer_speed"].is<int>()) {
    int v = c["printer_speed"];
    if (v != 25 && v != 30 && v != 37 && v != 50 && v != 56 && v != 62) return ack(id, false, "invalid_speed");
  }
  String server;
  if (!c["server_url"].isNull()) {
    server = c["server_url"] | "";
    while (server.endsWith("/")) server.remove(server.length() - 1);
    if (!httpValidOrigin(server)) return ack(id, false, "invalid_server_url");
  }
  const char* note = nullptr;
  if (c["printer_baud"].is<long>() && c["printer_baud"].as<uint32_t>() != settings.printerBaud)
    if (const char* err = printerSetBaud(c["printer_baud"].as<uint32_t>(), note)) return ack(id, false, err);
  if (c["printer_speed"].is<int>() && !printerSetSpeed(c["printer_speed"].as<int>())) return ack(id, false, "busy");
  if (c["name"].is<const char*>()) settings.name = String(c["name"].as<const char*>()).substring(0, 32);
  if (c["led_max"].is<int>()) settings.ledMax = constrain(c["led_max"].as<int>(), 0, 255);
  if (c["printer_baud"].is<long>()) settings.printerBaud = c["printer_baud"].as<long>();
  JsonObjectConst heat = c["heat"];
  if (!heat.isNull()) {
    settings.heatEnabled = heat["enabled"] | settings.heatEnabled;
    settings.heatDots = constrain((int)(heat["dots"] | settings.heatDots), 0, 255);
    settings.heatTime = constrain((int)(heat["time"] | settings.heatTime), 0, 255);
    settings.heatInterval = constrain((int)(heat["interval"] | settings.heatInterval), 0, 255);
  }
  if (c["button_normally_closed"].is<bool>()) settings.buttonNormallyClosed = c["button_normally_closed"];
  if (c["low_tx_power"].is<bool>()) settings.lowTxPower = c["low_tx_power"];
  if (c["print_low_priority"].is<bool>()) settings.printLowPriority = c["print_low_priority"];
  if (c["print_prefetch"].is<bool>()) settings.printPrefetch = c["print_prefetch"];
  settingsSave();
  printerReinit();
  if (settings.lowTxPower) WiFi.setTxPower(WIFI_POWER_8_5dBm);
  ack(id, true, nullptr, note);
  // The move waits until this ack has reached the current server (httpProposeOrigin).
  if (server.length()) { logf('i', "Verhuizen naar %s aangevraagd.", server.c_str()); httpProposeOrigin(server); }
  publishState();
}

// Reboot and hotspot switch wait until their ack has left: acks are not kept in
// flash, and switching earlier meant the cloud never heard the command arrived.
enum class Deferred : uint8_t { None, Reboot, Portal };
Deferred deferred = Deferred::None;
uint32_t deferredDeadline = 0;
void deferUntilSent(Deferred what) {
  deferred = what;
  deferredDeadline = millis() + 8000;
}
void runDeferred() {
  if (deferred == Deferred::None) return;
  if (!httpTransportIdle() && (int32_t)(millis() - deferredDeadline) < 0) return;
  Deferred what = deferred;
  deferred = Deferred::None;
  if (what == Deferred::Reboot) {
    logf('i', "Herstart op verzoek.");
    delay(100);
    ESP.restart();
  }
  netOpenPortal();
}
}  // namespace

void cloudHandleCommand(const char* json, size_t len, const char* source) {
  Serial.printf("[cloud] command from %s (%u bytes)\n", source, (unsigned)len);
  JsonDocument doc;
  if (deserializeJson(doc, json, len)) {
    logf('w', "Commando met ongeldige JSON genegeerd.");
    return;
  }
  JsonObjectConst c = doc.as<JsonObjectConst>();
  const char* id = c["id"] | "";
  const char* type = c["type"] | "";
  int v = c["v"] | PROTOCOL_VERSION;
  if (v != PROTOCOL_VERSION) return ack(id, false, "unsupported_version");

  if (!strcmp(type, "print")) cmdPrint(c, id);
  else if (!strcmp(type, "led")) {
    String err;
    if (ledApply(c, err)) { ack(id, true); publishState(); }
    else ack(id, false, err.c_str());
  } else if (!strcmp(type, "ota")) cmdOta(c, id);
  else if (!strcmp(type, "config")) cmdConfig(c, id);
  else if (!strcmp(type, "identify")) { ledFlash(0xFFFFFF, 3); ack(id, true); }
  else if (!strcmp(type, "ping")) ack(id, true, nullptr, "pong");
  else if (!strcmp(type, "get_state")) { ack(id, true); publishState(); }
  else if (!strcmp(type, "open_portal")) { ack(id, true); deferUntilSent(Deferred::Portal); }
  else if (!strcmp(type, "reboot")) { ack(id, true); deferUntilSent(Deferred::Reboot); }
  else { logf('w', "Onbekend commando: %s.", type); ack(id, false, "unknown_type"); }
}

void cloudBegin() {
  jobsLock = xSemaphoreCreateMutex();
  loadRecentJobs();
  httpTransportBegin();
  String version;
  String report = otaTakeReport(version);
  if (report.length()) otaStatus(report.c_str(), version, nullptr);
}
void cloudReconfigure() { httpTransportReconfigure(); }
bool cloudConnected() { return httpTransportConnected(); }
const char* cloudStatus() { return httpTransportStatus(); }
void cloudLoop() {
  httpTransportLoop();
  runDeferred();
}
void cloudButton(const char* press) {
  bool online = cloudConnected();
  JsonDocument doc;
  doc["type"] = "button"; doc["press"] = press;
  doc["queued"] = !online; doc["age_ms"] = 0;
  logf('i', "Knop: %s%s", press, online ? "." : " (offline, wordt bewaard).");
  // Answer every press at once; the cloud's own reaction takes a TLS round trip.
  // Red: offline. Pink: long press (a wave to a friend). White: anything else.
  ledFlash(!online ? 0xFF0000 : !strcmp(press, "long") ? 0xFF2E88 : 0xFFFFFF, 1);
  // Post waiting and a print press: blink at once, so the wait for the cloud reads as work.
  // The print command keeps it going; with nothing to print it stops after 20 s.
  if (online && strcmp(press, "long") && ledShowsMail()) ledBusy(20000);
  publishEvent(doc);
}
void cloudJobStatus(const String& jobId, const char* st, const char* error) {
  if (error) logf('e', "Print %s mislukt: %s.", jobId.substring(0, 8).c_str(), error);
  // A failed flash write must not swallow the receipt: without it the cloud retries the
  // same job id, which this firmware would then answer with "duplicate" forever.
  if (!strcmp(st, "printed") && !rememberJob(jobId)) {
    logf('e', "Kon geprinte job %s niet onthouden (flash).", jobId.substring(0, 8).c_str());
    httpMarkStorageFault();
  }
  if (strcmp(st, "printing")) {  // terminal: printed or failed
    xSemaphoreTake(jobsLock, portMAX_DELAY);
    setInflight(jobId, false);
    bool more = false;
    for (auto& j : inflightJobs) if (!j.isEmpty()) more = true;
    xSemaphoreGive(jobsLock);
    if (!more) ledBusyEnd();  // "print all" keeps blinking until the last one is out
  }
  JsonDocument doc;
  doc["type"] = "job";
  doc["job_id"] = jobId;
  doc["status"] = st;
  if (error) doc["error"] = error;
  publishEvent(doc);
}

void cloudStateJson(JsonDocument& doc) {
  stampMessage(doc);
  doc["device_id"] = settings.deviceId;
  doc["name"] = settings.name;
  doc["fw"] = SLIP_FW_VERSION;
  // What this firmware understands beyond protocol v1 (docs/DEVICE-HTTPS-V1.md).
  JsonArray caps = doc["caps"].to<JsonArray>();
  caps.add("led_state"); caps.add("server_url"); caps.add("print_tuning");
  doc["server"] = httpTransportOrigin();
  doc["board"] = SLIP_BOARD;
  doc["chip"] = ESP.getChipModel();
  doc["mac"] = WiFi.macAddress();
  doc["ip"] = WiFi.localIP().toString();
  doc["ssid"] = WiFi.SSID();
  doc["rssi"] = WiFi.RSSI();
  doc["free_heap"] = ESP.getFreeHeap();
  doc["max_alloc"] = ESP.getMaxAllocHeap();  // largest free block: what a TLS handshake needs
  doc["reset_reason"] = (int)esp_reset_reason();
  doc["paper"] = printerPaper();
  doc["printer"] = printerBusy() ? "busy" : "idle";
  doc["printer_cts"] = printerCts();
  ledDescribe(doc["led"].to<JsonObject>());
  JsonObject s = doc["settings"].to<JsonObject>();
  s["led_max"] = settings.ledMax;
  s["printer_baud"] = settings.printerBaud;
  JsonObject h = s["heat"].to<JsonObject>();
  h["enabled"] = settings.heatEnabled;
  h["dots"] = settings.heatDots;
  h["time"] = settings.heatTime;
  h["interval"] = settings.heatInterval;
  s["button_normally_closed"] = settings.buttonNormallyClosed;
  s["low_tx_power"] = settings.lowTxPower;
  s["print_low_priority"] = settings.printLowPriority;
  s["print_prefetch"] = settings.printPrefetch;
}
