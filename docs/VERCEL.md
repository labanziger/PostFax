# Vercel website en permanente PostFax-service

## Waarom de oorspronkelijke build faalde

Vercel zoekt een bekende entrypointbestandsnaam die rechtstreeks `express` importeert en de app exporteert of een listener start. `src/server.js` start de permanente service, maar importeert Express indirect via `src/api.js`. Het nieuwe rootbestand `app.js` is het Vercel-entrypoint en exporteert rechtstreeks een Express-app.

## Vercel-instellingen

| Instelling | Waarde |
|---|---|
| Root Directory | `./` |
| Application Preset | Express / Node; `vercel.json` selecteert Express |
| Install Command | `npm ci` |
| Build Command | Geen override |
| Output Directory | Geen override; niet op `public` instellen |
| Node.js | 24.x |
| Environment Variable | `POSTFAX_BACKEND_URL=https://backend.example.com` |

Vervang het voorbeeld door de werkelijke HTTPS-origin van je permanente PostFax-server. Gebruik geen pad, logininformatie, localhost, de Vercel-site zelf of een andere deployment van deze gateway. Stel deze variabele in voor de gewenste Vercel-omgevingen en deploy opnieuw.

Alleen `POSTFAX_BACKEND_URL` hoort bij de gateway. Databasecredentials, session/download/worker-secrets en MQTT/TLS-configuratie horen op de permanente backend. De gateway importeert geen renderer, database, broker of simulator en schrijft geen gebruikersdata naar de Vercel-filesystem.

## Permanente backend

1. Draai de bestaande `src/server.js`-service op een permanente server met persistente opslag, PostgreSQL en een MQTT TLS-listener. De meegeleverde Docker Compose-route is het startpunt.
   Voor de gekozen Supabase-database: gebruik de backendconfiguratie in [SUPABASE.md](SUPABASE.md).
2. Geef de backend een publiek bereikbaar HTTPS-adres; dit wordt `POSTFAX_BACKEND_URL` op Vercel.
3. Zet **op de backend** `PUBLIC_URL` op de definitieve HTTPS-origin van de Vercel-website. De backend gebruikt dit voor CSRF-origincontrole en ondertekende bitmap/firmwaredownloads.
4. Zet **op de backend** `MQTT_PUBLIC_URL` expliciet op de werkelijke publieke `mqtts://`-broker-URL. De broker staat niet op Vercel. Zorg dat printers het certificaat daadwerkelijk vertrouwen.
5. Gebruik de bestaande productiegates en configuratie uit [HARDWARE.md](HARDWARE.md). Zet verificatievlaggen uitsluitend na de bijbehorende fysieke/TLS-tests. De gateway omzeilt deze controles niet.

De gateway stuurt `/api`, `/files`, `/firmware` en `/health` naar dezelfde backend. Cookies, CSRF-token, originele Origin, queryparameters en binaire downloads blijven behouden. `/internal/local-diagnostics` wordt niet doorgestuurd. De backend ziet HTTPS via `X-Forwarded-Proto`; zijn bestaande `trust proxy`-instelling in productiemodus zorgt voor Secure-sessiecookies.

De gateway geeft het door Vercel vastgestelde client-IP door. Configureer een eventuele extra reverse proxy voor de backend om uitsluitend vertrouwde proxyheaders te behouden, zodat de bestaande rate limits per bezoeker blijven werken.

Vercel-previewdomeinen zijn niet automatisch toegestane CSRF-origins op een productiebackend. Gebruik een aparte stagingbackend met de juiste `PUBLIC_URL` voor functionele previewtests; zet CSRF-controle niet uit.

## Controle na deployment

- Zonder backend: websitebestanden en navigatieroutes zijn bereikbaar; `/api/session` en `/health` geven 503 met `BACKEND_NOT_CONFIGURED`. De site toont dat de service nog niet is aangesloten. Dit is geen functionele volledige PostFax-installatie.
- Met backend: `/health` geeft pas 200 als de backenddatabase en MQTT-worker gezond zijn. Controleer daarna accountregistratie/login, sessiecookies, vrienden, een claim en een daadwerkelijke printronde.
- Backend onbereikbaar: de gateway geeft 502 met `BACKEND_UNAVAILABLE`; statuscodes van een bereikbare backend blijven behouden, inclusief diens 503-healthstatus.

De gateway streamt uploads en downloads, maar Vercel Function-limieten blijven van toepassing. De bestaande backend accepteert grotere uploads dan Vercels standaard 4,5 MB-requestlimiet; grote foto/firmwareuploads moeten binnen die limiet blijven of via een aparte directe-uploadroute worden ingericht. Een Vercel Function heeft bovendien een maximale requestduur. Dit is geen MQTT-tunnel.

Officiële documentatie: [Express op Vercel](https://vercel.com/docs/frameworks/backend/express), [Function-limieten](https://vercel.com/docs/functions/limitations).
