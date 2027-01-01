# Slip / PostFax HTTPS firmware 0.5.0

## What changed in 0.8.0

Runs on one C3 printer at 115200 baud since 1 January 2027: the same photo that had stripes printed without them, and 754 rows took 23.7 s including the download instead of 42.2 s. The S3 build has not run on hardware yet. Goal: no stripes across photos and no squashed slips. At 9600 baud a row takes 50 ms to arrive, so the paper stops and starts.

- **The printer itself can move to a higher baud rate.** `config` with `printer_baud` sends ESC ## SBDR, then asks the printer for its status at the new rate. Without an answer the board goes back to the old rate. Without an answer before the move (answer wire not connected) nothing is sent: `printer_no_reply`. Some printers may only switch after a power cycle (ack note `after_power_cycle`). At every start the board looks for the printer at the chosen rate, then 9600 and 115200. The logic is in `src/printer_baud.h`; `test/printer_baud_test.cpp` tests it on a computer.
- **A slip is downloaded completely before the first row prints**, when enough memory stays free. Long slips still print in chunks of 256 rows.
- **CTS is checked before every row** instead of every 24 rows.
- `printer_speed` (25, 30, 37, 50, 56 or 62 mm/s) sends ESC ## STSP. The printer keeps it; its original value (0 on the self-test slip) is not in the command manual, so it may not be possible to put back.
- Commands: [M5Stack ATOM Printer manual](https://m5stack.oss-cn-shenzhen.aliyuncs.com/resource/docs/datasheet/atombase/atom_pritner/ATOM_PRINTER_CMD_v1.06.pdf). The EM5820's own sample code uses two commands of the same family (ESC ## SELF, ESC ## CDTY). The EM5820 (self-test: EM5820/5822-2007) accepts SBDR right away, without a power cycle. STSP is untested.

## What changed in 0.7.0

- **A small, Dutch hotspot page in the PostFax style.** It sets up Wi-Fi and nothing else: three steps, one "Wifi kiezen" button, and a note that every other setting is on the site. The name, light, baud, heat and button fields are gone from the portal; those are set on the site, or by the `config` command.
- **Advanced, folded away under "Geavanceerd":** printer info (`/info`), the log as a text file (`/logs.txt`, the RTC ring with "(voor herstart)" marks), server and low transmit power (`/param`), and a firmware upload (`/update`).
- **A firmware upload through the hotspot gets the same trial as an OTA.** The page refuses a file that is not an app image for this chip or that carries another board's `POSTFAX-FW` marker. After the upload the printer has three boots to reach the server, or it rolls back. The library's erase page is gone.
- **The busy blink and the "post waits" check follow the colour the owner picked** on the site, instead of assuming green.
- Strings come from `include/wm_strings_postfax.h` (`WM_STRINGS_FILE`), which replaces WiFiManager's English strings and styles.

## What changed in 0.6.2

- **Blank paper after a slip, for real.** `feed()` sent ESC d n, which the EM5820 ignores: every slip ended right at the head. It now sends plain LFs. The server already sends the tear-off space as LFs in `text` (with `feed_lines: 0`), so this matters for the local setup slip and for older servers.
- 0.6.1 was uploaded to the server but never installed.

## What changed in 0.6.1

- **Downloads survive a pause.** Firmware updates and slip chunks failed with `download_incomplete` whenever the stream paused for 1 s, which weak Wi-Fi does often. Arduino core 2.0's `WiFiClientSecure::setTimeout(seconds)` sets only its own timeout, never `Stream`'s, and `Stream::readBytes` gives up after `Stream`'s default 1 s. Both paths now use `tlsReadFully()`, which reads whole blocks and waits up to 15 s (chunks) or 20 s (OTA) without a byte before giving up. The old code also read one byte per call, so downloads are faster too.
- A broken download now logs how many bytes did arrive.
- 0.6.0 was never installed: its OTA hit this same bug.

## What changed in 0.6.0

- **The light shows the printer is busy.** A print press while post is waiting (solid, in the owner's mail colour) starts a blink in that colour at once, before the cloud answers. A print command keeps it blinking until the last job is printed or failed. With nothing to print it stops after 20 s. The blink is local and sits under the system lights (no Wi-Fi, hotspot, no cloud, update).
- **Five download tries per chunk** instead of three. A chunk that failed after earlier chunks printed left half a slip (`download_incomplete`).
- **The setup slip feeds 6 lines** so it tears off cleanly. Cloud prints get their feed from the server (`feed_lines`, now 5).
- No protocol changes: no new exchange keys or event types.

## What changed in 0.5.0

Built for C3 and S3; **not run on hardware yet** (neither is 0.4.0). Debugging from a distance; nothing changes in how the printer prints or talks to the server. `logs` keeps its shape (`m`, `l`, `t`, levels i/w/e), so the live server accepts it like before.

- **The log survives a restart.** The 40-line ring lives in RTC memory, which a restart leaves alone, instead of normal RAM. After a crash, watchdog, reboot, OTA restart or rollback, the lines that had not reached the server are sent at the next start with "(voor herstart)" in front, and with their own time if the clock was set. After a brown-out they survive only if the voltage held up well enough. Power-on starts empty. Each line has its own checksum, and the ring has a magic and its size, so noise or a half-written line is dropped instead of sent. The ring is 5.9 KB of RTC memory; normal RAM gets the same amount back.
- **Crashes say where.** `-Wl,--wrap=esp_panic_handler` puts a small hook in front of ESP-IDF's panic handler. It runs from IRAM, takes no locks, and records the reason, the task and up to eight code addresses in RTC memory. It then hands over to ESP-IDF, which prints and restarts as before. At the next start the printer logs two error lines: `Crash vorige start (Slip <version>): <reason>, taak <task>, ...` and `Crash-adressen (<version>): <addresses>`. On the S3 the addresses are a real backtrace. On the C3 they are the crash point, its caller, and then code addresses found on the stack (some can be stale). `pfx crash <printer>` turns them into functions and source lines using the ELF of that build: `pfx ship` and `scripts/package_artifacts.py` keep it in `firmware/artifacts/postfax-<version>-<board>.elf`.
- **Lines that only went to USB serial now reach the log:** the loop watchdog's restart, a restart on request, a factory reset with the button, settings saved and Wi-Fi joined through the hotspot, the hotspot giving up, and the OTA trial (start n of 3, confirmed, rolled back).
- The loop watchdog's task has 4 KB of stack instead of 2 KB, because it now logs. A log line waits at most 250 ms for the ring's lock, so the watchdog can always restart the board.

Good to know:

- **Redeploy the server first.** The live server (c6b4971) refuses `logs`; the firmware then sends no log lines for an hour. Nothing from the ring or a crash report arrives until a server with device logs runs.
- **A rollback to 0.4 or older empties the ring**, because those builds use that RTC memory as heap. Between 0.5 builds the lines survive, and the crash lines name the build that crashed.
- **The ELF files stay on the machine that built them** (`firmware/artifacts/` is not in git). Keep them, or rebuild the exact commit, to decode a crash later.

The first board test, on Lucas's own C3 with USB in reach: install 0.5.0 by OTA, then `pfx do <printer> reboot --yes --wait` and `pfx logs <printer>`. The line "Herstart op verzoek." should arrive after the restart as "(voor herstart) Herstart op verzoek.".

## What changed in 0.4.0

Built for C3 and S3; **not run on hardware yet.** Like 0.3.1, it sends nothing the live server (c6b4971) refuses: the additions sit inside `state` (`test/contract.test.js` checks this).

- **Declared LED.** The printer reports `state.caps` with `led_state`. A server that knows this declares the LED in every poll reply, so a lost reply or a missed command no longer leaves the wrong light on. The base is applied only when it changes, so there is no flash write per poll. A glow or pulse is shown once per id. Older servers keep sending `led` commands, which still work.
- **Moving to another server** without the hotspot: the `config` command takes `server_url`. The printer waits until its queue is empty and nothing is printing. It then opens a session on the new host with its current boot id and switches only if that works. It keeps the move after the first successful poll, or goes back after two minutes of Wi-Fi time without one, including across a restart. After that there is no automatic fallback. The admin portal offers this only to 0.4+ printers and asks for confirmation.
- **OTA trial counts Wi-Fi time (M4).** A router hiccup right after an update no longer rolls back a good build. A ceiling of 10 minutes since boot remains, so a build that cannot reach Wi-Fi still rolls back without USB.
- **Print tuning behind settings, off by default:**
  - `print_low_priority` runs the printer task at priority 1 instead of 3 (M5).
  - `print_prefetch` downloads the next 256-row chunk while the current one prints (M6). It costs a second 12 KB buffer and a 16 KB task stack during a job.
  - Switch them on per printer from the admin portal's expert settings, and only while watching a test print.
- **State additions:** `caps`, `server` (the current origin), `led.overlay`, and the two print settings.

TLS keep-alive (M7) stays deferred; see REVIEW.md.

## What changed in 0.3.1

Fixes from the firmware review in [REVIEW.md](REVIEW.md). Each change stays within what the live pilot server accepts: no new top-level keys and no new event types.

- **No more lost receipts or presses.**
  - A failed flash write no longer swallows the "printed" receipt (H1).
  - When the server refuses log lines, the request is resent at once without them, so a button press in it stays fresh (H2).
- **Wi-Fi dropouts no longer open the setup hotspot.** Once the printer has been connected since boot, it keeps retrying the saved network. At boot it waits 60 s before falling back to the hotspot (H3).
- **A factory reset keeps the printer's identity** (device secret and hotspot password), so the cloud still recognises it (H4).
- **The button answers at once:** a white blink, pink for a long press (a wave), red when offline (M1).
- **Hotspot by button:** a long press while the hotspot is open closes it and goes back to the saved Wi-Fi (M3).
- **Small fixes:**
  - The reboot and hotspot commands wait until their ack has been sent (M2).
  - An invalid `config` command no longer half-applies (L1).
  - The state snapshot is rebuilt once a second instead of four times (L2).
  - The `state` reports `max_alloc`, the largest free heap block (L4).

Not run on hardware yet. Deferred until it can be tested on a board: OTA trial timing, printer task priority, double-buffered printing and TLS keep-alive (see REVIEW.md).

## What changed in 0.3.0

- **Bitmaps download in chunks.** Each 256-row (12 KB) chunk is one short HTTPS Range request, read fully into RAM before it goes to the printer, with three tries per chunk. In 0.2, a single TLS stream stayed open while the 9600-baud printer worked. A stall halfway cut slips off after the first lines (for example, the claim slip printed its greeting but not the QR). A slip that still breaks off prints "onderbroken" and goes back into the queue.
- **One TLS session at a time** (`TlsLock`). The poll, the bitmap chunks and OTA take turns instead of competing for heap.
- **No more permanent stops.**
  - A refused session (HTTP 400/403) retries every minute, where 0.2 blocked until a reboot.
  - A full event buffer forgets its oldest button or ack event, where 0.2 froze the transport.
  - Corrupt saved results are dropped.
  - A batch the server rejects three times is skipped.
- **Device log.** Every exchange carries up to 25 log lines in `logs`: boot reason, Wi-Fi, cloud status with HTTP codes, print timing and errors, paper, CTS, OTA. They show in the admin portal under *Logboek*.
- **Defaults.**
  - The cloud URL defaults to `https://post-fax.vercel.app` when it is empty.
  - `firmware.bin` carries a `POSTFAX-FW|version|board|` marker, which the admin upload reads.
  - The CA bundle adds GTS Root R4 and ISRG Root X1/X2 as fallbacks.
- **Unchanged:** the partition table (`min_spiffs.csv`), NVS layout, device ID and secret, and the protocol (v1).

Production copy of the original Slip source, implementing the parent repository's [HTTPS v1 contract](../docs/DEVICE-HTTPS-V1.md). The original `C:/Users/laban/Downloads/printer/printer` and archived `docs/firmware-reference` are unchanged. No board has been flashed or factory-reset.

## Runtime

- The existing portal cloud field accepts the HTTPS API origin, currently `https://post-fax.vercel.app`. Legacy NVS key `mqtt_url` is retained; there is no MQTT/plaintext fallback in this build.
- A separate FreeRTOS task handles session renewal, HTTPS, retries and event acknowledgments. Button polling and the printer task continue independently.
- Normal exchange every 30 seconds; buttons, relevant state transitions, acknowledgments and results wake an immediate exchange. Requests are serial, never long polls.
- One random boot ID per boot. Tokens exist only in RAM. Device secret, device ID, Wi-Fi, LED settings, printer parameters and ownership are not reset.
- Sixteen volatile events plus eight durable terminal-result slots. Persisted terminal JSON retains its original boot ID/sequence across reboot. Remove only acknowledged identities. Full/failed event storage blocks new print admission.
- Printed IDs are persisted in the existing eight-entry NVS memory before completion reporting. Uncertain delivery never silently becomes a new job.

## TLS

`certs/ca.pem` is the public GTS Root R1 CA plus fallback roots (GTS Root R4, ISRG Root X1/X2), obtained from Node's bundled Mozilla trust store after verified TLS inspection of `post-fax.vercel.app`. The CA manifest records observed chain, fingerprints and validity. This is a public certificate, not a credential. The server currently presents `*.vercel.app` via Google WR1, with GTS Root R1 available through a cross-signed chain. Firmware trusts the self-signed GTS Root R1 anchor.

Missing CA or trustworthy NTP time fails closed. API, bitmap and OTA HTTPS certificates and hostnames must verify. Downloads stay on the configured origin, with exact Content-Length and identity encoding; redirects and chunked/compressed downloads are rejected. There is no `setInsecure` path.

Before a hostname/CA change, independently inspect its public chain with `node scripts/provision-ca.mjs HOSTNAME`, review the manifest, rebuild both images and physically verify both boards. A root change requires firmware provisioning; a normal leaf renewal under the same root does not.

## Build and tests

Install PlatformIO into an isolated environment if not already available:

```powershell
python -m venv .build-env
.\.build-env\Scripts\python.exe -m pip install platformio==6.2.0
.\.build-env\Scripts\python.exe -m platformio run -e c3 -e s3
.\.build-env\Scripts\python.exe scripts/package_artifacts.py
node --test test/https-harness.mjs
```

Caches stay in ignored `.build-env`, `.platformio` and `.pio`. Compilation does not upload. The old auto-upload extra script is not enabled; board and port must be selected explicitly in a separately authorized provisioning session.

`src/transport_policy_checks.cpp` has 16 assertions evaluated by both actual ESP32 compilers: ID canonicalization, fixed exchange/poll limits, Retry-After/backoff/jitter, millis rollover and session clock windows. It is also directly host-compilable with the C++11 command in its header. The Node harness checks shared fixtures, partial/oversized/unacknowledged responses, and prior-boot terminal identities. Software checks are not hardware acceptance.

`scripts/package_artifacts.py` creates ignored `artifacts/` binaries and checked-in `BUILD-MANIFEST.json` with board, exact bytes and SHA-256. Images must fit the existing 1,966,080-byte OTA slot. Board-labelled bootloader/partition files are included for inspection; do not write those to an existing device without confirming its layout.

## USB provisioning and rollback

1. Connect **one** controller over USB. Identify its actual ESP32-C3/ESP32-S3 chip and port read-only; do not infer board type from appearance.
2. Record current firmware, board, device ID, printer settings and broker URL. Make an encrypted private flash/NVS backup if recovery requires it. Never commit device secrets or flash dumps.
3. Confirm application offset and compatible partitions. Only after explicit provisioning authorization, write the matching image using explicit environment and port. Do not erase all flash, change settings or factory-reset.
4. In the existing portal change only the cloud URI to `https://post-fax.vercel.app`. The operator must allowlist the exact device ID. Confirm NTP, verified TLS, authenticated state and a fresh account claim.
5. Test the first printer completely before provisioning the second. Inspect serial status with `state`; do not publish private device details.

Rollback: restore the matching original application without erasing NVS, then restore the recorded MQTT URI through the portal: old firmware cannot understand HTTPS in the retained `mqtt_url` setting. Rollback targets the preserved local MQTT service and is not proof of secure production operation. Do not attempt unverified OTA bootstrap from the original empty-CA image.

## Required physical observations

Still open: actual boards/wiring; NVS preservation after USB update; real HTTPS acceptance and wrong-CA/wrong-hostname/time rejection; simultaneous networking/button/printing and heap headroom on both MCUs; claims and both-direction output on separate networks; paper-out/CTS/partial-download/reconnect/reboot recovery; total 3900-row paper consumption including two feeds; and the 48-hour PC-off pilot and quota measurements. Do not call the full pilot live before these pass.

The preserved `docs/cloud-protocol.md` is the legacy command/event payload reference. Delivery/session/retry behavior follows the parent HTTPS contract.
