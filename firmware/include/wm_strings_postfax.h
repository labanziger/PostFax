/**
 * The printer's hotspot page in Dutch and in the PostFax style. It replaces WiFiManager's
 * own wm_strings_en.h through the build flag WM_STRINGS_FILE (platformio.ini), so it must
 * define every string the library uses. Based on wm_strings_en.h of WiFiManager 2.0.17
 * by tzapu and tablatronix (MIT licence).
 *
 * The page does one thing: choose Wi-Fi. Everything else is on the website. Printer info,
 * the log and firmware upload sit under "Geavanceerd" (portal.cpp); erasing is not offered.
 */
#ifndef _WM_STRINGS_POSTFAX_H_
#define _WM_STRINGS_POSTFAX_H_

#include "wm_consts_en.h"  // routes and tokens, not user-visible

const char WM_LANGUAGE[] PROGMEM = "nl-NL";

const char HTTP_HEAD_START[] PROGMEM = "<!DOCTYPE html>"
"<html lang='nl'><head>"
"<meta name='format-detection' content='telephone=no'>"
"<meta charset='UTF-8'>"
"<meta name='viewport' content='width=device-width,initial-scale=1'/>"
"<title>{v}</title>";

const char HTTP_SCRIPT[] PROGMEM = "<script>function c(l){"
"document.getElementById('s').value=l.getAttribute('data-ssid')||l.innerText||l.textContent;"
"p=l.nextElementSibling.classList.contains('l');"
"document.getElementById('p').disabled=!p;"
"if(p)document.getElementById('p').focus();};"
"function f(){var x=document.getElementById('p');x.type==='password'?x.type='text':x.type='password';}"
"</script>";

const char HTTP_HEAD_END[] PROGMEM = "</head><body class='{c}'><div class='wrap'><div class='brand'>POSTFAX</div>";

const char HTTP_ROOT_MAIN[] PROGMEM = "<h1>{t}</h1><p class='ap'>Hotspot <b>{v}</b></p>";

const char* const HTTP_PORTAL_MENU[] PROGMEM = {
"<a class='btn' href='/wifi'>Wifi kiezen</a>\n",              // MENU_WIFI
"<a class='btn' href='/0wifi'>Wifi intypen</a>\n",            // MENU_WIFINOSCAN
"<a class='btn alt' href='/info'>Printerinfo</a>\n",           // MENU_INFO
"<a class='btn alt' href='/param'>Server</a>\n",               // MENU_PARAM
"<a class='btn alt' href='/close'>Sluiten</a>\n",              // MENU_CLOSE
"<a class='btn alt' href='/restart'>Herstarten</a>\n",         // MENU_RESTART
"<a class='btn alt' href='/exit'>Klaar</a>\n",                 // MENU_EXIT
"",                                                            // MENU_ERASE: never offered
"<a class='btn alt' href='/update'>Firmware installeren</a>\n",// MENU_UPDATE
"<hr>"                                                         // MENU_SEP
};

const char HTTP_PORTAL_OPTIONS[] PROGMEM = "";
const char HTTP_ITEM_QI[] PROGMEM = "<div role='img' aria-label='{r}%' title='{r}%' class='q q-{q} {i} {h}'></div>";
const char HTTP_ITEM_QP[] PROGMEM = "<div class='q {h}'>{r}%</div>";
const char HTTP_ITEM[] PROGMEM = "<div class='net'><a href='#p' onclick='c(this)' data-ssid='{V}'>{v}</a>{qi}{qp}</div>";

