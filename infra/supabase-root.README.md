# Supabase publieke root-CA

`supabase-root.crt` is een publiek CA-certificaat, geen privésleutel. Het wordt alleen gebruikt om de TLS-verbinding van PostFax naar Supabase PostgreSQL te verifiëren.

Bron: <https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt>

De URL is gecontroleerd tegen de [officiële dashboardconfiguratie](https://github.com/supabase/supabase/blob/master/apps/studio/hooks/custom-content/custom-content.json), onder `ssl:certificate_url`, met `env=prod`. De CA-subjectnaam is `Supabase Root 2021 CA`.

SHA-256 van het meegeleverde bestand: `700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7`.

Bij een toekomstige CA-rotatie: download het nieuwe certificaat via de Supabase Database Settings, verifieer de bron en vervang dit bestand of stel `DATABASE_SSL_ROOT_CERT` in op de backend. Controleer daarna `npm run db:check`; certificaat- en hostnamecontrole blijven aan.
