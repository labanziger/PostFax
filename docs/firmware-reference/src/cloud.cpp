#include "cloud.h"
#include <Preferences.h>
#include <WiFi.h>
#include <mqtt_client.h>
#include <time.h>
#include "led.h"
#include "net.h"
#include "ota.h"
#include "printer.h"
#include "settings.h"
#include "tls.h"

namespace {
esp_mqtt_client_handle_t client = nullptr;
volatile bool connected = false;
volatile uint32_t connectCount = 0;  // bumped on every MQTT_EVENT_CONNECTED
volatile bool authFailed = false;
const char* status = "disabled";
QueueHandle_t inbox;  // char* payloads from the MQTT task
String topicCmd, topicEvent, topicState, topicStatus, uri, lwt;
bool wantRestart = false;
bool sntpStarted = false;
uint32_t lastStateMs = 0;
String lastStateSig;
uint32_t eventSeq = 0;

// button presses kept while offline
struct Press { char press[8]; uint32_t atMs; };
Press pending[BUTTON_QUEUE_MAX];
int pendingCount = 0;
volatile int lastButtonMsgId = -1;

// recently printed job ids (deduplication across reconnects and reboots)
constexpr int JOB_MEMORY = 8;
String recentJobs[JOB_MEMORY];  // printed (persisted in NVS)
String inflightJobs[JOB_MEMORY];  // queued or printing (RAM only)
int recentNext = 0;
SemaphoreHandle_t jobsLock;
bool blocked = false;  // config invalid: wait for cloudReconfigure()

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

void rememberJob(const String& id) {
  xSemaphoreTake(jobsLock, portMAX_DELAY);
  recentJobs[recentNext] = id;
  Preferences p;
  p.begin("jobs", false);
  p.putString(String(recentNext).c_str(), id);
  recentNext = (recentNext + 1) % JOB_MEMORY;
  p.putUChar("next", recentNext);
  p.end();
  xSemaphoreGive(jobsLock);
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

int publish(const String& topic, JsonDocument& doc, bool retain) {
  String out;
  serializeJson(doc, out);
  Serial.printf("[cloud] -> %s %s\n", topic.substring(topic.lastIndexOf('/') + 1).c_str(), out.c_str());
  if (!client || !connected) return -1;
  return esp_mqtt_client_publish(client, topic.c_str(), out.c_str(), out.length(), 1, retain ? 1 : 0);
}

int publishEvent(JsonDocument& doc) {
  doc["seq"] = ++eventSeq;
  stampMessage(doc);
  return publish(topicEvent, doc, false);
}

void ack(const char* cmdId, bool ok, const char* error = nullptr, const char* note = nullptr) {
  if (!cmdId || !*cmdId) return;
  JsonDocument doc;
  doc["type"] = "ack";
  doc["cmd_id"] = cmdId;
  doc["ok"] = ok;
  if (error) doc["error"] = error;
  if (note) doc["note"] = note;
  publishEvent(doc);
}

void publishState() {
  JsonDocument doc;
  cloudStateJson(doc);
  publish(topicState, doc, true);
  lastStateMs = millis();
}

void otaStatus(const char* st, const String& version, const char* error) {
  JsonDocument doc;
  doc["type"] = "ota";
  doc["status"] = st;
  doc["version"] = version;
  doc["board"] = SLIP_BOARD;
  if (error) doc["error"] = error;
  publishEvent(doc);
}

void sendPress(const char* press, uint32_t ageMs, bool queued) {
  JsonDocument doc;
  doc["type"] = "button";
  doc["press"] = press;
  doc["queued"] = queued;
  doc["age_ms"] = ageMs;
  lastButtonMsgId = publishEvent(doc);
}

void onConnected() {
  esp_mqtt_client_subscribe(client, topicCmd.c_str(), 1);
  JsonDocument st;
  st["v"] = PROTOCOL_VERSION;
  st["online"] = true;
  st["fw"] = SLIP_FW_VERSION;
  st["board"] = SLIP_BOARD;
  publish(topicStatus, st, true);
  publishState();
  String ver;
  String report = otaTakeReport(ver);
  if (report.length()) otaStatus(report.c_str(), ver, nullptr);
  for (int i = 0; i < pendingCount; i++) sendPress(pending[i].press, millis() - pending[i].atMs, true);
  pendingCount = 0;
}

void mqttEvent(void*, esp_event_base_t, int32_t id, void* data) {
  auto* e = static_cast<esp_mqtt_event_handle_t>(data);
  switch ((esp_mqtt_event_id_t)id) {
    case MQTT_EVENT_CONNECTED:
      connected = true;
      authFailed = false;
      connectCount++;
      break;
    case MQTT_EVENT_DISCONNECTED:
      connected = false;
      break;
    case MQTT_EVENT_PUBLISHED:
      if (e->msg_id == lastButtonMsgId) ledFlash(0xFFFFFF, 1);  // broker received the press
      break;
    case MQTT_EVENT_DATA:
      if (e->current_data_offset != 0 || e->data_len != e->total_data_len) {
        Serial.println("[cloud] command too large, ignored");
        break;
      }
      if (char* copy = (char*)malloc(e->data_len + 1)) {
        memcpy(copy, e->data, e->data_len);
        copy[e->data_len] = 0;
        if (xQueueSend(inbox, &copy, 0) != pdTRUE) free(copy);
      }
      break;
    case MQTT_EVENT_ERROR:
      if (e->error_handle && e->error_handle->error_type == MQTT_ERROR_TYPE_CONNECTION_REFUSED) {
        authFailed = true;
        Serial.printf("[cloud] connection refused, code %d\n", e->error_handle->connect_return_code);
      }
      break;
    default:
      break;
  }
}

void stopClient() {
  if (!client) return;
  esp_mqtt_client_stop(client);
  esp_mqtt_client_destroy(client);
  client = nullptr;
  connected = false;
}

void startClient() {
  uri = settings.mqttUrl;
  if (uri.isEmpty()) { status = "disabled"; return; }
  bool tls = uri.startsWith("mqtts://");
  if (!tls && !uri.startsWith("mqtt://")) { status = "invalid_url"; return; }
  if (tls && !tlsCaPem()) {
    status = "no_ca";
    Serial.println("[cloud] mqtts:// needs a CA in certs/ca.pem; use mqtt:// for local development");
    return;
  }
  esp_mqtt_client_config_t cfg = {};
  cfg.uri = uri.c_str();
  cfg.client_id = settings.deviceId.c_str();
  cfg.username = settings.deviceId.c_str();
  cfg.password = settings.secret.c_str();
  cfg.lwt_topic = topicStatus.c_str();
  cfg.lwt_msg = lwt.c_str();
  cfg.lwt_msg_len = lwt.length();
  cfg.lwt_qos = 1;
  cfg.lwt_retain = 1;
  cfg.keepalive = 30;
  cfg.buffer_size = MQTT_BUFFER_SIZE;
  cfg.out_buffer_size = MQTT_BUFFER_SIZE;
  cfg.reconnect_timeout_ms = 5000;
  cfg.task_stack = 6144;
  if (tls) cfg.cert_pem = tlsCaPem();
  client = esp_mqtt_client_init(&cfg);
  esp_mqtt_client_register_event(client, MQTT_EVENT_ANY, mqttEvent, nullptr);
  esp_mqtt_client_start(client);
  Serial.printf("[cloud] connecting to %s as %s\n", uri.c_str(), settings.deviceId.c_str());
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
    if (job->bitmapUrl.isEmpty() || job->height == 0 || job->height > (uint32_t)PRINT_MAX_ROWS) {
      delete job;
      return ack(id, false, "invalid_bitmap");
    }
  }
  job->text = c["text"] | "";
  if (job->text.length() > PRINT_MAX_TEXT) { delete job; return ack(id, false, "text_too_long"); }
  if (job->bitmapUrl.isEmpty() && job->text.isEmpty()) { delete job; return ack(id, false, "empty_job"); }
  job->feed = constrain((int)(c["feed_lines"] | 3), 0, 20);
  xSemaphoreTake(jobsLock, portMAX_DELAY);
  setInflight(jobId, true);
  xSemaphoreGive(jobsLock);
  if (!printerEnqueue(job)) {
    xSemaphoreTake(jobsLock, portMAX_DELAY);
    setInflight(jobId, false);
    xSemaphoreGive(jobsLock);
    return ack(id, false, "queue_full");
  }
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
  otaStatus("failed", version, err);
  ledSetSystem(LedSystem::None);
}

void cmdConfig(JsonObjectConst c, const char* id) {
  if (c["name"].is<const char*>()) settings.name = String(c["name"].as<const char*>()).substring(0, 32);
  if (c["led_max"].is<int>()) settings.ledMax = constrain(c["led_max"].as<int>(), 0, 255);
  if (c["printer_baud"].is<long>()) {
    long b = c["printer_baud"];
    if (b < 1200 || b > 921600) return ack(id, false, "invalid_baud");
    settings.printerBaud = b;
  }
  JsonObjectConst heat = c["heat"];
  if (!heat.isNull()) {
    settings.heatEnabled = heat["enabled"] | settings.heatEnabled;
    settings.heatDots = constrain((int)(heat["dots"] | settings.heatDots), 0, 255);
    settings.heatTime = constrain((int)(heat["time"] | settings.heatTime), 0, 255);
    settings.heatInterval = constrain((int)(heat["interval"] | settings.heatInterval), 0, 255);
  }
  if (c["button_normally_closed"].is<bool>()) settings.buttonNormallyClosed = c["button_normally_closed"];
  if (c["low_tx_power"].is<bool>()) settings.lowTxPower = c["low_tx_power"];
  settingsSave();
  printerReinit();
  if (settings.lowTxPower) WiFi.setTxPower(WIFI_POWER_8_5dBm);
  ack(id, true);
  publishState();
}
}  // namespace

