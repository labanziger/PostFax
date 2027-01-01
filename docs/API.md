# PostFax API v1

Alle payloads zijn JSON. Fouten: `{ "error": "Nederlandse uitleg" }`. 400 invoer/ongeldige code, 401 login, 403 bevoegdheid/CSRF, 404 afgeschermde resource, 409 toestandconflict, 429 limiet. Bij mutaties: `Content-Type: application/json`, sessiecookie en `X-CSRF-Token`. Browser-origin moet de geconfigureerde publieke origin zijn; development accepteert daarnaast localhost/127.0.0.1 op dezelfde poort. Geen browser-MQTT of algemene persoonlijke remote-print-API.

## Sessies en accounts

| Methode / pad | Body → resultaat |
|---|---|
| GET `/health` | databasecontrole en MQTT-workerstatus, 503 bij onbeschikbaar |
| GET `/api/session` | `{user,csrf,admin,simulator,profile}`; zet CSRF en sessiecookie |
| POST `/api/auth/register` | `{username,password,display_name}` → 201 `{user,csrf}`; naam `[a-z0-9_]{3,24}`, wachtwoord 12–128 tekens |
| POST `/api/auth/login` | `{username,password}` → nieuwe sessie en CSRF |
| POST `/api/auth/logout` | `{}` → sessie vernietigd |
| PATCH `/api/me` | `{display_name,bio,discoverable,avatar?}` → publiek eigen profiel; avatar data:image/png/jpeg/webp; null verwijdert |
| POST `/api/me/password` | `{current,password}` → wisselt wachtwoord en beëindigt andere sessies |
| GET `/api/notifications` | laatste 20 inhoudsvrije meldingen |
| POST `/api/notifications/seen` | `{}` → markeert eigen meldingen gezien |

Publiek profiel: `{id,username,display_name,bio,avatar,discoverable}`. Password-hash, credentials en netwerkinformatie ontbreken altijd. Alle gebruikersroutes hieronder vereisen login.

## Adresboek

| Methode / pad | Werking |
|---|---|
| GET `/api/users?q=naam` | maximaal 40 ontdekbare profielen, relatie/requester/blocked_by voor huidig account |
| GET `/api/friends` | relaties met profiel en `has_printer`, geen device-ID of netwerkdata |
| POST `/api/friends/{userUUID}/{action}` | `{}`; action: request, accept, decline, cancel, remove, block, unblock |

Alleen de ontvanger accepteert/declinet een pending verzoek. Alleen de requester trekt het in. Alleen de blokkerende partij heft een blokkade op. Accepted geldt bidirectioneel. Concurrente wijzigingen en duplicaten worden transactioneel afgehandeld.

## Groepen

| Methode / pad | Werking |
|---|---|
| GET `/api/groups` | eigen groepen en uitnodigingen, met leden; `code` (de groepslink) alleen voor leden |
| POST `/api/groups` | `{name,user_ids?}` → `{id}`; alleen vrienden kun je direct uitnodigen |
| GET / POST `/api/groups/join/{code}` | groep bekijken / meedoen via de link `/groep/{code}` |
| POST `/api/groups/{UUID}/invite` | `{user_ids}`; ieder lid |
| POST `/api/groups/{UUID}/accept`, `/leave` | uitnodiging accepteren; verlaten of afwijzen |
| POST `/api/groups/{UUID}/rename`, `/link`, `/remove`, `/delete` | alleen de beheerder van de groep; `remove` vernieuwt ook de link |

Groepsleden kunnen elkaar via de groep post sturen zonder vrienden te zijn. Een blokkade gaat altijd voor.

## Abonnementen

Een abonnement kan van iedereen zijn: een buurt, een vereniging, één persoon. Wat de redactie plaatst, komt bij elke abonnee met een printer in de wachtrij. Alleen makers kunnen plaatsen en beheren: beheerders, en wie een beheerder in Beheer op Maker zet (`POST /api/admin/users/{UUID}/maker` met `{enabled}`, alleen vanuit de browser). Wie geen maker meer is, kan niets meer plaatsen, ook niet met een sleutel. In de code heet een abonnement `channel` en een geplaatste bon `issue`.

