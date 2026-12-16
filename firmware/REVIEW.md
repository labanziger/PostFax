# Firmware review: Slip 0.3.0 → 0.3.1 (and 0.4.0)

Reviewed 2026-12-16: every file in `firmware/src` and `firmware/include` (about 2,400 lines), plus the server side each finding touches.
Line numbers refer to 0.3.0.

**None of this has run on hardware.** 0.3.0 has not booted on a real board yet, and neither has 0.3.1. Both build for C3 and S3 and pass the protocol harness (`test/https-harness.mjs`).

Two servers matter:

- **Live server:** commit `c6b4971`. Its exchange body is `.strict()`, so an unknown top-level key is refused with HTTP 400. `state` fields are passed through.
- **Next server:** `main`, not deployed yet.

Every fix stays inside what the live server accepts: no new top-level keys and no new event types. New data only goes into `state`.

Status legend:

- **Fixed:** changed in 0.3.1.
- **Deferred:** right idea, but it changes timing or the rollback safety net, so it waits until it can be tested on a board.
- **Won't fix:** on purpose.

## High

### H1. A failed flash write loses the "printed" receipt, and then the job sticks. Fixed.
`cloud.cpp:223`: `cloudJobStatus` returns early when `rememberJob()` (an NVS write) fails. That skips three things:

1. The `printed` event is never queued.
2. The job stays marked in-flight.
3. Its event reservation is never released.

The server times the job out and puts the message back in the queue. The next press reuses the same job id. The firmware answers "duplicate, events will follow", but none follow. This repeats until a reboot. After the reboot the job id isn't in flash, so the message prints a second time.

The fix always clears the in-flight mark and always queues the event. A failed write is only logged.

### H2. The live server rejects log lines, and the retry silently drops a button press. Fixed.
`https_transport.cpp:228-247` and `286-297`: the live server returns 400 for the `logs` key. That 400 went through the general failure path:

- the token was thrown away;
- a failure was counted, and the status flipped to `protocol_error` (shown as offline);
- every event in that request was marked as already tried.

A fresh button press that rode along was resent as `queued:true`. The server ignores queued presses as stale, so the press did nothing. This happened at the first exchange after every boot and again every 10 minutes.

In 0.3.1, a 400 on a request that carried logs is retried right away without logs. The token, the failure count and the events' "tried" flags are left alone. Logs are tried again once an hour, so they start flowing by themselves after the new server is deployed.

### H3. Losing Wi-Fi opens the setup hotspot and stops trying the home network. Fixed.
`net.cpp:123-131`: after a dropout the printer tried the saved network for 30 s, then opened the hotspot. The LED turned blue. While the hotspot is open it never tries the home network. It only goes back after 3 minutes without visitors.

So a router reboot meant at least 3.5 minutes offline, plus a blue LED that suggests something must be set up. A long outage cycled through 30 s of trying and 180 s of hotspot.

Now, once the printer has been connected since it booted, it keeps retrying the saved network every 30 s and never opens the hotspot on its own. At boot with a saved network it waits 60 s (was 30 s), because a router powering up after a power cut is usually slower than the printer.

The hotspot can still always be opened in three ways:

- holding the button for 5 s;
- the "Wifi wijzigen" action in the app;
- automatically, if the printer has not connected at all since boot.

### H4. A factory reset locks the printer out of the live server. Fixed.
`settings.cpp:84-88`, `main.cpp:80-86` and `137-139`: a factory reset erases all of NVS, including the device secret. The 10 s hold at boot is the documented fix for Wi-Fi trouble, so this is easy to trigger.

The live server keeps the old key's hash and refuses the new one with `403 Device-authenticatie geweigerd`, for good. Only the next server accepts a new key after a reset.

The fix keeps the device secret and the hotspot password across a factory reset. Everything else is still wiped: Wi-Fi, settings, LED state, the job memory and OTA state. A printer's identity isn't a user setting. Ownership is released from the app ("Ontkoppelen"), not by wiping the device.

