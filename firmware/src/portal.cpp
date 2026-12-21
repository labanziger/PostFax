#include "portal.h"
#include <StreamString.h>
#include <Update.h>
#include <WiFi.h>
#include "logbuf.h"
#include "ota.h"
#include "settings.h"

extern volatile uint32_t g_loopBeat;

namespace {
WiFiManager* manager = nullptr;
String ap, menu;

#if CONFIG_IDF_TARGET_ESP32C3
constexpr uint8_t OurChip = 5;
#elif CONFIG_IDF_TARGET_ESP32S3
constexpr uint8_t OurChip = 9;
#else
constexpr uint8_t OurChip = 0;
#endif

String esc(const String& in) {
  String out;
  out.reserve(in.length() + 8);
  for (char c : in) {
    if (c == '<') out += "&lt;";
    else if (c == '>') out += "&gt;";
    else if (c == '&') out += "&amp;";
    else if (c == '\'') out += "&#39;";
    else if (c == '"') out += "&quot;";
    else out += c;
  }
  return out;
}

String serverHost() {
  String host = settings.mqttUrl;
  if (host.startsWith("https://")) host.remove(0, 8);
  return host;
}

String page(const String& title, const String& body) {
  String head = FPSTR(HTTP_HEAD_START);
  head.replace(FPSTR(T_v), title);
  String end = FPSTR(HTTP_HEAD_END);
  end.replace(FPSTR(T_c), "");
  return head + FPSTR(HTTP_STYLE) + end + "<h1>" + title + "</h1>" + body + FPSTR(HTTP_BACKBTN) + FPSTR(HTTP_END);
}

void send(const String& html) { manager->server->send(200, "text/html", html); }

const char* resetName(esp_reset_reason_t r) {
  switch (r) {
    case ESP_RST_POWERON: return "stroom aan";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "crash";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "spanningsdip";
    case ESP_RST_EXT: return "reset-knop";
    default: return "onbekend";
  }
}

void handleInfo() {
  uint32_t mins = millis() / 60000;
  String saved = manager->getWiFiSSID();
  auto row = [](const char* k, const String& v) { return String("<dt>") + k + "</dt><dd>" + esc(v) + "</dd>"; };
  String body = "<p class='note'>Geef dit door aan wie je helpt. Op de site staat hetzelfde bij Printer &rarr; Voor probleemoplossing.</p><dl>";
  body += row("Naam", settings.name);
  body += row("Printer-id", settings.deviceId);
  body += row("Firmware", SLIP_FW_VERSION);
  body += row("Board", SLIP_BOARD);
  body += row("MAC", WiFi.macAddress());
  body += row("Hotspot", ap);
  body += row("Opgeslagen wifi", saved.length() ? saved : String("geen"));
  body += row("Server", serverHost());
  body += row("Aan sinds", String(mins / 60) + " uur " + String(mins % 60) + " min");
  body += row("Laatste herstart", resetName(esp_reset_reason()));
  body += row("Vrij geheugen", String(ESP.getFreeHeap() / 1024) + " kB");
  body += "</dl><a class='btn alt' href='/logs.txt'>Logboek downloaden</a>";
  send(page("Printerinfo", body));
}

void handleLogs() {
  StreamString text;
  text.printf("PostFax-logboek van %s (%s), firmware %s op %s\n", settings.name.c_str(), settings.deviceId.c_str(),
              SLIP_FW_VERSION, SLIP_BOARD);
  text.print("De laatste regels uit het geheugen van de printer. Tijden in UTC, of seconden geleden.\n\n");
  logDump(text);
  manager->server->sendHeader("Content-Disposition", String("attachment; filename=postfax-logboek-") + settings.deviceId + ".txt");
  manager->server->send(200, "text/plain; charset=utf-8", text);
}

void handleUpdatePage() {
  String body = FPSTR(HTTP_UPDATE);
  body += "<div class='msg P'>Alleen een PostFax-bestand voor <b>" SLIP_BOARD "</b>. Een verkeerd bestand weigert hij. "
          "Komt de nieuwe firmware niet binnen een paar minuten online, dan gaat hij vanzelf terug naar deze versie (" SLIP_FW_VERSION ").</div>"
          "<form method='POST' action='/u' enctype='multipart/form-data'><label for='f'>Firmwarebestand (.bin)</label>"
          "<input id='f' type='file' name='update' accept='.bin,application/octet-stream' required>"
          "<button type='submit'>Installeren</button></form><p class='note'>Niet uitzetten tijdens het installeren. Lukt kiezen niet "
          "in dit venster? Open <b>http://192.168.4.1/update</b> in je browser.</p>";
  send(page("Firmware", body));
}

// ---- Firmware upload: check that it is PostFax firmware for this board while it streams in. ----
struct Upload {
  bool started = false, found = false;
  String error, version, board;
  size_t total = 0;
  uint8_t tail[96];
  size_t tailLen = 0;
} up;
uint8_t scan[sizeof(up.tail) + HTTP_UPLOAD_BUFLEN];

void fail(const String& why) {
  if (!up.error.length()) up.error = why;
  if (up.started) { Update.abort(); up.started = false; }
}

// The firmware embeds "POSTFAX-FW|<version>|<board>|" (main.cpp). Search the new bytes plus
// the end of the previous chunk, so a marker split across two chunks is found too.
void findMarker(const uint8_t* data, size_t len) {
  static const char marker[] = "POSTFAX-FW|";
  const size_t m = sizeof marker - 1;
  memcpy(scan, up.tail, up.tailLen);
  memcpy(scan + up.tailLen, data, len);
  size_t n = up.tailLen + len;
  for (size_t i = 0; !up.found && i + m <= n; i++) {
    if (memcmp(scan + i, marker, m)) continue;
    size_t a = i + m, b = a;
    while (b < n && b - a < 33 && scan[b] != '|') b++;
    size_t c = b + 1;
    while (c < n && c - b < 33 && scan[c] != '|') c++;
    if (c >= n || scan[b] != '|' || scan[c] != '|') break;  // cut off: the tail keeps it for the next chunk
    char part[34];
    memcpy(part, scan + a, b - a);
    part[b - a] = 0;
    up.version = part;
    memcpy(part, scan + b + 1, c - b - 1);
    part[c - b - 1] = 0;
    up.board = part;
    up.found = true;
  }
  size_t keep = n < sizeof up.tail ? n : sizeof up.tail;
  memcpy(up.tail, scan + n - keep, keep);
  up.tailLen = keep;
}

void handleUploadChunk() {
  HTTPUpload& u = manager->server->upload();
  g_loopBeat = millis();  // the upload runs inside one loop pass
  if (u.status == UPLOAD_FILE_START) {
    up = Upload();
    logf('i', "Firmware-upload via de hotspot: %s.", u.filename.c_str());
    if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) return fail("Er is geen ruimte voor een update.");
    up.started = true;
  } else if (u.status == UPLOAD_FILE_WRITE) {
    if (up.error.length()) return;
    if (up.total == 0 && (u.currentSize < 16 || u.buf[0] != 0xE9 || u.buf[12] != OurChip))
      return fail("Dit is geen firmware voor deze printer (" SLIP_BOARD ").");
    findMarker(u.buf, u.currentSize);
    if (up.found && up.board != SLIP_BOARD) return fail("Dit bestand is voor " + up.board + "; deze printer is " SLIP_BOARD ".");
    if (Update.write(u.buf, u.currentSize) != u.currentSize) return fail("Wegschrijven mislukte.");
    up.total += u.currentSize;
  } else if (u.status == UPLOAD_FILE_END) {
    if (up.error.length()) return;
    if (!up.found) return fail("Dit is geen PostFax-firmware.");
    if (!Update.end(true)) { up.started = false; return fail(String("Het bestand is niet in orde (") + Update.errorString() + ")."); }
    up.started = false;
  } else if (u.status == UPLOAD_FILE_ABORTED) {
    fail("De upload werd onderbroken.");
  }
}

