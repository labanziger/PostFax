# Startbriefing voor de volgende PostFax-sessie

## Opdracht om mee te beginnen

> Ga verder met PostFax in `C:/Users/laban/Gaming/Vibe Coding/PostFax`. Lees eerst `docs/NEXT-SESSION.md`, `docs/ACCEPTANCE.md` en `docs/HARDWARE.md`. De lokale software-MVP bestaat al en is met echte HTTP/MQTT-simulators getest. Voer nu de fysieke acceptatietest uit met de twee bestaande Slip-printers. Gebruik de meest actuele firmware uit `C:/Users/laban/Downloads/printer/printer` als source of truth. Begin met verbinden, status/state, claimbon en LED; verifieer daarna persoonlijke post via de fysieke knop. Houd echte waarnemingen en simulatorbewijs gescheiden. Geen firmwareflash, factory reset, baud- of warmtewijziging zonder expliciete opdracht. Werk de acceptatielijst bij met werkelijk gemeten resultaten. Productie-TLS en de 500mm-meting zijn nog niet afgetekend.

## Wat er staat

- Responsieve PostFax-website met editorial huisstijl: voorpagina, Printing Room, Vrienden, Verzendboek, Mijn drukpers, account, simulator en afgeschermd beheer.
- Permanente Node.js-service met Express, Passport/sessies, Aedes MQTT-broker en MQTT-worker. Geen browser-MQTT.
- Lokale persistente PostgreSQL via PGlite; daarnaast PostgreSQL/Docker Compose-configuratie. Docker is hier niet geïnstalleerd en het containerpad is nog niet uitgevoerd.
- Accounts met unieke usernames, profielen/avatar/privacy, zoeken, vriendschapsverzoeken, wederzijdse accepted-relatie en blokkeren.
- Device-TOFU met scrypt-hashes, topic-ACLs, tijdelijke eenmalige 128-bit claims met een echt geprinte QR-code, ownership en owner-only credentialreset.
- Serverrendering voor tekst en foto's, blokvolgorde, uitsnede, helderheid/contrast, Atkinson-dithering en exacte PNG-preview uit de canonical raw bytes.
- Persistente postwachtrij, verse fysieke short/double-autorisatie, FIFO, onveranderlijke dubbelkliksnapshot, één in-flight job per printer, geen print op send/reconnect.
- Eerlijke failed/uncertain-statussen, partial/CTS/herstart/herstel, herhaalbare inhoudsverwijdering, tijdelijke downloadlinks en retentie.
- Development-only echte Slip-MQTT-simulators met QR-scan uit de werkelijk gedownloade rasterbytes en zichtbare tijdelijke papieruitvoer.
- Beheer met diagnostiek, bestaande expertconfigvelden, firmware-release/OTA-flow en vaste 96/3900-rijen-testbon. Geen firmware geïnstalleerd.

## Starten en controleren

```powershell
cd 'C:\Users\laban\Gaming\Vibe Coding\PostFax'
npm.cmd start
```

Node.js 24 en dependencies zijn aanwezig. `npm ci` is alleen nodig als dependencies ontbreken of de lockfile verandert. Niet twee app-processen op dezelfde PGlite-datamap starten. `data/` bevat accounts, privébestanden en gegenereerde secrets; niet verwijderen voor een gewone herstart.

```powershell
npm.cmd run doctor
npm.cmd run check
npm.cmd test
```

- Website vanaf deze pc: `http://127.0.0.1:3100`.
- Website vanaf telefoon/printers: `http://192.168.0.101:3100` **als dit nog het actuele pc-adres is**.
- Broker in de bestaande printerportal: `mqtt://192.168.0.101:1883`.
- MQTT-worker intern: `mqtt://127.0.0.1:1883`.
- `.env` staat al in development met HTTP/MQTT op `0.0.0.0` en PUBLIC_URL op bovenstaand LAN-adres. Controleer het IP via `npm run doctor` en pas PUBLIC_URL aan als DHCP het veranderd heeft.
- Windows-Wi-Fi-profiel was `Duckling 5`, categorie Public. Bestaande Windows-regels stonden Node.js-inbound al toe; er is **geen firewallregel of netwerkprofiel gewijzigd**. Open geen routerporten voor deze lokale test.
- `npm test` gebruikt uitsluitend tijdelijke accounts/database en aparte lokale poorten 3117/1887. Die tests sturen niets naar fysieke printers.
- Browsercontrole heeft een herkenbaar testaccount `proefdrukker` en een geclaimde proefprinter aangemaakt in de lokale hoofd-database. Dit is QA-data. Maak eigen gebruikersaccounts voor de echte printers; kijk of de browser nog op dit proefaccount staat en log zo nodig uit. Een account kan één aangewezen ontvangende printer hebben.
- Er is nog geen beheerder aangewezen. Voeg na het aanmaken van het eigen account de exacte username toe als `ADMIN_USERNAMES=...` in `.env`, en herstart de service. Er is geen standaard adminwachtwoord.
- De laatste lokale achtergrondservice gebruikte `data/service.pid`, met `data/service.log` en `data/service.err.log`. Controleer of een service draait voordat je start. De afrondingsnotitie hieronder vermeldt of die service is gestopt.