## Medium

### M1. An online button press gives no feedback. Fixed.
`cloud.cpp:218`: the LED only reacted to an offline press (a red blink). Online, the next visible reaction comes after a cloud round trip of 1–3 s, which includes a full TLS handshake. If no mail is waiting, there is no reaction at all.

Now every online press gives a short white blink straight away. A long press gives a pink one, because that is the wave (see "De knop en zwaaien" in the main README).

### M2. Reboot and "open hotspot" commands never confirm. Fixed.
`cloud.cpp:196-197`: the printer restarted 500 ms after queuing the ack, or switched to hotspot mode straight away. Acks aren't saved to flash, and 500 ms is shorter than a TLS handshake. So the cloud never heard back and logged the command as unanswered.

Now both commands wait until the ack has been sent, at most 8 s.

### M3. While the hotspot is open, the button can't get you out. Fixed.
`main.cpp:196-197`: every press printed the setup slip. The hotspot closed only after 3 minutes without visitors.

Now a short press still prints the setup slip. A long press (1.5 s) closes the hotspot and goes back to the saved network, if there is one.

### M4. The OTA trial clock runs even when Wi-Fi is down. Fixed in 0.4.0.
`ota.cpp:89-90`: new firmware must reach the cloud within 120 s of boot, and the clock runs even when Wi-Fi itself is down. A router hiccup right after an update therefore rolls back a good update. The printer then reports `rolled_back`, and you can push the update again.

The proposed fix: count only Wi-Fi-connected time, with a 10-minute cap. It changes the rollback safety net, so test it on a board first.

**0.4.0:** the 120 s now counts only Wi-Fi-connected time. A ceiling of 10 minutes since boot stays, whether Wi-Fi is up or not, so a build that cannot bring up Wi-Fi at all still rolls back without USB. Test on a board: install 0.4.0 by OTA, switch the router off for three minutes right after the reboot, and check that the update is kept.

### M5. The printer task's high priority starves the button and LED during downloads. Behind a setting in 0.4.0.
`printer.cpp:284`: the printer task runs at priority 3 and does a TLS handshake for every 256-row bitmap chunk. On the single-core C3 that briefly blocks two things:

- the main loop (priority 1), where the button is read;
- the LED task (priority 2).

Each handshake takes about 0.5–1 s. In practice the effect is small: presses during a print are ignored by the server anyway, and the LED breathing stutters. The proposed fix is priority 1, but it changes how the UART is fed, so verify it on hardware.

**0.4.0:** setting `print_low_priority` (default off) runs the printer task at priority 1. It applies at once, without a reboot. Test: print a long slip with it on, press the button during the print, and watch for streaks.

### M6. The printer pauses every 256 rows. Behind a setting in 0.4.0.
`printer.cpp:180-198`: each chunk is downloaded only after the previous one has fully gone out over the UART. The printer stands still for one TLS handshake plus the download, about every 3.2 cm of paper. Thermal heads can leave a faint line at such stops.

The fix is double buffering: download chunk n+1 while the UART drains chunk n. That needs a UART TX ring buffer of at least 12 KB, or a second task, plus a second 12 KB buffer. Measure it on hardware first.

**0.4.0:** setting `print_prefetch` (default off) uses a second task. `printBitmapPrefetch` is a separate function, so with the setting off the print path is exactly that of 0.3.1. For each chunk it starts a helper task (16 KB stack) that downloads the next chunk into a second buffer. That buffer is allocated only for jobs longer than one chunk. The printer task then sends the current chunk and always waits for the helper before going on. If the allocation or the task fails, it falls back to the normal path. Test: compare a 2,000-row print with the setting off and on, and watch `max_alloc` in the state during the job.

