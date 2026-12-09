# Fysieke integratie en productie-TLS

## Bron en vastgesteld gedrag

Actuele firmware: ongewijzigde kopie in `firmware-reference`. Versie 0.1.0, beide boards, MQTT 3.1.1, UART9600, CTS GPIO5 laag=ready, 10s CTS-timeout. Een retained online-status is geen beschikbaarheidsbewijs; PostFax wacht op verse state. De geleverde CA is leeg. Er is niets geflasht, gereset of aan de originele bronmap gewijzigd.

## Lokale eerste printer

1. Start PostFax met HOST/MQTT_HOST op het bewuste LAN, PUBLIC_URL op het pc-LAN-IP. Zie README. `npm run doctor` geeft adressen en health. Geen publieke internetpoort openzetten.
2. Gebruik de bestaande firmware. Open hotspot door de knop vijf seconden vast te houden. De knop niet tijdens boot tien seconden vasthouden: dat wist instellingen/credentials.
3. In blauwe hotspotmodus print een knopdruk de **lokale instelbon**. Deze bevat hotspotnaam en WPA-wachtwoord. Hij is nog geen PostFax-claimbon.
4. Verbind telefoon met Slip-XXXX, open `http://192.168.4.1`; Configure WiFi voor het netwerk en Setup voor `mqtt://<pc-LAN-IP>:1883`. Printer en pc moeten elkaar op het privé-LAN kunnen bereiken. Niet het telefoonlocalhost-adres invoeren.
5. Maak een PostFax-account op `http://<pc-LAN-IP>:3100`. Na verse MQTT-state maakt de server één tijdelijke PostFax-claimbon met QR. Na gewone reconnect geen nieuwe claimbon. Code verlopen? Na 15 minuten kan een verse korte druk een nieuwe bon aanvragen.
6. Scan de QR of vul de 32-tekencode in onder Mijn drukpers. Controleer eigendom en status. Gebruik Identify; drie witte flitsen.
7. Via USB 115200 baud kan `state` gelezen worden en `button short`/`button double` dezelfde MQTT-events veroorzaken. Geen firmwareupload of factory-reset uitvoeren. Seriële console toont cloudstatus connected/auth_failed/no_ca/invalid_url; alleen deze waarnemingen rechtvaardigen die diagnose.
8. Maak een tweede account met tweede fysieke printer of met simulator. Verstuur een kleine tekst/foto. Led groen, geen automatische persoonlijke print. Korte knop: oudste. Dubbel: vaste huidige snapshot.
9. Afzender krijgt status accepted/printing/printed op basis van echte events. Controleer daarna dat render-id is gewist en bestand onbereikbaar is. “Printed” is UART-voltooiing zonder gedetecteerde fout, geen leesbewijs.

## Kalibreren

Een geautoriseerde beheerder kan `POST /api/admin/devices/{ID}/test-print` met `{height:3900,confirm:true}` gebruiken. Dit is een vaste diagnostische bon, niet een algemene remote-print-API. De bitmap is exact **187200 bytes** en gebruikt **2 trailing feed lines**. Printer moet vrij en bereikbaar zijn. Een kleine 96-rijen-test is ook beschikbaar.

Meet **alle** verbruikte papierlengte, inclusief witte randen en feed. Noteer board, UARTbaud, datum, gemeten mm en afdrukcondities. Totale doellengte is 500mm; zo nodig verlaag `max_bitmap_height_px` in `src/profile.js` en werk `max_bitmap_bytes` in hetzelfde profiel bij. Geen stille crop. Behoud `calibrated:false` totdat de fysieke meting is gedaan; stel daarna pas true in. Een regel feed is niet gelijk aan een aangenomen vast aantal millimeters.

## Twee printers en storingen