const char HTTP_FORM_START[] PROGMEM = "<form method='POST' action='{v}'>";
const char HTTP_FORM_WIFI[] PROGMEM = "<label for='s'>Netwerk</label><input id='s' name='s' maxlength='32' autocorrect='off' autocapitalize='none' placeholder='{v}'>"
"<label for='p'>Wachtwoord</label><input id='p' name='p' maxlength='64' type='password' placeholder='{p}'>"
"<label class='chk'><input type='checkbox' id='showpass' onclick='f()'> Toon wachtwoord</label>";
const char HTTP_FORM_WIFI_END[] PROGMEM = "";
const char HTTP_FORM_STATIC_HEAD[] PROGMEM = "<hr>";
const char HTTP_FORM_END[] PROGMEM = "<button type='submit'>Opslaan</button></form>";
const char HTTP_FORM_LABEL[] PROGMEM = "<label for='{i}'>{t}</label>";
const char HTTP_FORM_PARAM_HEAD[] PROGMEM = "<hr>";
const char HTTP_FORM_PARAM[] PROGMEM = "<input id='{i}' name='{n}' maxlength='{l}' value='{v}' {c}>\n";  // keep the newline

const char HTTP_SCAN_LINK[] PROGMEM = "<form action='/wifi?refresh=1' method='POST'><button class='alt' name='refresh' value='1'>Opnieuw zoeken</button></form>";
const char HTTP_SAVED[] PROGMEM = "<div class='msg S'><b>Opgeslagen.</b><br/>De printer verbindt nu met je wifi. Lukt het? Dan gaat de led uit, verdwijnt dit netwerk en is hij zo online. Zet je telefoon terug op je eigen wifi.<br/><br/><b>Ademt de led weer blauw?</b> Dan lukte het niet. Verbind opnieuw met deze hotspot en controleer het wachtwoord.</div>";
const char HTTP_PARAMSAVED[] PROGMEM = "<div class='msg S'>Opgeslagen.</div>";
const char HTTP_END[] PROGMEM = "</div></body></html>";
const char HTTP_ERASEBTN[] PROGMEM = "";
const char HTTP_UPDATEBTN[] PROGMEM = "<a class='btn alt' href='/update'>Firmware installeren</a>";
const char HTTP_BACKBTN[] PROGMEM = "<a class='back' href='/'>&larr; Terug</a>";

const char HTTP_STATUS_ON[] PROGMEM = "<div class='msg S'><b>Verbonden</b> met {v}</div>";
const char HTTP_STATUS_OFF[] PROGMEM = "<div class='msg {c}'><b>Niet verbonden</b> met {v}{r}</div>";
const char HTTP_STATUS_OFFPW[] PROGMEM = "<br/>Het wachtwoord klopt niet.";
const char HTTP_STATUS_OFFNOAP[] PROGMEM = "<br/>Dit netwerk is niet gevonden. Is het 2,4 GHz en dichtbij?";
const char HTTP_STATUS_OFFFAIL[] PROGMEM = "<br/>Verbinden lukte niet.";
const char HTTP_STATUS_NONE[] PROGMEM = "<div class='msg'>Nog geen wifi gekozen.</div>";
const char HTTP_BR[] PROGMEM = "<br/>";

