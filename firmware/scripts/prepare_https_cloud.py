"""One-time reproducible extraction of unchanged printer command handlers.

Reads the preserved reference snapshot in the parent repository; never writes it.
The resulting cloud.cpp is normal checked-in firmware source, not build-time codegen.
"""
from pathlib import Path

root = Path(__file__).resolve().parents[1]
source = (root.parent / 'docs/firmware-reference/src/cloud.cpp').read_text(encoding='utf-8')
helpers = source[source.index('void loadRecentJobs()'):source.index('int publish(')]
helpers = helpers.replace('void rememberJob(const String& id)', 'bool rememberJob(const String& id)')
helpers = helpers.replace('  p.putString(String(recentNext).c_str(), id);', '  bool saved = p.putString(String(recentNext).c_str(), id) == id.length();')
helpers = helpers.replace('  p.putUChar("next", recentNext);', '  saved = p.putUChar("next", recentNext) == sizeof(uint8_t) && saved;')
helpers = helpers.replace('  xSemaphoreGive(jobsLock);\n}\n\nenum class JobSeen', '  xSemaphoreGive(jobsLock);\n  return saved;\n}\n\nenum class JobSeen')
commands = source[source.index('// ---- commands ----'):source.index('void cloudBegin()')]
commands = commands.replace('Serial.printf("[cloud] <- (%s) %.*s\\n", source, (int)min(len, (size_t)300), json);', 'Serial.printf("[cloud] command from %s (%u bytes)\\n", source, (unsigned)len);')
commands = commands.replace('job->height > (uint32_t)PRINT_MAX_ROWS', 'job->height > 3900')
commands = commands.replace('  xSemaphoreTake(jobsLock, portMAX_DELAY);\n  setInflight(jobId, true);', '  if (job->bitmapUrl.length() && !tlsAllowedUrl(job->bitmapUrl)) { delete job; return ack(id, false, "invalid_url"); }\n  if (!httpReservePrint(jobId)) { delete job; return ack(id, false, "event_storage_full"); }\n  xSemaphoreTake(jobsLock, portMAX_DELAY);\n  setInflight(jobId, true);')
commands = commands.replace('  if (!printerEnqueue(job)) {', '  if (!printerEnqueue(job)) {\n    httpCancelPrint(jobId);')
tail = source[source.index('void cloudJobStatus('):]
tail = tail.replace('  if (!strcmp(st, "printed")) rememberJob(jobId);', '  if (!strcmp(st, "printed") && !rememberJob(jobId)) { httpMarkStorageFault(); return; }')
prefix = '''#include "cloud.h"
#include <Preferences.h>
#include <WiFi.h>
#include <time.h>
#include "led.h"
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
'''
wrappers = '''int publishEvent(JsonDocument& doc) { return httpQueueEvent(doc) ? 1 : -1; }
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
'''
lifecycle = '''void cloudBegin() {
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
void cloudLoop() { httpTransportLoop(); }
void cloudButton(const char* press) {
  JsonDocument doc;
  doc["type"] = "button"; doc["press"] = press;
  doc["queued"] = !cloudConnected(); doc["age_ms"] = 0;
  if (!cloudConnected()) ledFlash(0xFF0000, 1);
  publishEvent(doc);
}
'''
(root / 'src/cloud.cpp').write_text(prefix + helpers + wrappers + commands + lifecycle + tail, encoding='utf-8')