### Plaatsen met een sleutel: `/api/post`

Voor scripts en programma's. Maak de sleutel in de Redactie bij het abonnement, onder Automatisch. Je ziet hem één keer. De sleutel hoort bij één abonnement en kan alleen daarin plaatsen, opvragen en intrekken. Geen cookie, sessie of CSRF nodig.

```sh
curl -X POST "https://post-fax.vercel.app/api/post?id=weer-2027-01-01&title=Weerbericht" \
  -H "Authorization: Bearer $ABONNEMENT_SLEUTEL" \
  -H "Content-Type: image/png" \
  --data-binary @weer.png
```

| Methode | Werking |
|---|---|
| POST `/api/post?id=…&title=…` | De body is de PNG zelf: precies 384 pixels breed, 1–3900 hoog, hoogstens 4 MB. Zwart-wit wordt pixel voor pixel geprint, zonder schalen of rasteren. Grijs wordt zwart (donkerder dan 128) of wit, doorzichtig wordt wit; `exact:false` zegt dat er grijs in zat |
| GET `/api/post?id=…` | hoe het ermee staat; `id` is je eigen id of dat van PostFax |
| DELETE `/api/post?id=…` | intrekken: waar de bon nog wacht, wordt hij niet geprint |

- `id` (hoogstens 200 tekens): kies er zelf een per bon. Hetzelfde id nog eens met dezelfde afbeelding geeft 200 met `duplicate:true` en print niets dubbel, ook als de bon is ingetrokken. Met een andere afbeelding is het 409. Zonder `id` is elke aanvraag een nieuwe bon. Een id wordt minstens 90 dagen onthouden.
- `title` (hoogstens 80 tekens): alleen te zien op de site, niet op de bon.
- Volgorde: wacht op het antwoord voor je de volgende stuurt, dan komen de bonnen bij iedereen in die volgorde in de wachtrij.

Antwoord, 201 bij een nieuwe bon:

```json
{"id":"…","ref":"weer-2027-01-01","title":"Weerbericht","state":"sent","height":640,"length_mm":93,"created_at":1798800000000,"expires_at":1799404800000,"printers":{"total":3,"printed":0,"waiting":3,"stopped":0},"duplicate":false,"exact":true}
```

`state`: `sending` (aangenomen, het uitdelen gaat vanzelf verder), `sent` of `withdrawn`. `printers` telt printers, nooit wie: `printed` is door de printer gemeld, `stopped` is ingetrokken, verlopen, opgezegd of weggegooid. `total:0` is geen fout: er is dan nog geen abonnee met een printer, en wie later abonnee wordt, krijgt deze bon niet.

Fouten: 400 (de uitleg zegt wat er mis is met de PNG), 401 sleutel onbekend of ingetrokken, 403 abonnement stilgezet of de maker van de sleutel mag niet meer plaatsen, 404 bon onbekend, 409 id al gebruikt, 413 te groot. Bij 5xx of een verbroken verbinding: nog eens sturen met hetzelfde `id`.

### Op de site (met login)

| Methode / pad | Werking |
|---|---|
| GET `/api/channels/search?q=` | openbare abonnementen die je nog niet hebt, met `rhythm` (aantal en gemiddelde hoogte over 30 dagen) |
| GET `/api/channels/by-code/{code}` | wat de pagina `/abonnement/{code}` toont; eerdere bonnen van een besloten abonnement alleen voor abonnees en redactie |
| POST `/api/channels/by-code/{code}/subscribe`, `/report` | abonneren; melden met `{reason}` |
| POST `/api/channels/{UUID}/pause`, `/unsubscribe` | `{paused}`; opzeggen gooit ook weg wat nog wacht |
| POST `/api/channels` | `{name,description,public,keep_days}` → `{id}`; `keep_days:null` laat bonnen altijd wachten |
| GET `/api/channels/{UUID}` | redactie: cijfers, bonnen, makers, sleutels; namen van abonnees alleen bij een besloten abonnement |
| POST `/api/channels/{UUID}/issues` | redactie: `{bitmap,height,id?,title?}`, zelfde antwoord als `/api/post` |
| POST `/api/channels/{UUID}/issues/{UUID}/withdraw`, `/keys`, `/keys/{UUID}/revoke`, `/leave` | redactie |
| POST `/api/channels/{UUID}/settings`, `/link`, `/editors`, `/editors/remove`, `/owner`, `/subscribers/remove`, `/delete` | alleen de eigenaar |
| GET `/api/admin/channels`, POST `/api/admin/channels/{UUID}/suspend`, `/restore` | Beheer: openbare en gemelde abonnementen, stilzetten |

