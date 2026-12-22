# PostFax — implementatiebesluit en contract

## 1. Compatibiliteitsbeoordeling

De actuele bron is op 1 december 2026 aangeleverd in `C:/Users/laban/Downloads/printer/printer`. Alle genoemde .cpp/.h-bestanden, `platformio.ini`, `include/slip_config.h`, de actuele protocolbeschrijving en `certs/ca.pem` zijn gelezen. Een ongewijzigde referentiekopie staat in `docs/firmware-reference/`, met SHA-256-inventaris. De implementatie volgt deze code boven de eerdere protocolbijlage. Er worden geen firmwarewijzigingen gedaan. Fysieke compatibiliteit blijft apart te bewijzen: bestaande printer verbinden, identify/LED, ruwe bitmap, ack en job-events vaststellen.

## 2–4. Hardware-inventaris, afwijkingen, ontbrekende configuratie

ESP32-C3/S3, EM5820 via UART 9600, 58 mm papier/48 mm raster, 384 pixels, knop, P9813-led, Wi-Fi-portal, MQTT 3.1.1 en bitmap-HTTP-client. CTS GPIO5, ready=LOW, timeout=10000 ms. Geen annulering, onbeperkte deduplicatie, gegarandeerde fysieke voltooiing of leesbevestiging. Firmwareversie 0.1.0, beide boards, Arduino/espressif32 ^6.9.0, min_spiffs.csv met twee OTA-slots, embedded `certs/ca.pem`. De CA bevat daadwerkelijk alleen opmerkingen. Nog ontbrekend: bewijs dat fysieke apparaten dit exacte build draaien, bruikbare ingebouwde root-CA, productiehostnamen/certificaten, printerverbinding en kalibratiemeting.

Geconstateerde verschillen met Masterprompt V6 en de losse oudere protocolbijlage:

- `cloud.cpp::cmdPrint` herhaalt **ook** `job printed {duplicate:true}` als een job bij de laatste acht geprinte jobs staat. Alleen duplicate-ack blijft onvoldoende. De backend accepteert het herhaalde terminalevent idempotent; simulator volgt dit gedrag.
- `printer.cpp` meldt `printer_busy` bij CTS-timeout, mogelijk na gedeeltelijke uitvoer. Backend behandelt dit als onzeker en stopt de batch.
- State bevat `printer_cts`: ready/busy/not_wired. Dit is diagnostiek, geen verzonnen sluitende papiersensor.
- Job-events kunnen vóór command-ack komen. Job-id en monotone terminalverwerking bepalen de toestand.
- HTTP-client gebruikt HTTP/1.0 zonder chunking/compressie, voor zowel bitmap als OTA. Bestandsroutes geven expliciet Content-Length en gebruiken geen compressiemiddleware.
- Een knopdruk tijdens de hotspot print lokaal de instelbon en gaat niet naar MQTT. De cloudonboarding legt dit uit; geen vervangende hotspot.
- Alleen printjobs hebben firmwarededuplicatie; config/reboot/OTA worden niet blind opnieuw verstuurd.
- Het protocoladvies om bij online alle pending jobs opnieuw te sturen wordt bewust beperkt door PostFax: nooit ongeautoriseerde persoonlijke post en geen automatische herdruk bij onzekere uitkomst.

## 5–7. Architectuur, stack en repository

Eén permanent Node.js 24-serviceproces bevat een HTTP-app, een afgeschermde MQTT-broker en een MQTT-worker die als aparte bevoorrechte client verbindt. De worker heeft een eigen lifecycle en werkt zonder browsers. PostgreSQL bezit wachtrij, authorisaties, commando-intenties, pogingen en ontvangstbewijzen. Lokale standaard is PGlite (echte embedded PostgreSQL met schijfopslag); Docker gebruikt PostgreSQL 17. Productie gebruikt verplicht extern PostgreSQL. Eén service-instantie in deze MVP; databasevergrendeling voorkomt dubbele scheduleracties. Horizontale brokerschaal is toekomstwerk, meerdere accounts/printers is nu mogelijk.

