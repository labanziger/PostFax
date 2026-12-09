# PostFax op Vercel

De productiepilot staat op **https://post-fax.vercel.app**, project `post-fax`, team `labanzigers-projects`. `app.js` exporteert de echte Express-applicatie. De oude backendgateway is vervangen; POSTFAX_BACKEND_URL is niet meer nodig.

## Instellingen

| Instelling | Waarde |
|---|---|
| Root Directory | ./ |
| Application Preset | Express / Node; vastgelegd in vercel.json |
| Install Command | npm ci |
| Build Command / Output Directory | Geen overrides |
| Node.js | 24.x |
| Functionduur | Maximaal 60 seconden |
| Transport | https-poll |

Vercel verzorgt website, browser-API, devicesessies, korte exchanges en rendering. PostgreSQL en privé-Storage staan op Supabase. Elke warme functioninstance heeft maximaal één databaseverbinding. Geen broker, intervalworker, diskdatabase, lokale secrets, migraties of startup-recovery bij cold starts.

## Productieconfiguratie

- DATABASE_URL en DATABASE_SCHEMA=postfax: Session pooler met geverifieerde TLS.
- SUPABASE_URL, SUPABASE_SECRET_KEY en SUPABASE_STORAGE_BUCKET=postfax-private.
- Afzonderlijke SESSION_SECRET, DOWNLOAD_SECRET en WORKER_SECRET, minimaal 32 tekens.
- PUBLIC_URL=https://post-fax.vercel.app en TRANSPORT=https-poll.
- PILOT_MODE=true, REQUIRE_INVITE=true, ENABLE_SIMULATOR=false.
- ALLOW_ENROLLMENT=false tot de twee echte IDs bekend zijn. Daarna uitsluitend gecontroleerde enrollment met een exacte ENROLLMENT_ALLOWLIST van maximaal twee IDs.
- ADMIN_USERNAMES=labanziger: alleen deze exacte username krijgt beheerrechten.
- Fysieke verificatievlaggen blijven false totdat de proeven zijn uitgevoerd. TLS_TEST_EVIDENCE verwijst daarna naar het bewijs.

Productievariabelen zijn via de CLI ingesteld; geheimen als Secret. De genegeerde .env en data/vercel-production.env bevatten operatorconfiguratie. Commit die nooit.

## Deployment

```powershell
npm.cmd ci
npm.cmd run check
npm.cmd test
npm.cmd run db:backup
npm.cmd run db:init
vercel.cmd deploy --prod --yes
npm.cmd run cloud:verify
```

Pas versiegebonden migraties expliciet toe vóór de nieuwe code. Laat Vercel dependencies installeren voor de Linux-renderer; gebruik geen Windows-prebuilt deployment. Gelicentieerde fonts en de publieke Supabase-CA worden meegebundeld.

Voor een nieuwe installatie: `npm run cloud:setup` maakt/verifieert de private bucket en schrijft een genegeerd productie-envbestand. `node scripts/vercel-env.js` importeert dit in het gekoppelde project. Dit is initiële setup: controleer bestaande configuratie vóór herhalen, omdat setup enrollment sluit en verificatievlaggen op false zet. `npm run cloud:scheduler` installeert onderhoud met de bijbehorende Vault-secret. Zie [SUPABASE.md](SUPABASE.md).

## Controle en grenzen

Cloud-verificatie controleert health, sessiecookies/CSRF, device- en onderhoudsautorisatie, privé-Storage en onderhoud. Het maakt en verwijdert een eigen opslagprobe, zonder accounts of printerjobs aan te maken. Het resultaat staat zonder secrets in data/cloud-verification.json.

Health geeft pas 200 als de database met actuele migraties en private bucket bereikbaar zijn. Het rapporteert transport:https-poll, pilot:true en launch_ready:false zolang fysiek bewijs ontbreekt.

De browser ververst zichtbaar elke 30 seconden en onmiddellijk na acties/focus. Compositie-JSON is begrensd op 4.000.000 bytes; foto's worden vóór upload verkleind. Devices pollingen normaal elke 30 seconden en wisselen relevante events onmiddellijk uit. Geen long polls of persistente verbindingen.

Gebruik geen previewdomain met productiecredentials: CSRF, ondertekende links en firmware-origin horen bij de vaste productiehost. Staging heeft een eigen schema/bucket/secrets nodig.

C3/S3-images, USB-instructies en rollback: [firmware/README.md](../firmware/README.md). De twee echte IDs, fysieke provisioning/acceptatie en de 48-uursproef met gemeten gratis quota zijn nog launchvoorwaarden. Zie [ACCEPTANCE.md](ACCEPTANCE.md).

Officiële documentatie: [Express op Vercel](https://vercel.com/docs/frameworks/backend/express), [Function-limieten](https://vercel.com/docs/functions/limitations).
