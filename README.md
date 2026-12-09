# POSTFAX — The internet, on paper.

Een werkende lokale full-stack MVP voor bestaande Slip v1-printers. Accounts, vriendschappen, fysieke claims, gemengde composities, exacte 1-bit-renders, persistente FIFO-post, echte MQTT en herstel na storingen. De service blijft werken als alle browsers sluiten.

**Echte hardware, papierkalibratie en productie-TLS hebben aparte acceptatiecriteria. Een geslaagde simulatorproef is geen bewijs dat twee fysieke printers op verschillende netwerken al werken.** Zie [de actuele acceptatielijst](docs/ACCEPTANCE.md).

## Direct starten op Windows

Node.js 24.x is vereist. Docker is niet nodig voor deze route.

```powershell
cd 'C:\Users\laban\Gaming\Vibe Coding\PostFax'
npm.cmd ci
Copy-Item .env.example .env
npm.cmd start
```

Open **http://127.0.0.1:3100**. De database en privébestanden staan in `data/`. Lokale sterke secrets worden bij de eerste start gegenereerd. Verwijder deze map niet als je accounts/post wilt bewaren. Start niet twee serviceprocessen op dezelfde PGlite-datamap.

## Zelf de MVP doorlopen zonder fysieke printers

1. Maak een account. Open **Mijn drukpers → Open de proefdrukkerij**.
2. Voeg een proefprinter toe. Na ongeveer 2 seconden verschijnt een echte gerenderde claimbon.
3. Kies **Gebruik deze claimbon → Koppel mijn drukpers**.
4. Open een privévenster of tweede browserprofiel en herhaal dit met een tweede account/printer. Twee tabs in één browsersessie delen hetzelfde account.
5. Zoek elkaar onder **Vrienden** op. Verstuur en accepteer het verzoek.
6. Schrijf in **Printing Room** een brief, voeg een PNG/JPEG/WebP-foto toe, pas uitsnede/helderheid/contrast aan, bekijk de exacte zwart-witstrook en verstuur.
7. De ontvangende proefprinter krijgt een groene led. Er wordt **niet automatisch geprint**.
8. Kies bij de ontvangende proefprinter **Eén klik** voor de oudste brief, of **Dubbelklik** voor een vaste snapshot van de huidige wachtende brieven.
9. Bekijk **Verzendboek** bij de afzender. De inhoud wordt gewist nadat de printer `printed` meldt.
10. Probeer offline, papier op, verloren eindbevestiging, CTS-timeout en gedeeltelijke download. Los onzekere prints onder **Mijn drukpers** bewust op. Een herstelde brief vereist opnieuw een fysieke knopdruk.

Proefprinters zijn uitsluitend in development vanaf loopback beschikbaar. Ze praten het daadwerkelijke Slip-protocol met de broker; er is geen aparte fake-postwachtrij. De nagebootste papieruitvoer is tijdelijk RAM van de simulator; alleen zijn secret en laatste acht geprinte job-IDs worden lokaal bewaard. Na een serverherstart kunnen CLI-simulators dezelfde identiteit opnieuw verbinden met `npm run simulate -- slip-...`; de webinterface maakt een nieuwe proefprinter.

## Bestaande printers op het privé-LAN

Gebruik de stappen in [HARDWARE.md](docs/HARDWARE.md). Stel in `.env` het LAN-adres van de pc in, bijvoorbeeld:

```dotenv
HOST=0.0.0.0
PUBLIC_URL=http://192.168.0.101:3100
MQTT_HOST=0.0.0.0
MQTT_PORT=1883
MQTT_URL=mqtt://127.0.0.1:1883
```

Herstart PostFax. Gebruik in de bestaande Slip-hotspot **`mqtt://192.168.0.101:1883`**. De pc moet aan blijven; Wi-Fi-clientisolatie mag de printers niet blokkeren. Beperk eventuele firewalltoegang tot het privéprofiel, LocalSubnet en TCP 1883/3100. Geen portforwarding, publieke plaintext-MQTT of firmwareflash nodig voor deze lokale test. Het IP kan door DHCP veranderen; `npm run doctor` toont het actuele adres.

## PostgreSQL + Docker

```powershell
docker compose up --build -d
docker compose logs -f app
```

Dit gebruikt een echte PostgreSQL-server en persistente volumes. Standaard staan gepubliceerde poorten alleen op loopback. Voor fysieke LAN-tests stel je `BIND_ADDRESS` op het LAN-adres in. Docker is in de huidige ontwikkelomgeving niet geïnstalleerd; de Compose-configuratie is geleverd maar de containerbuild is hier niet uitgevoerd. De Node/PGlite-route is wel end-to-end getest.

## Supabase PostgreSQL

De permanente backend ondersteunt Supabase via de PostgreSQL **Session pooler** op poort 5432. Zet de URI uit het Supabase Connect-paneel in de genegeerde lokale `.env` als `DATABASE_URL`. Een HTTPS-project-URL of API-key is daarvoor niet voldoende. Zie [SUPABASE.md](docs/SUPABASE.md).

Supabase gebruikt standaard het eigen schema `postfax` en een TLS-verbinding met certificaat- en hostnamecontrole. Het publieke Supabase-rootcertificaat is meegeleverd in `infra/supabase-root.crt`.

```powershell
npm.cmd run db:check
npm.cmd run db:init
```