// PostFax: cream paper, ink borders, hard shadows. System fonts only: no room for a web font.
const char HTTP_STYLE[] PROGMEM = "<style>"
"*{box-sizing:border-box}body{margin:0;background:#f2ecd9;color:#202020;font:16px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}"
".wrap{max-width:460px;margin:0 auto;padding:18px 18px 40px}"
".brand{font:900 1.6rem/1 Impact,'Arial Black',sans-serif;letter-spacing:-.04em;border-bottom:2px solid #202020;padding-bottom:10px;margin-bottom:18px}"
"h1,h3{font:900 2.4rem/.95 Impact,'Arial Black',sans-serif;text-transform:uppercase;margin:6px 0 6px}h3{font-size:1.3rem;margin-top:22px}"
".ap{margin:0 0 18px;font:700 .85rem ui-monospace,Menlo,Consolas,monospace}"
"ol.steps{list-style:none;counter-reset:s;padding:0;margin:0 0 18px}ol.steps li{counter-increment:s;display:flex;gap:12px;margin:0 0 12px}"
"ol.steps li:before{content:counter(s);flex:0 0 30px;height:30px;border-radius:50%;background:#2455d6;color:#fff;border:2px solid #202020;display:flex;align-items:center;justify-content:center;font:900 1rem Impact,sans-serif}"
"a{color:#202020;font-weight:700}"
".btn,button{display:block;width:100%;text-align:center;text-decoration:none;cursor:pointer;margin:10px 0;padding:13px 16px;font:700 1.05rem system-ui,sans-serif;background:#e84335;color:#202020;border:2px solid #202020;box-shadow:3px 3px 0 #202020;border-radius:0}"
".btn.alt,button.alt{background:#fffdf6;font-size:.95rem;padding:10px 14px}button:active,.btn:active{transform:translate(2px,2px);box-shadow:none}"
"label{display:block;font:700 .78rem ui-monospace,Menlo,monospace;text-transform:uppercase;letter-spacing:.04em;margin:14px 0 6px}"
"label.chk{text-transform:none;font:600 .9rem system-ui,sans-serif;display:flex;gap:8px;align-items:center}"
"input{display:block;width:100%;padding:11px;font-size:1rem;border:2px solid #202020;background:#fffdf6;border-radius:0}input[type=checkbox]{display:inline;width:20px;height:20px}"
".net{display:flex;align-items:center;justify-content:space-between;gap:8px;background:#fffdf6;border:2px solid #202020;margin:0 0 6px;padding:2px 8px}.net a{flex:1;padding:9px 2px;text-decoration:none;overflow-wrap:anywhere}"
".q{height:16px;margin:0;padding:0 5px;text-align:right;min-width:38px}.q.q-0:after{background-position-x:0}.q.q-1:after{background-position-x:-16px}.q.q-2:after{background-position-x:-32px}.q.q-3:after{background-position-x:-48px}.q.q-4:after{background-position-x:-64px}.q.l:before{background-position-x:-80px;padding-right:5px}.q:after,.q:before{content:'';width:16px;height:16px;display:inline-block;background-repeat:no-repeat;background-position:16px 0;"
"background-image:url('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAAAQCAMAAADeZIrLAAAAJFBMVEX///8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADHJj5lAAAAC3RSTlMAIjN3iJmqu8zd7vF8pzcAAABsSURBVHja7Y1BCsAwCASNSVo3/v+/BUEiXnIoXkoX5jAQMxTHzK9cVSnvDxwD8bFx8PhZ9q8FmghXBhqA1faxk92PsxvRc2CCCFdhQCbRkLoAQ3q/wWUBqG35ZxtVzW4Ed6LngPyBU2CobdIDQ5oPWI5nCUwAAAAASUVORK5CYII=')}"
".msg{padding:14px 16px;margin:16px 0;border:2px solid #202020;background:#fffdf6;box-shadow:3px 3px 0 #202020}.msg.S{background:#79c9b0}.msg.D{background:#f1a5ba}.msg.P{background:#f5d34e}"
".note{font-size:.9rem;color:#59574f}"
"details{margin-top:28px;border-top:2px dashed #202020;padding-top:6px}summary{cursor:pointer;font:700 .85rem ui-monospace,Menlo,monospace;text-transform:uppercase;padding:10px 0;color:#59574f}"
"dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;background:#fffdf6;border:2px solid #202020;padding:12px;font-size:.88rem}dt{font-weight:700}dd{margin:0;overflow-wrap:anywhere;font-family:ui-monospace,Menlo,monospace}"
"hr{border:0;border-top:2px dashed #202020;margin:18px 0}.back{display:inline-block;margin-top:18px}.h{display:none}"
"</style>";

const char HTTP_HELP[] PROGMEM = "";

const char HTTP_UPDATE[] PROGMEM = "<p>Gebruik dit alleen als iemand je een firmwarebestand stuurde. Updates komen normaal vanzelf.</p>";
const char HTTP_UPDATE_FAIL[] PROGMEM = "<div class='msg D'><b>Installeren mislukt.</b><br/>De printer draait gewoon verder op de oude firmware.</div>";
const char HTTP_UPDATE_SUCCESS[] PROGMEM = "<div class='msg S'><b>Geïnstalleerd.</b><br/>De printer herstart nu.</div>";

