# Supabase voor PostFax

Project [iyvjxfqpyhscifuhruqt](https://supabase.com/dashboard/project/iyvjxfqpyhscifuhruqt), API https://iyvjxfqpyhscifuhruqt.supabase.co. PostgreSQL bewaart accounts, sessies, vriendschappen, devices, commando's, printqueues en herstelstatus. Storage bewaart privé-renders, previews en firmware. Browsertoegang loopt via PostFax-autorisatie, sessies en CSRF.

## PostgreSQL

Gebruik Connect → Session pooler, poort 5432, in de genegeerde .env en Vercel-productieconfiguratie:

```dotenv
DATABASE_URL=postgresql://postgres.iyvjxfqpyhscifuhruqt:YOUR_PERCENT_ENCODED_PASSWORD@aws-0-eu-west-1.pooler.supabase.com:5432/postgres
DATABASE_SCHEMA=postfax
```

Als alternatief bouwt PostFax de URI uit SUPABASE_PROJECT_REF, SUPABASE_DB_HOST en SUPABASE_DB_PASSWORD; een expliciete DATABASE_URL heeft voorrang. Een HTTPS-project-URL of API-key vervangt het PostgreSQL-wachtwoord niet.

`npm run db:check` controleert zonder credentials te tonen of gegevens te wijzigen. Maak eerst een backup met `npm run db:backup`. `npm run db:init` past basisschema en ontbrekende src/migrations-bestanden transactioneel toe, met migratieledger en advisory lock. Vercel cold starts migreren niets en doen geen startup-recovery. Bestaande PGlite-accounts en berichten worden niet gemigreerd.

Het schema postfax staat los van de exposed Data API-schemas. anon en authenticated mogen geen schema-USAGE/tabelrechten hebben. Supabase staat public hier niet toe als applicatieschema. PostgreSQL verifieert CA en hostname met [infra/supabase-root.crt](../infra/supabase-root.crt). Verificatie wordt nooit uitgezet om fouten te omzeilen. Elke warme Vercel-instance gebruikt maximaal één verbinding en stelt eerst search_path in. Transaction pooler op 6543 wordt geweigerd.

## Private Storage

```dotenv
SUPABASE_URL=https://iyvjxfqpyhscifuhruqt.supabase.co
SUPABASE_SECRET_KEY=YOUR_SERVER_ONLY_SECRET_KEY
SUPABASE_STORAGE_BUCKET=postfax-private
```

De aangemaakte bucket is privé, met een objectlimiet van 4.000.000 bytes. De moderne secret key is uitsluitend op de server beschikbaar. `npm run cloud:setup` maakt/verifieert de bucket en schrijft genegeerde deploymentconfiguratie. Herhaal deze initiële configuratie niet blind na fysieke enrollment.

De adapter behoudt byte-exacte .bin-renders, bijbehorende PNG en firmwareobjecten. Geen openbare objectlinks. PostFax controleert preview-ownership en expirerbare downloadtokens bij elke aanvraag. Na voltooiing of bewust weggooien wordt downloadtoegang direct ingetrokken. Verwijdering wordt onmiddellijk geprobeerd; mislukte deletes blijven duurzaam staan voor onderhoud. Oude losse renderuploads worden na een uur opgeruimd.

## Onderhoud

`npm run cloud:scheduler` installeert pg_cron, pg_net, Vault en [infra/supabase-cron.sql](../infra/supabase-cron.sql). Alleen het eigen schema en twee eigen cronjobs worden beheerd. URL en WORKER_SECRET staan in Supabase Vault.

Sinds 2026-12-16 houdt de app zichzelf bij: elke printerpoll en app-refresh draait een korte onderhoudsronde, `clean()` hoogstens elke tien minuten. Cron is dan niet meer nodig. Draai [infra/supabase-cron-retire.sql](../infra/supabase-cron-retire.sql) in de SQL-editor zodra productie die build draait (`/health` toont `"migration": "005-declared-led.sql"` of later; een `commit`-veld alleen zegt niets); `infra/supabase-cron.sql` zet Cron weer terug.

Elke 15 seconden controleert PostgreSQL of onderhoud nodig is: deletes, verlopen jobs/renders, stale devices of een laatste run ouder dan 15 minuten. Alleen dan volgt een geauthenticeerd HTTPS-verzoek naar /api/internal/maintenance. De server gebruikt een lease tegen overlap. Timeouts worden onzeker; ze geven nooit nieuwe printautorisatie. Alleen schedulerlogs van deze applicatie worden na 24 uur gepruned.

## Backup en herstelcontrole

`npm run db:backup` maakt een AES-256-GCM-versleuteld, gecomprimeerd archief van eigen tabellen en actieve privéobjecten. Het ontsleutelt de snapshot en controleert tabelherstel in een tijdelijke schema-transactie die wordt teruggedraaid; objectdigests worden vergeleken. Archief en sleutel staan onder genegeerd data/backups/. Bewaar restore-key.bin afzonderlijk en privé; zonder die sleutel is herstel onmogelijk.

Het commando bewaart maximaal zeven dagen aan zelfgemaakte archieven wanneer het draait. Er is geen automatische lokale backup wanneer de pc uitstaat. De softwarecontrole bewijst geen volledige disaster-recoveryoefening met echte pilotinhoud; leg die vóór lancering apart vast. Herstel nooit over actieve queues zonder onderhoudsvenster en bewuste afhandeling van onzekere prints.

Officiële bronnen: [PostgreSQL-verbindingen](https://supabase.com/docs/guides/database/connecting-to-postgres), [SSL](https://supabase.com/docs/guides/platform/ssl-enforcement), [Cron](https://supabase.com/docs/guides/cron).