void handleUploadDone() {
  if (up.error.length() || !up.found || up.started) {
    if (up.started) { Update.abort(); up.started = false; }
    logf('w', "Firmware-upload geweigerd: %s", up.error.c_str());
    send(page("Firmware", String(FPSTR(HTTP_UPDATE_FAIL)) + "<p>" + esc(up.error.length() ? up.error : String("Onbekende fout.")) + "</p>"));
    return;
  }
  otaMarkPending(up.version);
  logf('i', "Firmware %s geïnstalleerd via de hotspot (%u bytes); herstart op proef.", up.version.c_str(), (unsigned)up.total);
  send(page("Firmware", String(FPSTR(HTTP_UPDATE_SUCCESS)) + "<p>Versie " + esc(up.version) + ". Hij gaat daarna vanzelf online met je wifi. Zet je telefoon terug op je eigen wifi.</p>"));
  delay(1000);
  ESP.restart();
}
}  // namespace

const char* portalMenuHtml(const String& apName) {
  menu = "<ol class='steps'>"
         "<li><span><b>Tik op Wifi kiezen</b> en kies je eigen netwerk.</span></li>"
         "<li><span><b>Vul het wachtwoord in</b> en tik op Opslaan.</span></li>"
         "<li><span><b>Klaar.</b> De led gaat uit en de printer is online. Zet je telefoon terug op je eigen wifi.</span></li></ol>"
         "<a class='btn' href='/wifi'>Wifi kiezen</a>"
         "<p class='note'>Alleen 2,4 GHz-wifi werkt. Licht, nachtrust en alle andere instellingen staan op <b>" +
         esc(serverHost()) +
         "</b>, bij Printer.</p>"
         "<p class='note'>Per ongeluk hier? Houd de knop van de printer 2 tellen vast: hij gaat terug naar het oude wifi.</p>"
         "<details><summary>Geavanceerd</summary><p class='note'>Alleen nodig als iemand je helpt met een probleem.</p>"
         "<a class='btn alt' href='/info'>Printerinfo</a>"
         "<a class='btn alt' href='/logs.txt'>Logboek downloaden</a>"
         "<a class='btn alt' href='/param'>Server en zendvermogen</a>"
         "<a class='btn alt' href='/update'>Firmware installeren</a></details>";
  (void)apName;
  return menu.c_str();
}

void portalInstallRoutes(WiFiManager& wm, const String& apName) {
  manager = &wm;
  ap = apName;
  // WebServer uses the first handler that matches, and this runs before WiFiManager adds its own.
  wm.setWebServerCallback([]() {
    auto& s = *manager->server;
    s.on("/info", HTTP_GET, handleInfo);
    s.on("/logs.txt", HTTP_GET, handleLogs);
    s.on("/update", HTTP_GET, handleUpdatePage);
    s.on("/u", HTTP_POST, handleUploadDone, handleUploadChunk);
    s.on("/erase", []() { manager->server->sendHeader("Location", "/"); manager->server->send(302, "text/plain", ""); });
  });
}
