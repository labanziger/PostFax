# POSTFAX — The internet, on paper.

PostFax draait als beperkte HTTPS-pilot op **https://post-fax.vercel.app**: website, API en renderer op Vercel; PostgreSQL, privébestanden en gepland onderhoud op Supabase. Accounts zijn alleen met een eenmalige uitnodiging toegankelijk. Printer-enrollment is beperkt tot de twee opgegeven device-IDs. De lokale MQTT-route blijft beschikbaar voor rollback en regressietests.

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

De Vercel-app gebruikt Supabase via de PostgreSQL **Session pooler** op poort 5432. Zet de URI uit het Supabase Connect-paneel in de genegeerde lokale `.env` als `DATABASE_URL`. Privé-Storage gebruikt daarnaast een server-only Supabase secret key. Zie [SUPABASE.md](docs/SUPABASE.md).

Supabase gebruikt standaard het eigen schema `postfax` en een TLS-verbinding met certificaat- en hostnamecontrole. Het publieke Supabase-rootcertificaat is meegeleverd in `infra/supabase-root.crt`.

```powershell
npm.cmd run db:check
npm.cmd run db:init
```

`db:check` controleert verbinding en schematoegang zonder credentials te tonen. `db:init` past versiegebonden migraties expliciet toe vóór deployment; Vercel cold starts migreren niets. Lokale PGlite-accounts en post worden niet overgezet. Docker Compose gebruikt een expliciete `DATABASE_URL` uit `.env` indien ingesteld.

## Website op Vercel

Vercel gebruikt `app.js` als Express-entrypoint voor de echte applicatie, browser-API, HTTPS device-API en renderer. Er starten geen broker, intervalworker, diskdatabase, secretgenerator of startup-recovery in een function. Supabase Cron roept het geauthenticeerde onderhoudsendpoint aan wanneer werk vervalt. Je pc hoeft voor deze cloudroute niet aan te blijven.

Importeer de repository met preset **Express** (de UI kan dit als **Node** tonen), root `./`, installcommand `npm ci`, zonder buildcommand en zonder eigen outputdirectory. Node.js is vastgezet op 24.x. Zie [VERCEL.md](docs/VERCEL.md) voor configuratie, deployment en controles.

De HTTPS-firmware en gedeelde contractfixtures staan in [firmware/](firmware/README.md) en [DEVICE-HTTPS-V1.md](docs/DEVICE-HTTPS-V1.md). Beide boardtargets zijn gebouwd. Geen printer is geflasht. `/health` rapporteert expliciet `launch_ready:false` zolang de fysieke acceptatie ontbreekt.

## De knop en zwaaien

- **Kort drukken** print de oudste post.
- **Twee keer drukken** print alles wat wacht.
- **Lang drukken (2 tellen)** zwaait naar de vriend met wie je het laatst contact had. De printer van die vriend gloeit dan drie minuten roze, en de app laat een roze scherm zien met "… zwaait naar je".
- **Kort drukken terwijl je printer roze gloeit** (en er geen post wacht) zwaait terug.
- **Post gaat voor.** Wacht er post of wordt er geprint, dan blijft de printer groen en print een korte druk. Is de post eruit en is het nog geen drie minuten na de zwaai, dan gloeit hij alsnog roze.
- **5 tellen vasthouden** opent de wifi-hotspot.

Je kunt ook zwaaien vanuit de app: met 👋 op de vriendenkaart of naast de verstuurknop.

Zwaaien gebruikt alleen bestaande led-commando's. Het werkt dus op elke firmware vanaf 0.2.0, zodra de server met migratie `004-waves.sql` draait. Het spiekbriefje op de printerpagina legt de knop en de ledkleuren uit.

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

De beperkte cloudpilot gebruikt `PILOT_MODE=true` om fysieke verificatie te kunnen verzamelen; dit verklaart geen volledige launch gereed. Uitnodigingen, serversecrets, geverifieerde database-TLS, privé-Storage en beperkte enrollment blijven verplicht. Na de fysieke TLS-/papierproeven en een gemeten 48-uursproef met de pc uit kan de launchgate worden afgetekend. Zie [ACCEPTANCE.md](docs/ACCEPTANCE.md).

De HTTPS-build bevat een publieke root-CA voor de productiehost en weigert ongeldige TLS-verbindingen. De originele firmware met lege CA is ongewijzigd bewaard in `docs/firmware-reference`; bronwijzigingen werken pas op apparaten na bewuste provisioning. Lokale MQTT-productie heeft afzonderlijke broker-TLS-gates. Hosting richt zich op €0 binnen de gratis quota voor een persoonlijke, niet-commerciële pilot; werkelijk verbruik is nog niet gemeten.

## Privacy en beperkingen

- Geen digitale inbox, inhoudsarchief of leesbevestigingen. Ontvangers zien alleen afzender/status van wachtende post.
- Tekst/originele foto's worden niet apart opgeslagen: alleen het canonieke raster en een preview. Browserconcepten worden niet naar localStorage geschreven.
- Concept-renders vervallen na 1 uur. Niet-geprinte, mislukte en onzekere post blijft behouden. Succes/welbewust weggooien trekt toegang direct in en plant herhaalbare verwijdering (standaard binnen 15 seconden).
- Bezorgmetadata 90 dagen; events/audit 30 dagen; sessies 7 dagen. `npm run db:backup` maakt een versleutelde lokale snapshot, verifieert tabelherstel in een tijdelijke teruggerolde transactie en bewaart maximaal 7 dagen aan gemaakte archieven. Dit commando draait alleen wanneer aangeroepen; bewaar de restore-key apart en privé.
- Geen e-mail/password-resetdienst, e-mailverificatie of publieke anti-spamoperatie ingericht. Wachtwoord wijzigen kan met het huidige wachtwoord.
- Één ontvangende printer per account in de interface. Ontkoppelen vereist een afgehandelde wachtrij; reeds verstuurde of onzekere jobs worden nooit stilzwijgend gemigreerd.
- Nederlands en Latijnse diakritische tekens zijn getest. Andere schriften/emoji hangen af van de geïnstalleerde rendererfonts; geen onbewezen universele glyphdekking.
- Een device meldt `printed` na UART-verzending; firmware kan niet onafhankelijk vaststellen dat iemand alle regels fysiek ontvangen of gelezen heeft.
- Geen exactly-once fysieke printgarantie bij stroom-/netwerkuitval. Slechts acht recente job-IDs worden door de firmware bewaard. De actuele firmware herhaalt het terminalevent voor een nog onthouden geprinte job.

Architectuur en bronbeoordeling: [ARCHITECTURE.md](docs/ARCHITECTURE.md). API: [API.md](docs/API.md).
