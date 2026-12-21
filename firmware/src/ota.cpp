#include "ota.h"
#include <HTTPClient.h>
#include <Preferences.h>
#include <Update.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_ota_ops.h>
#include <esp_partition.h>
#include <mbedtls/sha256.h>
#include <mbedtls/version.h>
#include "logbuf.h"
#include "slip_config.h"
#include "tls.h"

// Keep the Arduino core from marking a freshly updated image valid at boot;
// we do that ourselves once the cloud is reachable.
extern "C" bool verifyRollbackLater() { return true; }

namespace {
Preferences prefs;
bool validating = false;
// M4: only time with Wi-Fi counts toward the trial, so a router hiccup right after an
// update no longer rolls back a good build. A wall-clock ceiling stays: a build that
// cannot bring up Wi-Fi at all must still roll back without a USB cable.
uint32_t validateCeilingMs = 0, validateConnectedMs = 0, validateTickMs = 0;
bool running = false;

void rollbackAndRestart() {
  prefs.begin("ota", false);
  String prev = prefs.getString("prev", "");
  String ver = prefs.getString("ver", "");
  prefs.putBool("pend", false);
  prefs.putString("report", "rolled_back");
  prefs.putString("rver", ver);
  prefs.end();
  const esp_partition_t* p =
      esp_partition_find_first(ESP_PARTITION_TYPE_APP, ESP_PARTITION_SUBTYPE_ANY, prev.c_str());
  logf('w', "Firmware %s kwam niet bij de cloud: terug naar de vorige versie (%s).", ver.c_str(), prev.c_str());
  if (p) esp_ota_set_boot_partition(p);
  delay(100);
  esp_restart();
}

bool sha256Matches(const uint8_t digest[32], const String& hex) {
  if (hex.length() != 64) return false;
  for (int i = 0; i < 32; i++) {
    char b[3];
    snprintf(b, sizeof b, "%02x", digest[i]);
    if (tolower(hex[i * 2]) != b[0] || tolower(hex[i * 2 + 1]) != b[1]) return false;
  }
  return true;
}
}  // namespace

void otaBootCheck() {
  const esp_partition_t* runningPart = esp_ota_get_running_partition();
  prefs.begin("ota", false);
  bool pend = prefs.getBool("pend", false);
  if (!pend) {
    prefs.end();
    esp_ota_mark_app_valid_cancel_rollback();
    return;
  }
  String prev = prefs.getString("prev", "");
  if (prev == runningPart->label) {  // the bootloader already reverted the update
    logf('w', "Update naar %s teruggedraaid: die start niet.", prefs.getString("ver", "").c_str());
    prefs.putBool("pend", false);
    prefs.putString("report", "rolled_back");
    prefs.putString("rver", prefs.getString("ver", ""));
    prefs.end();
    return;
  }
  uint8_t tries = prefs.getUChar("tries", 0) + 1;
  prefs.putUChar("tries", tries);
  prefs.end();
  logf('i', "Nieuwe firmware %s op proef, start %u van %d.", SLIP_FW_VERSION, tries, OTA_MAX_BOOT_TRIES);
  if (tries > OTA_MAX_BOOT_TRIES) rollbackAndRestart();
  validating = true;
  validateTickMs = millis();
  validateConnectedMs = 0;
  validateCeilingMs = validateTickMs + OTA_VALIDATE_CEILING_MS;
}

void otaLoop(bool cloudConnected) {
  if (!validating) return;
  if (cloudConnected) {
    validating = false;
    esp_ota_mark_app_valid_cancel_rollback();
    prefs.begin("ota", false);
    prefs.putBool("pend", false);
    prefs.putString("report", "success");
    prefs.putString("rver", prefs.getString("ver", ""));
    prefs.end();
    logf('i', "Nieuwe firmware %s bevestigd: de cloud is bereikbaar.", SLIP_FW_VERSION);
  } else {
    uint32_t now = millis();
    if (WiFi.status() == WL_CONNECTED) validateConnectedMs += now - validateTickMs;
    validateTickMs = now;
    if (validateConnectedMs >= OTA_VALIDATE_TIMEOUT_MS || (int32_t)(now - validateCeilingMs) >= 0) rollbackAndRestart();
  }
}

