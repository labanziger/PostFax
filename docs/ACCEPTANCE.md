# MVP-acceptatie — stand 1 december 2026

De lokale softwareketen is functioneel. **Het volledige fysieke MVP is pas behaald wanneer ook twee echte printers, papierkalibratie en geverifieerde TLS op verschillende internetnetwerken zijn afgetekend.** De simulator telt niet als vervanging voor die fysieke criteria.

## Uitgevoerde softwarechecks

`npm test`: **22 tests geslaagd** bij de laatste volledige run; twee accounts met echte MQTT-simulators, echte HTTP-downloads en persistente PostgreSQL (PGlite) op schijf. `npm run check`: **18 JavaScript-bestanden, 0 syntaxfouten**. Referentiecontrole: **17 firmwarebronbestanden, 0 wijzigingen** tegenover de actuele aangeleverde src-map. Tests gebruiken tijdelijke data en raken fysieke printers niet aan.

Browser: registratie, QR-claimbon ontvangen en koppelen, Mijn drukpers, tekst met Nederlandse diakritische tekens en exact renderpreview gecontroleerd. Printing Room op 390px telefoonbreedte gecontroleerd zonder horizontale overflow. Volledige tweegebruikers-correspondentie is via de HTTP/MQTT-integratietest bewezen; niet elk foutscenario is met handmatige browserklikken doorlopen.

## Criteria uit Masterprompt V6

| Criterium | Bewijs / actuele status |
|---|---|
| Bestaande firmware compatibel zonder onnodige wijzigingen | Alle actuele bronbestanden gelezen, referentie en hashes bewaard. Originele firmware ongewijzigd. Fysieke verbinding nog aftekenen. |
| Twee fysieke Slip v1-printers verbinden | Software/broker gereed; **fysieke test open**. |
| Verschillende internetnetwerken, geverifieerde encryptie | TLS-broker/config en productiestart-gates aanwezig; **productiecertificaten, embedded CA en fysieke TLS-test open**. |
| Printer veilig aan account koppelen | TOFU-hash + topic-ACL + geprinte 128-bit code/QR, verlopen/hergebruik geweigerd; HTTP/MQTT-test en browserclaim geslaagd. |
| Profielen en unieke usernames | Registratie, profiel/biografie/avatar en privacy; unieke databaseconstraint getest. |
| Gebruikers ontdekken | Username/naam zoeken, discoverable-filter, blokkaderegels; API-integratie getest. |
| Verzoek sturen en accepteren | State machine in database; integratietest. |
| Bidirectionele vriendschap | Eén accepted accountrelatie voor beide richtingen; geen device-ID-uitwisseling nodig. |
| Onbevoegden kunnen niet printen | Pending/outsider/blocked verzending geweigerd; owner/adminrechten op server; geen algemene print-API. |
| Tekst en afbeeldingen combineren | Meerdere tekst/fotoblokken, volgorde, crop, brightness/contrast, typografie; rendererfoto + tekstraster getest. |
| Exact monochroom afdrukvoorbeeld | PNG uit gedecodeerde canonical raw bytes; pixelvergelijking geslaagd. |
| 384px, 1-bit raw formaat | MSB/zwart=1/rijvolgorde/48bytes per rij, fixturetest. |
| Maximaal 3900 rasterrijen | Centrale profielvalidatie; 0/1/3899/3900/3901/8000 en 383/384/385 grensgevallen getest. |
| Maximale bitmap exact 187200 bytes | Grens- en groottevalidatie getest; vaste admin-kalibratiebitmap beschikbaar. |
| Twee trailing feed lines | Profiel en ontvangen productiecommand in integratietest gecontroleerd. |
| Fysiek 500mm-doel gemeten/profiel aangepast | **Open.** calibrated=false. Geen schijnnauwkeurigheid; 3900 rijen is de bewezen softwaregrens. |
| Nieuwe post zet LED aan zonder print | Echte MQTT-LED-command en ongewijzigde pending-post getest. |
| Eén klik print de oudste | Echte button-event → transactionele authorisatie → één job; FIFO-test. |
| Dubbelklik print huidige post FIFO | Snapshot en sequentiële dispatch getest. |
| Geen automatische herdruk van printed | Terminal-idempotentie en actuele firmware recent-job-memory getest. |
| Post na dubbelkliksnapshot blijft pending | Integratietest met later ingestuurd bericht. |
| Offline geen persoonlijke post verloren | Persistente database en offline verzending getest. |
| Reconnect print geen ongeautoriseerde post | Offline/queued-knop/reconnect en backendrestart getest. |
| Veilige, geautoriseerde recovery | Originele bitmap behouden; ontvanger kiest bewust herstel, nieuwe fysieke druk nodig. |
| Onzekere voltooiing eerlijk weergegeven | Lost terminal, duplicate ack, CTS-timeout en partial download getest; geen read receipt. |
| Fouten gooien geen berichten weg | Failed/uncertain behouden, batch stopt; getest. |
| Nauwkeurige verzend- en printbevestiging | accepted/printing/printed op echte events, late ack overschrijft terminal niet; ownercheck krijgt geen fake device-success. |
| Geprinte inhoud verwijderd | Link direct ingetrokken, retrybare deletejobs, bestands-/databasecontrole in test. |
| MQTT-permissies isoleren devices | Real broker weigert onjuist secret en cross-device abonnement; unit-ACLs voor publish/wildcards/retain. |
| Simulator gebruikt echt protocol | Zelfde broker, authenticatie, topics, renderer, file-HTTP en scheduler; QR uit gedownloade rasterdata. |
| Meer users/printers zonder architectuurwijziging | Relationele IDs/queues per device, geen twee-device-hardcoding. Eén receiving-device per account in MVP-interface. |
| Kenmerkende kleurrijke PostFax-site | Eigen editorial identiteit met cobalt, mint, pink, stempelrood, Anton en thermische papierpreview; desktop/mobile browsercheck. |