void cloudHandleCommand(const char* json, size_t len, const char* source) {
  Serial.printf("[cloud] <- (%s) %.*s\n", source, (int)min(len, (size_t)300), json);
  JsonDocument doc;
  if (deserializeJson(doc, json, len)) {
    Serial.println("[cloud] invalid JSON, ignored");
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
  else if (!strcmp(type, "open_portal")) { ack(id, true); netOpenPortal(); }
  else if (!strcmp(type, "reboot")) { ack(id, true); delay(500); ESP.restart(); }
  else ack(id, false, "unknown_type");
}

void cloudBegin() {
  String base = "slip/v1/" + settings.deviceId;
  topicCmd = base + "/cmd";
  topicEvent = base + "/event";
  topicState = base + "/state";
  topicStatus = base + "/status";
  lwt = "{\"v\":1,\"online\":false}";
  inbox = xQueueCreate(8, sizeof(char*));
  jobsLock = xSemaphoreCreateMutex();
  loadRecentJobs();
}

void cloudReconfigure() {
  wantRestart = true;
  blocked = false;
}

bool cloudConnected() { return connected; }

const char* cloudStatus() {
  if (client) return connected ? "connected" : authFailed ? "auth_failed" : "connecting";
  return status;
}

void cloudLoop() {
  bool wifiUp = WiFi.status() == WL_CONNECTED;
  if (wifiUp && !sntpStarted) {
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    sntpStarted = true;
  }
  if (wantRestart) {
    wantRestart = false;
    stopClient();
  }
  if (wifiUp && !client && !blocked) {
    startClient();
    if (!client) blocked = true;  // disabled, invalid_url or no_ca: wait for new settings
  }

  // Clean session: every (re)connect needs a new subscribe, even if the loop
  // was blocked (e.g. OTA download) and never saw the disconnect.
  static uint32_t handledConnects = 0;
  if (connected && connectCount != handledConnects) {
    handledConnects = connectCount;
    onConnected();
  }

  char* msg = nullptr;
  while (xQueueReceive(inbox, &msg, 0) == pdTRUE) {
    cloudHandleCommand(msg, strlen(msg), "mqtt");
    free(msg);
  }

  if (connected) {
    String sig = String(printerPaper()) + (printerBusy() ? "b" : "i");
    if (sig != lastStateSig || millis() - lastStateMs > STATE_HEARTBEAT_MS) {
      lastStateSig = sig;
      publishState();
    }
  }
}

void cloudButton(const char* press) {
  if (connected) {
    sendPress(press, 0, false);
    return;
  }
  ledFlash(0xFF0000, 1);
  if (pendingCount == BUTTON_QUEUE_MAX) {  // drop the oldest
    memmove(&pending[0], &pending[1], sizeof(Press) * (BUTTON_QUEUE_MAX - 1));
    pendingCount--;
  }
  strncpy(pending[pendingCount].press, press, sizeof pending[0].press - 1);
  pending[pendingCount].press[sizeof pending[0].press - 1] = 0;
  pending[pendingCount].atMs = millis();
  pendingCount++;
  Serial.printf("[cloud] offline, button press queued (%d)\n", pendingCount);
}

void cloudJobStatus(const String& jobId, const char* st, const char* error) {
  if (!strcmp(st, "printed")) rememberJob(jobId);
  if (strcmp(st, "printing")) {  // terminal: printed or failed
    xSemaphoreTake(jobsLock, portMAX_DELAY);
    setInflight(jobId, false);
    xSemaphoreGive(jobsLock);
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
  doc["board"] = SLIP_BOARD;
  doc["chip"] = ESP.getChipModel();
  doc["mac"] = WiFi.macAddress();
  doc["ip"] = WiFi.localIP().toString();
  doc["ssid"] = WiFi.SSID();
  doc["rssi"] = WiFi.RSSI();
  doc["free_heap"] = ESP.getFreeHeap();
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
}