bool otaInProgress() { return running; }

String otaTakeReport(String& version) {
  prefs.begin("ota", false);
  String r = prefs.getString("report", "");
  version = prefs.getString("rver", "");
  if (r.length()) prefs.remove("report");
  prefs.end();
  return r;
}

void otaMarkPending(const String& version) {
  prefs.begin("ota", false);
  prefs.putBool("pend", true);
  prefs.putUChar("tries", 0);
  prefs.putString("ver", version);
  prefs.putString("prev", esp_ota_get_running_partition()->label);
  prefs.end();
}

const char* otaRun(const String& url, const String& sha256, uint32_t size, const String& version,
                   OtaStatusFn onStatus) {
  if (sha256.length() != 64) return "invalid_sha256";
  if (WiFi.status() != WL_CONNECTED) return "no_wifi";

  if (!tlsAllowedUrl(url)) return "invalid_url";
  TlsLock tls(60000);  // the cloud poll waits until the image is in flash
  if (!tls.held()) return "tls_busy";
  WiFiClientSecure secure;
  if (!tlsConfigure(secure)) return "tls_not_ready";
  WiFiClient* client = &secure;
  logf('i', "Firmware %s downloaden (%u bytes).", version.c_str(), (unsigned)size);

  running = true;
  onStatus("downloading", version, nullptr);
  HTTPClient http;
  http.setTimeout(20000);
  http.useHTTP10(true);  // no chunked encoding: the raw stream is the file
  http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
  const char* responseHeaders[] = {"Content-Encoding", "Transfer-Encoding"};
  http.collectHeaders(responseHeaders, 2);
  if (!http.begin(*client, url)) { running = false; return "download_failed"; }
  http.addHeader("Accept-Encoding", "identity");
  if (http.GET() != 200) { http.end(); running = false; return "download_failed"; }
  int len = http.getSize();
  String encoding = http.header("Content-Encoding");
  if (len <= 0 || (size && (uint32_t)len != size) || http.header("Transfer-Encoding").length() || (encoding.length() && encoding != "identity")) { http.end(); running = false; return "size_mismatch"; }
  if (!Update.begin(len, U_FLASH)) { http.end(); running = false; return "no_space"; }

  mbedtls_sha256_context ctx;
  mbedtls_sha256_init(&ctx);
#if MBEDTLS_VERSION_NUMBER >= 0x03000000
  mbedtls_sha256_starts(&ctx, 0);
#else
  mbedtls_sha256_starts_ret(&ctx, 0);
#endif

  WiFiClient* stream = http.getStreamPtr();
  static uint8_t buf[2048];
  int remaining = len;
  const char* err = nullptr;
  while (remaining > 0) {
    size_t want = min(remaining, (int)sizeof buf);
    size_t n = tlsReadFully(*stream, buf, want, 20000);
    if (n == 0) {
      err = "download_incomplete";
      logf('w', "Firmware-download gestopt na %u van %u bytes.", (unsigned)(len - remaining), (unsigned)len);
      break;
    }
#if MBEDTLS_VERSION_NUMBER >= 0x03000000
    mbedtls_sha256_update(&ctx, buf, n);
#else
    mbedtls_sha256_update_ret(&ctx, buf, n);
#endif
    if (Update.write(buf, n) != n) { err = "flash_write_failed"; break; }
    remaining -= n;
    g_loopBeat = millis();
  }
  http.end();

  uint8_t digest[32];
#if MBEDTLS_VERSION_NUMBER >= 0x03000000
  mbedtls_sha256_finish(&ctx, digest);
#else
  mbedtls_sha256_finish_ret(&ctx, digest);
#endif
  mbedtls_sha256_free(&ctx);

  if (!err) {
    onStatus("verifying", version, nullptr);
    if (!sha256Matches(digest, sha256)) err = "sha256_mismatch";
  }
  if (err) {
    Update.abort();
    running = false;
    return err;
  }
  if (!Update.end(true)) {  // also verifies the image header and chip type
    running = false;
    return "image_invalid";
  }

  otaMarkPending(version);
  onStatus("rebooting", version, nullptr);
  delay(500);
  esp_restart();
  return nullptr;
}