## Grenzen die expliciet blijven

- Geen publieke productieomgeving of domein aangemaakt; geen externe hosting/certificaataccounts aangeleverd.
- Docker/PostgreSQL-serverpad is geconfigureerd maar hier niet op Docker gedraaid; Docker is op deze pc niet beschikbaar. De lokale echte embedded PostgreSQL-route wel.
- Geen firmwareflash, factory reset, baud- of warmtestelling uitgevoerd. Productie-CA toevoegen/installeren is een latere expliciete provisioningshandeling.
- Geen onafhankelijke fysieke papiercontrole mogelijk vanuit de firmware. “Printed” blijft device-reported UART-voltooiing.
- Eén permanente app/brokerinstantie; geen clusterclaim. Publieke e-mailverificatie/password-reset en publieke abuse-operatie zijn niet ingericht.

## Fysiek aftekenformulier

| Test | Printer A | Printer B | Bewijs |
|---|---|---|---|
| Device-ID / board / fw in verse state | open | open | MQTT/seriële waarneming |
| Claimbon en ownerkoppeling | open | open | echte bon + account |
| Identify/LED, geen automatische postprint | open | open | hardwarewaarneming |
| Short FIFO / double snapshot | open | open | echte knop + job-events |
| Tekst/foto/gemengd | open | open | fysieke afdruk |
| 3900 rijen + 2 feeds ≤500mm | open | open | meetlint, totale mm, profiel |
| Offline/reconnect/partial herstel | open | open | behoud inhoud + correcte status |
| Embedded root-CA / MQTT TLS / HTTPS | open | open | verified verbinding |
| Ongeldige CA/hostname geweigerd, tijd correct | open | open | negatieve TLS-test |
| Verschillende internetnetwerken | open | open | volledige correspondentie |

Zet pas na die laatste stappen het volledige MVP op **behaald**.