Een abonnement geeft niemand het recht om gewone post te sturen. Een blokkade gaat altijd voor; dat wordt vlak voor het printen nog eens nagekeken.

## Apparaten en post

| Methode / pad | Body / werking |
|---|---|
| GET `/api/devices` | alleen eigen apparaten; status, fw, board, pending-count en inhoudsvrije queue |
| POST `/api/devices/claim` | `{code}`; tijdelijke code, case-insensitive, spaties/streepjes genegeerd; atomair eenmalig |
| POST `/api/devices/{deviceID}/action` | `{action,confirm?}`; identify, ping, get_state, open_portal, reboot, reset_credentials, remove |
| POST `/api/renders` | `{blocks:[...]}` → 201 `{id,height,digest,estimated_mm,preview_url}` |
| GET `/api/renders/{UUID}/preview` | alleen eigen nog niet verzonden actieve render, exacte PNG uit packed raster |
| POST `/api/messages` | `{recipient_ids:[userUUID],group_ids:[UUID],bitmap,height,only?}` → 201 `{results:[{recipient_id,name,id,state}]}`; per ontvanger `error` of `no_printer` als het daar niet lukte. `only` herhaalt voor een deel van de ontvangers. Oudere vorm: `{recipient_id,render_id}` → `{id,state:"pending"}`. Geen maximum aan ontvangers, berichten of papier |
| GET `/api/dispatch` | laatste 300 eigen verzendbevestigingen; berichten van één keer versturen delen `send_id` |
| POST `/api/messages/{UUID}/resolve` | `{action,accept_risk?}`; discard, retry, printed; alleen ontvanger |

`open_portal`, `reboot`, `reset_credentials`, `remove` vereisen `confirm:true`. Reset behoudt eigendom en opent 10 minuten credential-herregistratie. Remove weigert bij onopgeloste post; normale gebruikers kunnen nooit een onbekend MAC-ID op zichzelf registreren. Discard weigert bij reeds verstuurde/onzekere prints. Retry bij onzeker vereist `accept_risk:true`, houdt het bericht pending en vereist een nieuwe fysieke druk. Printed is een handmatige fysieke controle en wordt **geen** device-reported bevestiging.

Tekstblok:

```json
{"type":"text","text":"Lieve Zoë,\nEen brief uit België.","size":24,"align":"left","font":"sans"}
```

size: 20/24/32/40; align: left/center/right; font: sans/mono. Maximaal 6000 tekens per blok. Maximaal 16 blokken.

Beeldblok:

```json
{"type":"image","data":"data:image/jpeg;base64,...","height":420,"brightness":15,"contrast":1.1,"crop":{"x":0.1,"y":0.1,"width":0.8,"height":0.8}}
```

PNG/JPEG/WebP, maximaal 4 MB, maximaal 16 miljoen decodepixels. Crop is genormaliseerd 0–1 en moet geheel binnen de afbeelding liggen. Server corrigeert oriëntatie, schaalt/dithert en weigert een totale rasterhoogte boven het centrale profiel. Client mag nooit tekst/QR apart naar de firmware sturen.

## Bestanden

`GET /files/{renderUUID}.bin?e={expiryMs}&s={HMAC}` is alleen beschikbaar tijdens een daadwerkelijk verstuurde of nog onopgeloste print. Link wordt op dispatch aangemaakt, standaard 30 minuten geldig. Geen cookies/custom headers nodig. HTTP 200, raw bytes, exact Content-Length, geen redirects, compressie of chunking. Deletion-intent trekt de link onmiddellijk in; de bytes worden daarna herhaalbaar verwijderd. `GET /firmware/{releaseUUID}.bin?...` gebruikt afzonderlijke signature-resourcebinding.

