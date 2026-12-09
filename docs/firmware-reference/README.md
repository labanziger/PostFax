# Slip firmware

Firmware voor Slip: een thermische printer met één knop en één RGB-led, die alles doet wat de
cloud zegt. Eén codebase voor twee bordjes:

| Omgeving | Bordje | Chip |
|---|---|---|
| `c3` | WEMOS LOLIN C3 Mini | ESP32-C3 |
| `s3` | WEMOS LOLIN S3 Mini | ESP32-S3 |

Het protocol met de cloud staat in [docs/cloud-protocol.md](docs/cloud-protocol.md).

## Uploaden

Klik in PlatformIO op **Upload** (of `pio run -t upload`). Beide versies worden gebouwd en
`scripts/auto_upload.py` vraagt elk aangesloten bordje welke chip het is. De C3-versie gaat naar
de C3 en de S3-versie naar de S3. Een bordje dat niet is aangesloten wordt overgeslagen, en
beide tegelijk aansluiten werkt ook.

Sluit tijdens het flashen de externe 5V af.

## Bedrading (gelijk op beide bordjes)

| Functie | GPIO | Opmerking |
|---|---|---|
| Knop | 10 | Naar 3,3V; interne pull-down. Knop die opent bij indrukken? Zet "normally closed" aan in het instellingenmenu. |
| LED data (DI) | 1 | Grove Chainable RGB LED v2.0 |
| LED klok (CI) | 3 | |
| Printer RX | 7 | ESP stuurt, printer ontvangt. Op de C3 Mini zit hier ook het ingebouwde lampje; dat kan meeflikkeren tijdens het printen. |
| Printer TX | 6 | Printer stuurt. Via een deler 10k/20k als de printer 5V geeft. |
| Printer CTS | 5 | Printer meldt "klaar" (laag) of "bezig" (hoog). 3,3V, direct aangesloten. |
| GND | GND | Printer, led en ESP delen massa |

Printer op de **TTL**-aansluiting, niet op RS232. Standaard 9600 baud. De printer mag op 5V
(C3-opstelling) of op 9V (S3-opstelling); op 9V print hij donkerder en sneller. Bij 9V moet de
massa van de 9V-voeding ook aan GND van het bordje.

Bij het opstarten logt de firmware de CTS-stand: `[printer] CTS GPIO5 is LOW (ready)`. Staat daar
`busy` terwijl de printer niets doet, dan is het signaal omgekeerd. Zet dan
`PRINTER_CTS_READY_LEVEL` in `include/slip_config.h` op `HIGH`.

## Eerste keer

1. Zet het bordje aan. Zonder opgeslagen wifi start de hotspot `Slip-XXXX` (led blauw ademend).
   Druk één keer op de knop: de printer print een bonnetje met netwerknaam, wachtwoord en een
   QR-code. Zonder knopdruk print hij niets.
2. Verbind met die hotspot. De instellingenpagina opent vanzelf, anders ga je naar
   http://192.168.4.1.
3. Kies **Configure WiFi** voor je netwerk en **Setup** voor de cloud (`mqtt://host:1883`),
   helderheid en printerinstellingen.

Print de printer niets, dan staat het hotspotwachtwoord ook in de seriële monitor
(115200 baud): `[net] hotspot Slip-XXXX, password ...`.

## Knop

| Actie | Gevolg |
|---|---|
| Kort, dubbel of lang (1,5-5 s) indrukken | Wordt naar de cloud gestuurd; de cloud beslist |
| Indrukken terwijl de hotspot open is (blauw) | Print het instelbonnetje; gaat niet naar de cloud |
| 5 s vasthouden | Hotspot openen |
| 10 s vasthouden tijdens het aanzetten | Fabrieksinstellingen: wifi en sleutels wissen |

## Led

| Kleur | Betekenis |
|---|---|
| Uit | Alles in orde (of wat de cloud instelt) |
| Rood ademend | Geen wifi |
| Blauw ademend | Hotspot open |
| Oranje ademend, gedimd | Wifi wel, cloud niet |
| Paars knipperend | Update bezig |
| Wit flitsje | Knopdruk is aangekomen |
| Rood flitsje | Knopdruk bewaard, want offline |

## Testen zonder cloud

Open de seriële monitor (115200 baud) en typ:

```
state
cmd {"type":"print","job_id":"t1","text":"Hallo Slip!"}
cmd {"type":"led","effect":"breathe","color":"#00AAFF"}
button short
portal
```

Bij elke flank van de knop logt de firmware het ruwe niveau (`[button] GPIO10 raw HIGH/LOW`).
Zo zie je of je knop sluit of opent bij indrukken.

## Cloud-TLS

Voor `mqtts://` moet het rootcertificaat van de cloud in `certs/ca.pem` staan (bijvoorbeeld
"ISRG Root X1" bij Let's Encrypt). Daarna opnieuw bouwen. Zonder certificaat werkt alleen
`mqtt://`, bedoeld voor ontwikkeling.

## Versie

De firmwareversie staat in `platformio.ini` onder `[slip] version`. Verhoog die voor elke
update die je via de cloud uitrolt. De bestanden voor de cloud zijn
`.pio/build/c3/firmware.bin` en `.pio/build/s3/firmware.bin`.