Express 5 + Passport Local + express-session voor gangbare sessieauthenticatie; scrypt voor wachtwoorden. Aedes voor MQTT 3.1.1-authenticatie en topic-ACLs; mqtt.js voor worker en simulator. Canvas/Sharp voor serverrendering en image decoding; QRCode voor claimbon. Frontend: modulaire browser-JavaScript en CSS; geen browser-MQTT. Privé-bestanden in een gemount volume; ondertekende HTTP(S)-links op dispatch. API-statuspolling (3 s) als eenvoudige realtime-equivalent. Geen aparte cloudabonnementen nodig voor lokaal gebruik.

`src/`: config, db, security, raster, service, broker, worker, api, simulator, server. `public/`: interface. `test/`: protocol-, raster-, autorisatie- en end-to-endtests. `infra/`: reverse-proxyvoorbeeld. `docs/`: API, acceptatie, hardware- en productiegates. Docker Compose draait de service met PostgreSQL en persistent volumes.

## 8. Datamodel

Zie `src/schema.sql`: users, sessions, relationships, friend_groups, friend_group_members, devices, claims, renders, messages, batches, jobs, attempts, commands, events, notifications, deletions, releases, ota_deployments en audit. Stabiele BIGSERIAL-volgorde voor berichten. Unieke relatie per gesorteerd accountpaar, tokenhashes, een actieve job per device via partial unique index. Bitmapinhoud apart van metadata. Geen berichttekst in logtabellen.

## 9. Applicatie-API

Zie `docs/API.md`. JSON-validatie op server; cookie-authenticatie en Origin/CSRF-controle op mutaties. Geen algemeen gebruikersendpoint voor printcommando's. Apparaten afgeschermd op eigenaar; simulator alleen lokaal/development.

## 10. Exacte MQTT-integratie

`slip/v1/{id}/{status,state,event,cmd}`. Devices publiceren alleen hun eigen status/state/event en abonneren alleen op eigen cmd. Backend gebruikt aparte identiteit. MQTT 3.1.1, clean session, keepalive 30, QoS 1; commando's altijd retain=false, <3500 bytes, maximaal 5/sec/device. UUID command-id; stabiele UUID job-id. Ondersteund: print, led, identify, ping, get_state, config, open_portal, reboot, ota. Envelope v=1. Status/state retained; event niet retained. Alleen geobserveerde actuele state bepaalt beschikbaarheid; retained online alleen is onvoldoende. Event-deduplicatie gebruikt device, boot-epoch en seq/type; uptime-terugval opent een nieuwe epoch. Dit garandeert geen exact-once bij firmwareboots die niet observeerbaar zijn. Bij twijfel geen automatische print.

## 11. Claim en authenticatie

ID `slip-[0-9a-f]{12}` en geheime 32-hex string. TOFU atomair met scrypt-hash; nooit stilzwijgend vervangen. Rate limit en productie-allowlist. Een eerste verse state veroorzaakt één claimbon (systeemuitzondering) met 128-bit token, 15-minutenlevensduur en QR. Hash in database; code alleen tijdelijk in de bon. Claim atomair en eenmalig. Herdruk via fysieke knop, alleen na cooldown. Credential reset alleen door eigenaar, 10-minutenvenster, eigendom blijft gereserveerd. Transfer alleen na expliciete fysieke herclaim, nooit via alleen het MAC-ID.

## 12. Vriendschap

Geen relatie → pending(requester) → accepted of declined; pending kan worden ingetrokken. Beide richtingen toegestaan na accepted. Block door een partij stopt nieuwe verzending en nog niet verstuurde post van de relatie. Verwijderen stopt verzending. Geen publieke inhoudsfeed; alleen ontdekbare profielen.

## 13–14. Berichttoestanden en FIFO