## Firmwarebeoordeling

Alle actuele .cpp/.h-bestanden, protocol, platformio.ini, slip_config.h en ca.pem zijn gelezen. Ongewijzigde referentie met bronhashes: `docs/firmware-reference/`. De originele Downloads-map is niet gewijzigd.

Relevante verschillen met de oudere losse protocolbijlage/masterprompt:

1. Reeds geprinte job in het geheugen van acht IDs: `ack note:duplicate` **plus opnieuw** `job status:printed, duplicate:true`. De backend accepteert het terminalevent; een duplicate-ack alleen is geen voltooiingsbewijs.
2. `printer_busy` bij CTS-timeout van 10 seconden, mogelijk na gedeeltelijke uitvoer. Backend behandelt dit als onzeker en stopt de batch.
3. State bevat `printer_cts`: ready/busy/not_wired. Diagnostiek, geen gegarandeerde papiercontrole.
4. Job-events kunnen vóór het command-ack komen; terminalstatus wordt niet teruggedraaid door late ack.
5. Firmware doet HTTP/1.0, verwacht Content-Length, geen compressie/chunking. Dit is met een echte raw HTTP/1.0-request getest.
6. In de blauwe hotspot print een knopdruk alleen de lokale instelbon en gaat niet naar MQTT.
7. `certs/ca.pem` is echt leeg op opmerkingen na: mqtts wordt geweigerd; HTTPS-downloads vallen zonder CA terug naar onverifieerd. Dit is niet opgelost door applicatiecode.

## Eerste fysieke test: concrete volgorde

1. Controleer of de gebruiker de twee printers beschikbaar heeft. Bij afronden was afgesproken dat de fysieke test **volgende keer** gebeurt. Er zijn nog geen echte printerresultaten.
2. Start de service en controleer health. Gebruik `npm run doctor` voor alleen-lezen lokale operatorinformatie: device-ID, claimed, fw/board, papier/CTS en queue-aantallen; geen credentials of inhoud.
3. Eerste printer: vijf seconden knop vasthouden voor hotspot. Niet tien seconden tijdens boot vasthouden, want dat reset alles.
4. In hotspotmodus kort drukken voor de instelbon met WPA-wachtwoord. Verbind met Slip-XXXX, open `http://192.168.4.1`.
5. Configure WiFi: thuisnetwerk. Setup: bovengenoemd pc-LAN-brokeradres. Bestaande firmware gebruiken, niet herflashen.
6. Observeer verse MQTT-status/state. Firmware 0.1.0 en board vastleggen. De cloud print een aparte PostFax-claimbon; scan/vul de code op de website in en koppel aan account A.
7. Test Identify (drie witte flitsen) en statusverversing. Controleer unknown-paper eerlijk.
8. Herhaal met printer/account B. Zoek elkaar op en accepteer het verzoek.
9. Stuur kleine tekst+foto van A naar B. Controleer groene led en **geen automatische print**. Korte fysieke knop → oudste brief → echte ack/printing/printed → senderbevestiging → inhoud verwijderd.
10. Herhaal andersom en met meerdere berichten/dubbelklik. Nieuwe post na snapshot blijft wachten.
11. Test offline/reconnect en een beheerst foutscenario zonder onnodige papier- of hardwarewijzigingen.
12. Na de kleine succesvolle test: beheer → vaste kalibratiebon 3900 rijen / 187200 bytes / twee feeds. Meet totaal papier; doel ≤500 mm. `src/profile.js` is de centrale bron; calibrated=false tot echte meting.
13. Werk `docs/ACCEPTANCE.md` bij met device-ID, board, gemeten lengte en echt waargenomen uitkomsten.

## Wat nog niet af is / productie-gates

- Twee **fysieke** printers zijn nog niet gekoppeld of getest.
- De 500mm-doellengte is nog niet gemeten; softwaregrens 3900 rijen is wel afgedwongen.
- Geen publieke deployment/domein/certificaten. Geen ingebouwde vertrouwde CA in de aangeleverde firmware.
- Cross-network geverifieerde MQTT-TLS en HTTPS, foutieve CA/hostname-afwijzing en tijd/NTP moeten op beide apparaten bewezen worden.
- Productie wordt door startup-gates geblokkeerd. Flags niet op true zetten zonder testbewijs. Geen onveilige TLS-workaround.
- Voor de eerste productie-trust-anchor kan een expliciet geautoriseerde firmwarebuild/installatie nodig zijn. De bestaande firmware en instellingen niet stilzwijgend vervangen of resetten.
- Eén app/brokerinstantie; meerdere users/devices mogelijk, geen clusterclaim. Publieke mailverificatie/password-resetdienst en backupdienst niet ingericht.

Het volledige MVP volgens het plan is dus **nog niet fysiek afgetekend**. De lokale software kan de succescriteria nu faciliteren; het vervolg is hardware, kalibratie en productie-TLS, geen herbouw van de app.

## Afrondingsnotitie

De fysieke test is op verzoek uitgesteld. De service wordt aan het einde van deze sessie gestopt; volgende keer starten met `npm.cmd start`. Broncode, `.env`, accounts en data blijven bewaard.