- Twee gebruikers vinden elkaar en accepteren een verzoek. Beide richtingen sturen.
- Offline printer: berichten in database behouden, reconnect print geen ongeautoriseerde post.
- Queued offlineknoppen worden genegeerd. Nieuwe verse druk nodig.
- Dubbelklik, daarna een extra bericht: dat extra bericht blijft wachten.
- Papier op: post blijft staan. CTS printer_busy of download_incomplete: mogelijk gedeeltelijk; batch stopt en wordt onzeker.
- Verloren terminalevent: geen verzonnen succes. Actuele firmware herhaalt printed bij herverzending van een nog onthouden succesvol job-id. Duplicate-ack op zichzelf is nooit voldoende. Na acht andere prints is die geheugenwaarborg niet beschikbaar.
- Server/broker/printerreboot: geen blinde automatische herdruk van onzeker werk. Inhoud behouden en fysieke uitvoer controleren.

## Productievoorwaarden

1. Kies daadwerkelijke publieke web-/bitmap- en brokerhostnamen, hosting en backupvoorziening. Gebruik permanent draaiende containers/VPS; de pc/browser is geen productiehost.
2. Extern PostgreSQL met geverifieerde database-TLS indien over een netwerk; privébestanden in afgeschermd persistent volume. Eén app/brokerinstantie in deze MVP.
3. Stel HTTPS in (bijvoorbeeld Caddy) en MQTT TLS op 8883. Broker gebruikt cert/key als read-only bestanden. Laat Caddy `/files/*` en `/firmware/*` zonder compressie door. Test HTTP/1.0 met Content-Length.
4. Download de **publieke root-CA** van de officiële CA, controleer chain/vingerafdruk en kies een lange geldigheid. Gebruik geen leafcertificaat als trust anchor. ISRG Root X1 is kandidaat als de daadwerkelijke chain die vereist.
5. De firmwarebron embedt `certs/ca.pem`. De huidige placeholder moet vóór een geautoriseerde productiebuild worden vervangen. Dit document voert die wijziging niet uit. Alleen een bronbestand aanpassen verandert reeds geflashte firmware niet. Een secure OTA-bootstrap is vóór een geldige trust anchor niet bewezen.
6. Installeer uitsluitend expliciet geautoriseerde boardcompatibele firmware, behoud settings/eigendom waar mogelijk en test `mqtts://`. Geen factory reset als workaround.
7. Controleer op **beide fysieke boards**: juiste chain en hostname aanvaard; onjuiste CA en hostname geweigerd; NTP/tijd en geldigheid correct; HTTPS-bitmap geverifieerd; geen fallback naar onverified HTTPS. Backend kan embedded CA niet zelf inspecteren.
8. Plaats de printers op verschillende internetnetwerken en test de volledige vriendschap/LED/knop/print/inhoudwissing-keten.
9. Sluit publieke plaintext1883, activeer broker-ACLs en controlled TOFU allowlist; strong secrets (>=32 tekens), toegangsbeperkt beheer, monitoring en backupretentie.
10. Leg testbewijs vast en zet pas daarna de gates op true: FIRMWARE_CONTRACT_VERIFIED, DEVICE_TLS_VERIFIED, HTTPS_TLS_VERIFIED, INVALID_CERT_REJECTION_VERIFIED, HOSTNAME_TIME_VERIFIED. `TLS_TEST_EVIDENCE` verwijst naar het operatorrapport. NODE_ENV=production weigert zonder gates/vereiste configuratie te starten.

Caddy verzorgt HTTPS-certificaatvernieuwing; afzonderlijke MQTT TLS-certificaten moeten door de operator vernieuwd en via een gecontroleerde herstart ingeladen worden. Jobs die op dat moment actief zijn kunnen onzeker worden: plan dit als onderhoud. Een normale leafcertvernieuwing binnen dezelfde vertrouwde chain vereist geen nieuwe firmware. Een gewijzigde root-CA wel, met eigen provisioningsplan en rollbackmogelijkheid.

## Openstaande fysieke waarnemingen

Bij eerste inspectie waren alleen Windows Bluetooth-COM-poorten zichtbaar, geen via USB aangesloten ESP32. De gebruiker gaf aan de printers later beschikbaar te maken. Dit is geen bewijs dat ze niet op Wi-Fi bestaan. Vul fysieke testresultaten uitsluitend op basis van echte MQTT/seriële waarnemingen en gemeten papier in, nooit op basis van simulatoruitvoer.