pending → authorized → dispatched → accepted → printing → printed. Afwijkingen: failed, uncertain, discarded. Alleen actuele fysieke short/double-events autoriseren persoonlijke jobs. Queued/age_ms >0 wordt genegeerd; long print niet. Short kiest oudste; double maakt transactionele snapshot. Tijdens actieve batch hebben extra klikken geen effect. Eén in-flight job; terminal succes voor volgende dispatch. Reconnect behoudt pending, stopt onzekere/actieve jobs en hervat ze nooit blind. Time-out `height * .06 + 30` seconden. Duplicate ack is geen succesbewijs. Failed stopt batch; overige authorized jobs terug pending. Uncertain bewaart bitmap, blokkeert FIFO en vraagt bewuste eigenaar-resolutie. Late geldige terminalevents blijven idempotent verwerkbaar. Geen claim op exactly-once fysieke output.

## 15–16. Raster en printerprofiel

Server rendert tekst en afbeeldingen naar 384 px, past orientatie/crop/brightness/contrast toe, dithered foto's en pakt zwart als 1, MSB links, 48 bytes/rij, geen header/padding/compressie. Preview wordt uit **dezelfde gepakte bytes** gedecodeerd. Verzending gebruikt het opgeslagen render-id/hash van die revisie. 1–3900 rijen; exact height*48 bytes; 3900=187200. Zes witregels (ongeveer 2,3 cm om af te scheuren) als `text` met zes LF's en `feed_lines: 0`: de EM5820 negeert ESC d, dus feed_lines deed niets. Geen qr in printcommando. Headers/witruimte tellen mee. Centraal profiel: 58/48 mm, 8 rijen/mm, 25 mm geschatte feedreserve, 500 mm doellengte, calibrated=false. Geen stille afkapping; te lang wordt geweigerd.

## 17. TLS

Development uitsluitend loopback of bewust geconfigureerd privé-LAN met mqtt/http. Productiestart weigert zonder https PUBLIC_URL, mqtts broker, TLS-cert/key, sterke expliciete secrets, extern PostgreSQL, beperkte enrollment en ingevulde gates voor firmwarecontract, embedded CA, HTTPS, ongeldige certificaten en hostname/tijd. Backend kan embedded CA niet zelf inspecteren. ISRG Root X1 is kandidaat, geen aangenomen geïnstalleerd certificaat. Geen firmwareflash/OTA zonder expliciete operatorhandeling. Zie `docs/HARDWARE.md`.

## 18. Retentie

Geen opgeslagen compositietekst/originele uploads: alleen canoniek raster en preview. Renderconcepten 1 uur. Pending/failed/uncertain blijven totdat ze geprint of bewust weggegooid zijn. Printed/discarded trekt links direct in en plant herhaalbare bestandsverwijdering. Bevestigingsmetadata 90 dagen; operationele events/audit 30 dagen; sessies 7 dagen. Backups zijn operatorverantwoordelijkheid: aanbevolen versleuteld, maximaal 7 dagen, geen belofte van directe backupwissing. Downloads en API gebruiken no-store.

## 19. Ontwerp

Cobalt frontpage, roomkleurig papier, zwarte zware condensed koppen, rode afdrukstempels, mint en geel als werkvlakken. Editorial compositie met asymmetrie, bonrandjes en eenvoudige eigen CSS-printerillustratie. Nederlandse functionele tekst; PostFax slogans als grafische accenten. Mobiele werktafel, afdrukvoorbeeld als echte monochrome papierstrook; geen digitale inbox.

## 20–21. Roadmap en verificatie

Eerst protocolservice + echte MQTT-simulator + integratietest; dan interface/accounts/editor; dan fouten/herstel/retentie/beheer. Geautomatiseerd: rastergrenzen, ACL/TOFU/claim, vriendschap/block, FIFO/snapshot, geen print op reconnect, dubbele events/ack, offline/partial/timeout, content deletion, restart. Fysiek: bestaande printer zonder herflash verbinden, status/state/identify/LED, claim, text+foto, twee accounts, knop short/double, 3900 rijen met twee feedregels meten, andere netwerken met geverifieerde TLS. Ontbrekende fysieke tests worden niet als geslaagd geteld.