## Beheer

Alleen beheerders: wie een andere beheerder in Beheer aanzet, en accounts in `ADMIN_USERNAMES`. Zolang nog niemand beheerder is, mag elk account erin (behalve met `ADMIN_MODE=restricted`); de eerste keuze sluit dat af, en wie kiest blijft zelf beheerder.

| Methode / pad | Body / werking |
|---|---|
| GET `/api/admin` | devices, jobs, inhoudsvrije commandstatussen, audit, releases, ota, productie-gates |
| POST `/api/admin/devices/{ID}/config` | bestaande firmwarevelden + `confirm:true`; strikt gevalideerd |
| POST `/api/admin/devices/{ID}/test-print` | `{height:96,confirm:true}` of `{height:3900,confirm:true}`; uitsluitend vaste diagnostische rasterbon, twee feedregels |
| POST `/api/admin/releases` | `{board,version,binary:base64}` → release met echte SHA-256 en bestandsgrootte |
| POST `/api/admin/ota` | `{device_id,release_id,confirm:true}`; boardmatching, printervrijheid, aparte bevestiging en productie-TLS vereist |
| GET `/api/admin/devices/{ID}` | één printer volledig: ruwe state, laatste 20 commands (state, sent_at, ack_at), updates en jobs |
| GET `/api/admin/devices/{ID}/logs` | `?limit=` (max 500), `?before=<id>` en `?since=<ms>` nieuwste eerst; `?after=<id>` oudste eerst, om een log te volgen |
| POST `/api/admin/devices/{ID}/action` | ook `{action:'watch',minutes:0–30}`: de printer pollt zo lang elke 2 s. Commands geven `command_id` terug |
| POST `/api/admin/users/{UUID}/admin`, `/maker` | `{enabled}`; alleen vanuit de browser. Jezelf uitzetten als beheerder kan niet |
| GET/POST/DELETE `/api/admin/tokens` | sleutels voor `scripts/pfx.js`; POST alleen vanuit de browser, de sleutel komt één keer terug |

Met `Authorization: Bearer pfx_…` (een sleutel uit Beheer) werken alle `/api/admin`-routes zonder cookie of CSRF, behalve sleutels maken en ontkoppelen, sleutel wissen of vergeten. Andere routes weigeren een sleutel.

Config ondersteunt name (max32), led_max (0–255), printer_baud (1200–921600), heat.enabled/dots/time/interval, button_normally_closed en low_tx_power. Geen Wi-Fi/brokerwijziging via cloud. OTA-routes installeren nooit automatisch updates en kunnen niet door gewone gebruikers aangeroepen worden.

## Development-only simulator

Login, developmentmodus én loopback-bronadres vereist. Browser krijgt nooit simulatorcredentials.

| Methode / pad | Werking |
|---|---|
| GET `/api/dev/sim` | eigen aangemaakte simulators |
| POST `/api/dev/sim` | `{name}` → nieuwe willekeurige Slip-ID, echte MQTT-verbinding |
| GET `/api/dev/sim/{ID}` | eigen simulatormetadata en tijdelijke fysieke uitvoerlinks |
| POST `/api/dev/sim/{ID}/control` | `{action}`: short, double, long, offline, online, paper_ok, paper_out, paper_unknown, lose_terminal, partial_download, printer_busy, reboot, normal_speed, fast_speed |
| GET `/api/dev/sim/{ID}/paper/{jobUUID}` | PNG van de tijdelijke gesimuleerde fysieke papieruitvoer |

Short/double verstuurt het bestaande MQTT-button-event; geen directe wachtrijmutatie via simulator-API. Claimbonscan gebeurt uit de daadwerkelijk gedownloade rasterbytes. Laatste acht succesvolle job-IDs worden bewaard, precies als de actuele firmware.
