# Supabase PostgreSQL voor PostFax

Het gekozen project is [de PostFax Supabase-database](https://supabase.com/dashboard/project/iyvjxfqpyhscifuhruqt). De project-API is `https://iyvjxfqpyhscifuhruqt.supabase.co`.

PostFax praat vanuit de permanente backend rechtstreeks PostgreSQL met de Supabase Session pooler. Accounts, sessies, vriendschappen en printerqueues gebruiken de bestaande relationele database en autorisatie in PostFax. Er is geen Supabase API-key nodig voor deze verbinding.

## Backendconfiguratie

Kopieer **Connect → Direct → Session pooler → URI** uit het dashboard en stel op de backend in:

```dotenv
DATABASE_URL=postgresql://postgres.iyvjxfqpyhscifuhruqt:YOUR_PERCENT_ENCODED_PASSWORD@aws-0-eu-west-1.pooler.supabase.com:5432/postgres
DATABASE_SCHEMA=postfax
```

Gebruik het echte databasewachtwoord uit je eigen geheime configuratie. De `.env` is uitgesloten van Git. Passwords met speciale tekens moeten percent-encoded zijn in de URI.

Als alternatief voor `DATABASE_URL` ondersteunt de backend deze variabelen en encodeert het wachtwoord zelf:

```dotenv
SUPABASE_PROJECT_REF=iyvjxfqpyhscifuhruqt
SUPABASE_DB_HOST=aws-0-eu-west-1.pooler.supabase.com
SUPABASE_DB_PASSWORD=YOUR_DATABASE_PASSWORD
DATABASE_SCHEMA=postfax
```

Een expliciete `DATABASE_URL` heeft voorrang. Voor Docker Compose gebruik je de eerste variant (`DATABASE_URL`): de appcontainer ontvangt deze URI en de schemainstelling vanuit Compose. De ongebruikte meegeleverde PostgreSQL-container kan blijven bestaan; zijn data wordt niet gewijzigd of naar Supabase gemigreerd.

## Verbinding en tabellen controleren

```powershell
npm.cmd run db:check
npm.cmd run db:init
npm.cmd run db:check
```

- `db:check` toont alleen verbinding, TLS-verificatie, het schema en eventuele toegang van Supabase-browserrollen. Er worden geen gebruikers- of printergegevens aangemaakt.
- `db:init` maakt 17 PostFax-tabellen en hun indexes aan, in één transactie in het eigen schema. Het commando en de normale backendstart zijn idempotent.
- Bestaande accounts en post in de lokale PGlite-database worden niet automatisch overgezet. Supabase begint met lege PostFax-tabellen.

## TLS en schema

Supabase-verbindingen gebruiken automatisch `sslmode=verify-full` met het publieke Supabase-rootcertificaat uit [infra/supabase-root.crt](../infra/supabase-root.crt). Een andere CA kan via `DATABASE_SSL_ROOT_CERT=/path/to/root.crt` of een expliciete `sslrootcert`-URIparameter worden opgegeven. Certificaatcontrole wordt niet uitgezet om verbindingsfouten te omzeilen.

De standaard is het eigen schema `postfax`. Het schema hoort niet bij de exposed schemas van de Supabase Data API. Verleen `anon` en `authenticated` geen schema-USAGE of rechtstreekse tabelrechten; alle browserverzoeken lopen via de bestaande PostFax-API. De huidige implementatie staat `public` niet toe als PostFax-schema op Supabase.

Gebruik Direct connection of Session pooler op 5432. Elke gepoolde verbinding krijgt het juiste `search_path` voordat deze beschikbaar wordt. Transaction pooler op 6543 is niet geschikt voor deze sessie-instelling en wordt geweigerd. De permanente backend beheert één pool van maximaal acht verbindingen met een connectietimeout van tien seconden.

## Verhouding tot Vercel

Deze databaseverbinding hoort op de permanente PostFax-backend. De Vercel-gateway gebruikt alleen `POSTFAX_BACKEND_URL`. Supabase levert hier PostgreSQL; de MQTT-broker, renderer, bestandsopslag en worker draaien nog steeds op de permanente backend. Het aansluiten van de database maakt nog geen publiek bereikbare backend-URL aan.

Officiële bronnen: [Supabase PostgreSQL-verbindingen](https://supabase.com/docs/guides/database/connecting-to-postgres), [SSL](https://supabase.com/docs/guides/platform/ssl-enforcement).