### M7. Every request is a fresh TLS handshake. Still deferred in 0.4.0.
`https_transport.cpp:109-150` and `printer.cpp:115-173` use `Connection: close` (`useHTTP10`). The cost is about 40 KB of heap at peak and 0.5–1 s of CPU per poll and per chunk. That is the main reason a press takes 1–3 s.

Keep-alive across the chunks of one job, or session resumption, would remove most of it. This is an architecture change for the TLS lock design, so it is deferred.

**Why it stays deferred in 0.4.0:** one TLS connection held open across a job means holding the TLS lock for the whole job. Polls would then wait, and so would the events they carry: a press during a long print would reach the server only after the print. Session resumption avoids that, but needs mbedTLS session-cache work that can only be judged on a board. Revisit after M6 has been measured: prefetch already hides most of the handshake time while printing.

## Low

### L1. An invalid `config` command half-applies. Fixed.
`cloud.cpp:148-170`: with an invalid `printer_baud`, the command returned after it had already changed the name and LED limit in RAM, without saving them. Now everything is validated first.

### L2. The state snapshot is rebuilt 4 times a second. Fixed.
`https_transport.cpp:374`: the main loop rebuilt the state JSON every 250 ms: a JsonDocument, several Strings and the LED lock. It is only read once per poll. Now it is rebuilt every second, and still immediately when the printer's paper or busy state changes.

### L3. A storage fault changed the status without a log line. Fixed.
`https_transport.cpp:350`: `httpMarkStorageFault` set the status directly. It now goes through `setStatus`, so the fault appears in the admin log.

### L4. Heap fragmentation was invisible. Fixed.
Only `free_heap` was reported. What decides whether a TLS handshake succeeds is the largest free block. The `state` now also carries `max_alloc`, which both servers accept as a passthrough field. The admin device page shows it.

### L5. Two different row limits. Won't fix.
`cloud.cpp:106` caps a print at 3900 rows; `printer.cpp:176` caps it at 8000. The stricter check runs first, so this is harmless.

### L6. The hotspot portal offers a firmware upload page. Won't fix.
`net.cpp:102`: WiFiManager's "update" page lets anyone who knows the hotspot password upload firmware over the hotspot. It is the only way to recover without USB, and the threat model is two friends.

### L7. Text slips print non-ASCII characters as `?`. Won't fix.
`printer.cpp:76-84`: only the local setup slip prints plain text. Everything from the cloud is a bitmap.

## Server side, found while testing

### S1. The LED reconcile threw away pulses and wave glows. Fixed on the server.
`service.js`, state handling: when the LED the printer reports differs from the one the server wants, the server assumes a command was lost. It then cancels every queued LED command and resends the base colour.

That mismatch is normal right after a change: the command is still queued, and the printer's snapshot trails by up to a second (L2 made that window a little wider). So the new-mail pulse was nearly always thrown away. A wave sent together with a slip never glowed, while the app said it did. On a real printer a resent base colour also ends a glow that is already running.

Now the server only reconciles when no LED command is queued or was sent in the last 10 seconds. A lost command is still corrected, just up to 10 seconds later. This works for every firmware version.

Waves now also give way to mail. While post waits or prints, the printer stays green and a short press prints. Once the post is out, an unanswered wave glows again for what is left of its three minutes. The app says which of the two the friend will see.

A firmware-side improvement, not done: rebuild the snapshot as soon as the LED changes, the same way it already does for paper and busy.

## Holds up well

- **One TLS session at a time** (`TlsLock`), shared by polls, chunks and OTA.
- **Bounded queues.** Terminal events persist across reboots. Job-id memory prevents double prints when only a receipt was lost.
- **Chunked Range downloads** that fall back correctly to a plain 200.
- **OTA:** SHA-256 check, image validation and software rollback with a boot-try counter.
- **Compile-time policy tests** (`transport_policy_checks.cpp`). The backoff and rollover maths are checked on every build.
- **Device log ring:** a small mutex-protected buffer with a sequence number, acknowledged per request.
