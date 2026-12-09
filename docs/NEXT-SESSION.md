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
- Niets geflasht, gereset of elektrisch gewijzigd. Originele Downloads-firmware en docs/firmware-reference zijn bewaard.
- Twee single-use uitnodigingen staan privé in data/pilot-invites.txt. Accounts nog leeg; ADMIN_USERNAMES=labanziger.
- Enrollment blijft gesloten tot de twee echte slip-IDs bekend zijn. Maak geen simulatoridentiteiten in productie aan.
- Secrets staan in genegeerde .env, data/vercel-production.env, Vercel Secret-variabelen en Supabase Vault. Geen waarden tonen of committen.
- Backups en restore-key staan privé in data/backups/. Bewaar de sleutel apart en privé.

## Volgende fysieke stap

Verbind één controller via USB. Identificeer eerst het echte C3/S3-board, device-ID, huidige firmware en instellingen. Maak waar nodig een versleutelde flash/NVS-backup. Flash uitsluitend na expliciete provisioningopdracht, met bevestigd board, poort, offset en passend image; geen erase-all of automatische reset van configuratie.

Laat alleen de twee echte IDs toe. Verander de bestaande portalcloud-URI naar https://post-fax.vercel.app. Verifieer NTP/TLS, sessie/state en verse fysieke claim. Test de eerste printer volledig vóór de tweede. De firmwarebron in firmware/ is nu de HTTPS-implementatie; Downloads en docs/firmware-reference zijn rollbackreferenties.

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
