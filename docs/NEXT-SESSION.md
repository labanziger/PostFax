# PostFax: vervolgstappen na clouddeployment

Stand 9 december 2026. De beperkte HTTPS-pilot staat op **https://post-fax.vercel.app**. Website, browser-/device-API en renderer draaien op Vercel; Supabase verzorgt PostgreSQL, private Storage en conditioneel onderhoud. De pc hoeft voor deze cloudroute niet aan te blijven.

## Eerst lezen

- [ACCEPTANCE.md](ACCEPTANCE.md): uitgevoerd softwarebewijs en open fysieke gates.
- [DEVICE-HTTPS-V1.md](DEVICE-HTTPS-V1.md): bevroren wirecontract en fixtures.
- [VERCEL.md](VERCEL.md), [SUPABASE.md](SUPABASE.md): productieconfiguratie en onderhoud.
- [firmware/README.md](../firmware/README.md): boardidentificatie, USB-provisioning en rollback.

## Huidige toestand

- Beide migraties expliciet toegepast. Vercel cold starts migreren niets en roepen geen startup-recovery aan.
- Live health en beveiligings-/opslagchecks geslaagd; 35 servertests en 3 firmware-harnesstests geslaagd.
- C3 en S3 daadwerkelijk gebouwd. Binaries staan lokaal in genegeerd firmware/artifacts/, hashes in firmware/BUILD-MANIFEST.json.
- De gebruiker meldt handmatige OTA-installatie van 0.2.0 op beide printers. De assistant heeft niets geflasht, gereset of elektrisch gewijzigd. Originele Downloads-firmware en docs/firmware-reference zijn bewaard.
- Twee single-use uitnodigingen staan privé in data/pilot-invites.txt; ADMIN_USERNAMES=labanziger.
- Productie-allowlist: slip-f0f5bd6d5420 en slip-6055f929eca0, met ALLOW_ENROLLMENT=true. Vercel opnieuw gedeployd en healthcheck geslaagd. Maak geen simulatoridentiteiten in productie aan.
- Laatste hardwarediagnose: slip-f0f5bd6d5420 meldt zich als lolin_s3_mini met firmware 0.2.0 en wisselt succesvol state uit. Fysiek printen is nog niet bevestigd.
- slip-6055f929eca0 knippert geel/oranje: wifi verbonden, cloud niet verbonden. De gebruiker bevestigt het juiste API-adres en heeft hem opnieuw gestart. Nog geen succesvolle sessie of device-record voor deze printer waargenomen; de oorzaak is nog onbekend.
- Secrets staan in genegeerde .env, data/vercel-production.env, Vercel Secret-variabelen en Supabase Vault. Geen waarden tonen of committen.
- Backups en restore-key staan privé in data/backups/. Bewaar de sleutel apart en privé.

## Volgende fysieke stap

De gebruiker heeft de hardwarediagnose gestopt tot een volgende keer. Bij hervatten: verbind uitsluitend de gele printer slip-6055f929eca0 via een USB-datakabel en lees de seriële `state`-diagnose uit, waaronder `cloud`, board en firmware. Controleer klok, HTTPS-origin en TLS op basis van die waarneming. Alleen uitlezen; geen flash, factory-reset of elektrische instellingen wijzigen. De eerdere verklaring over een vastgelopen auth-afwijzing was een hypothese, niet bewezen door logs.

De twee IDs zijn al toegelaten. De gebruiker bevestigt https://post-fax.vercel.app als portalcloud-URI. Verifieer de ontbrekende verbinding, NTP/TLS en daarna verse fysieke claims. Test beide printers volledig. Handmatige OTA via het bestaande Update-menu gebruikt uitsluitend het boardpassende postfax-0.2.0-*.bin-applicatiebestand uit firmware/artifacts/, geen bootloader- of partitiebestand. De firmwarebron in firmware/ is de HTTPS-implementatie; Downloads en docs/firmware-reference zijn rollbackreferenties.

Gebruik het fysieke aftekenformulier, inclusief verkeerde CA/hostname/tijd, stroomverlies, gedeeltelijke prints, papier op, snapshots en 500mm-meting. Daarna volgt de 48-uursproef op twee internetverbindingen met pc uit en gemeten quota. Houd softwarebewijs en echte hardwarewaarnemingen apart. launch_ready blijft false tot de gates echt slagen.

## Operatorcommando's

```powershell
npm.cmd run check
npm.cmd test
node --test firmware/test/https-harness.mjs
npm.cmd run cloud:verify
npm.cmd run db:backup
```

Lokale MQTT-rollback: npm start met aparte developmentconfiguratie en bestaande MQTT-firmware. Laat lokale startup-recovery nooit tegen de actieve cloudpilotdatabase draaien. Gebruik geen tweede PGlite-proces op dezelfde datamap.

Vercel CLI is aangemeld; de officiële Vercel-plugin en gedeelde OAuth-MCP zijn geïnstalleerd. Start een nieuwe Codex-sessie om nieuwe plugintools te laden en de read-only MCP-check af te ronden.