// The library's own info page is replaced by portal.cpp; these only keep it compiling.
#ifdef ESP32
const char HTTP_INFO_esphead[] PROGMEM = "<h3>esp32</h3><dl>";
const char HTTP_INFO_chiprev[] PROGMEM = "<dt>Chip rev</dt><dd>{1}</dd>";
const char HTTP_INFO_lastreset[] PROGMEM = "<dt>Laatste herstart</dt><dd>CPU0: {1}<br/>CPU1: {2}</dd>";
const char HTTP_INFO_aphost[] PROGMEM = "<dt>Hostnaam</dt><dd>{1}</dd>";
const char HTTP_INFO_psrsize[] PROGMEM = "<dt>PSRAM</dt><dd>{1} bytes</dd>";
const char HTTP_INFO_temp[] PROGMEM = "<dt>Temperatuur</dt><dd>{1} &deg;C</dd>";
const char HTTP_INFO_hall[] PROGMEM = "<dt>Hall</dt><dd>{1}</dd>";
#else
const char HTTP_INFO_esphead[] PROGMEM = "<h3>esp8266</h3><dl>";
const char HTTP_INFO_fchipid[] PROGMEM = "<dt>Flash chip ID</dt><dd>{1}</dd>";
const char HTTP_INFO_corever[] PROGMEM = "<dt>Core</dt><dd>{1}</dd>";
const char HTTP_INFO_bootver[] PROGMEM = "<dt>Boot</dt><dd>{1}</dd>";
const char HTTP_INFO_lastreset[] PROGMEM = "<dt>Laatste herstart</dt><dd>{1}</dd>";
const char HTTP_INFO_flashsize[] PROGMEM = "<dt>Flash</dt><dd>{1} bytes</dd>";
#endif
const char HTTP_INFO_memsmeter[] PROGMEM = "<br/><progress value='{1}' max='{2}'></progress></dd>";
const char HTTP_INFO_memsketch[] PROGMEM = "<dt>Programma</dt><dd>{1} / {2}";
const char HTTP_INFO_freeheap[] PROGMEM = "<dt>Vrij geheugen</dt><dd>{1} bytes</dd>";
const char HTTP_INFO_wifihead[] PROGMEM = "</dl><h3>Wifi</h3><dl>";
const char HTTP_INFO_uptime[] PROGMEM = "<dt>Aan sinds</dt><dd>{1} min {2} s</dd>";
const char HTTP_INFO_chipid[] PROGMEM = "<dt>Chip ID</dt><dd>{1}</dd>";
const char HTTP_INFO_idesize[] PROGMEM = "<dt>Flash</dt><dd>{1} bytes</dd>";
const char HTTP_INFO_sdkver[] PROGMEM = "<dt>SDK</dt><dd>{1}</dd>";
const char HTTP_INFO_cpufreq[] PROGMEM = "<dt>CPU</dt><dd>{1} MHz</dd>";
const char HTTP_INFO_apip[] PROGMEM = "<dt>Hotspot-IP</dt><dd>{1}</dd>";
const char HTTP_INFO_apmac[] PROGMEM = "<dt>Hotspot-MAC</dt><dd>{1}</dd>";
const char HTTP_INFO_apssid[] PROGMEM = "<dt>Hotspot</dt><dd>{1}</dd>";
const char HTTP_INFO_apbssid[] PROGMEM = "<dt>BSSID</dt><dd>{1}</dd>";
const char HTTP_INFO_stassid[] PROGMEM = "<dt>Wifi</dt><dd>{1}</dd>";
const char HTTP_INFO_staip[] PROGMEM = "<dt>IP</dt><dd>{1}</dd>";
const char HTTP_INFO_stagw[] PROGMEM = "<dt>Gateway</dt><dd>{1}</dd>";
const char HTTP_INFO_stasub[] PROGMEM = "<dt>Subnet</dt><dd>{1}</dd>";
const char HTTP_INFO_dnss[] PROGMEM = "<dt>DNS</dt><dd>{1}</dd>";
const char HTTP_INFO_host[] PROGMEM = "<dt>Hostnaam</dt><dd>{1}</dd>";
const char HTTP_INFO_stamac[] PROGMEM = "<dt>MAC</dt><dd>{1}</dd>";
const char HTTP_INFO_conx[] PROGMEM = "<dt>Verbonden</dt><dd>{1}</dd>";
const char HTTP_INFO_autoconx[] PROGMEM = "<dt>Automatisch verbinden</dt><dd>{1}</dd>";
const char HTTP_INFO_aboutver[] PROGMEM = "<dt>WiFiManager</dt><dd>{1}</dd>";
const char HTTP_INFO_aboutarduino[] PROGMEM = "<dt>Arduino</dt><dd>{1}</dd>";
const char HTTP_INFO_aboutsdk[] PROGMEM = "<dt>ESP-IDF</dt><dd>{1}</dd>";
const char HTTP_INFO_aboutdate[] PROGMEM = "<dt>Gebouwd</dt><dd>{1}</dd>";