`db:check` controleert alleen de verbinding en schematoegang, zonder credentials te tonen of gegevens te wijzigen. `db:init` maakt de tabellen idempotent aan. Bestaande lokale PGlite-data wordt niet automatisch naar Supabase gekopieerd. Docker Compose gebruikt een expliciete `DATABASE_URL` uit `.env` als deze is ingesteld; anders blijft de meegeleverde lokale PostgreSQL-service de standaard.

## Website op Vercel

Vercel gebruikt `app.js` als Express-entrypoint. De bestaande permanente app, database, MQTT-broker en worker blijven op een aparte server draaien via `npm start` of Docker Compose. Die processen starten niet binnen een Vercel Function.

Importeer de repository met preset **Express** (de UI kan dit als **Node** tonen), root `./`, installcommand `npm ci`, zonder buildcommand en zonder eigen outputdirectory. Node.js is vastgezet op 24.x. Zie [VERCEL.md](docs/VERCEL.md) voor de backendverbinding en controles.

Zonder `POSTFAX_BACKEND_URL` kan de website worden gedeployd, maar geven API- en healthrequests expliciet HTTP 503. Accounts en printen werken pas als de permanente backend is ingericht en verbonden; een geslaagde websitebuild bewijst geen werkende printerservice.

## Beheer en kalibratie

Maak je eigen account en voeg de exacte gebruikersnaam aan `ADMIN_USERNAMES` in `.env` toe; herstart de service. Er is geen standaard adminwachtwoord of publieke beheertoegang. De beheerpaginakoppeling verschijnt onderaan.

Het beheer toont actuele apparaatstate, commands, jobs, audit en productiegates. Expertconfiguratie valideert uitsluitend bestaande firmwarevelden. OTA-upload berekent SHA-256 en boardmatching; verzending is een aparte expliciete bevestiging. De simulator installeert geen firmware. De API heeft daarnaast een vast kleine testbitmap van 96 rijen en een 3900-rijen-kalibratiebitmap; zie [API.md](docs/API.md). Geen algemene print-API voor gewone gebruikers.

## Checks

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run doctor
```

Tests gebruiken een aparte tijdelijke database, HTTP-poort 3117 en MQTT-poort 1887; geen fysieke printers of echte gebruikers worden aangeraakt. De suite verifieert onder meer twee accounts/QR-claims, broker-ACLs, FIFO/snapshots, offline/restart, contentwissing, de 3900-rijengrens en actuele firmwaredetails.

## Productie

Productie is bewust geblokkeerd totdat de TLS-gates uit [HARDWARE.md](docs/HARDWARE.md) daadwerkelijk zijn geverifieerd. De aangeleverde `certs/ca.pem` bevat geen certificaat. Een root-CA toevoegen aan een bronbestand werkt pas op apparaten nadat een expliciet geautoriseerde build/installatie is gedaan. Bronfirmware is ongewijzigd bewaard in `docs/firmware-reference`.

Extern PostgreSQL, HTTPS, mqtts, expliciete sterke secrets, beperkte TOFU-enrollment, uitgeschakelde simulator en testbewijs zijn verplicht in productiemodus. Voor HTTPS is een Caddy-profiel geleverd; MQTT TLS wordt rechtstreeks door de broker getermineerd met afzonderlijk aangeleverde cert/key. Eén service-instantie; geen onbewezen horizontale schaalbelofte. Meer gebruikers/printers vereisen geen schemawijziging.

## Privacy en beperkingen

- Geen digitale inbox, inhoudsarchief of leesbevestigingen. Ontvangers zien alleen afzender/status van wachtende post.
- Tekst/originele foto's worden niet apart opgeslagen: alleen het canonieke raster en een preview. Browserconcepten worden niet naar localStorage geschreven.
- Concept-renders vervallen na 1 uur. Niet-geprinte, mislukte en onzekere post blijft behouden. Succes/welbewust weggooien trekt toegang direct in en plant herhaalbare verwijdering (standaard binnen 15 seconden).
- Bezorgmetadata 90 dagen; events/audit 30 dagen; sessies 7 dagen. Back-ups moeten door de operator versleuteld en met maximaal 7 dagen retentie worden ingericht; die dienst is niet inbegrepen.
- Geen e-mail/password-resetdienst, e-mailverificatie of publieke anti-spamoperatie ingericht. Wachtwoord wijzigen kan met het huidige wachtwoord.
- Één ontvangende printer per account in de interface. Ontkoppelen vereist een afgehandelde wachtrij; reeds verstuurde of onzekere jobs worden nooit stilzwijgend gemigreerd.
- Nederlands en Latijnse diakritische tekens zijn getest. Andere schriften/emoji hangen af van de geïnstalleerde rendererfonts; geen onbewezen universele glyphdekking.
- Een device meldt `printed` na UART-verzending; firmware kan niet onafhankelijk vaststellen dat iemand alle regels fysiek ontvangen of gelezen heeft.
- Geen exactly-once fysieke printgarantie bij stroom-/netwerkuitval. Slechts acht recente job-IDs worden door de firmware bewaard. De actuele firmware herhaalt het terminalevent voor een nog onthouden geprinte job.

Architectuur en bronbeoordeling: [ARCHITECTURE.md](docs/ARCHITECTURE.md). API: [API.md](docs/API.md).