const char S_brand[] PROGMEM = "PostFax";
const char S_debugPrefix[] PROGMEM = "*wm:";
const char S_y[] PROGMEM = "Ja";
const char S_n[] PROGMEM = "Nee";
const char S_enable[] PROGMEM = "Aan";
const char S_disable[] PROGMEM = "Uit";
const char S_GET[] PROGMEM = "GET";
const char S_POST[] PROGMEM = "POST";
const char S_NA[] PROGMEM = "Onbekend";
const char S_passph[] PROGMEM = "********";
const char S_titlewifisaved[] PROGMEM = "Opgeslagen";
const char S_titlewifisettings[] PROGMEM = "Opgeslagen";
const char S_titlewifi[] PROGMEM = "Kies je wifi";
const char S_titleinfo[] PROGMEM = "Printerinfo";
const char S_titleparam[] PROGMEM = "Server";
const char S_titleparamsaved[] PROGMEM = "Opgeslagen";
const char S_titleexit[] PROGMEM = "Klaar";
const char S_titlereset[] PROGMEM = "Herstarten";
const char S_titleerase[] PROGMEM = "Wissen";
const char S_titleclose[] PROGMEM = "Sluiten";
const char S_options[] PROGMEM = "PostFax";
const char S_nonetworks[] PROGMEM = "<div class='msg P'>Geen netwerken gevonden. Tik op Opnieuw zoeken, of typ de naam hieronder.</div>";
const char S_staticip[] PROGMEM = "Vast IP-adres";
const char S_staticgw[] PROGMEM = "Gateway";
const char S_staticdns[] PROGMEM = "DNS";
const char S_subnet[] PROGMEM = "Subnet";
const char S_exiting[] PROGMEM = "Bezig met afsluiten";
const char S_resetting[] PROGMEM = "De printer herstart over een paar seconden.";
const char S_closing[] PROGMEM = "Je kunt de pagina sluiten; de hotspot blijft open.";
const char S_error[] PROGMEM = "Er ging iets mis";
const char S_notfound[] PROGMEM = "Niet gevonden\n\n";
const char S_uri[] PROGMEM = "URI: ";
const char S_method[] PROGMEM = "\nMethode: ";
const char S_args[] PROGMEM = "\nArgumenten: ";
const char S_parampre[] PROGMEM = "param_";

const char D_HR[] PROGMEM = "--------------------";

#ifdef ESP8266
const char S_ssidpre[] PROGMEM = "ESP";
#elif defined(ESP32)
const char S_ssidpre[] PROGMEM = "ESP32";
#else
const char S_ssidpre[] PROGMEM = "WM";
#endif

#endif
