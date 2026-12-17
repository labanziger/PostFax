# PostFax: notes for coding agents

PostFax is a cloud thermal printer used by two friends. It has three parts:

- ESP32-C3/S3 "Slip" firmware in `firmware/` (PlatformIO, envs `c3` and `s3`).
- An Express app in `src/` and `public/`, hosted on Vercel. The website copy is Dutch.
- Supabase Postgres and Storage.

## Checks

- `npm test` runs every test.
- `npm run check` checks the syntax of every JS file.
- `npm run dev` starts a local server on :3100 with two simulated printers. The simulated printers also take OTA updates.

## Debugging printers: `npm run -s pfx -- <command>`

You need `POSTFAX_TOKEN` in `.env`. An admin makes the key in `/admin` → Sleutels. `POSTFAX_URL` defaults to https://post-fax.vercel.app. Run `pfx help` for the full list.

To name a printer, use part of its id, its name, or its owner's username.

1. `pfx health`: if there is no `commit` field, the deployment predates keys and device logs, and nothing below works yet.
2. `pfx doctor`, then `pfx show <printer>`, then `pfx logs <printer> --since 2h --level warn`.
   - If it crashed, `pfx crash <printer>` gives the reason and the code addresses as functions and source lines (firmware 0.5+).
   - From 0.5 on, lines written before a restart that had not reached the server arrive after it, starting with "(voor herstart)".
3. While reproducing a problem:
   - Run `pfx watch <printer> 10`. The printer then polls every 2 s instead of every 15 s.
   - Then run `pfx logs <printer> --follow --for 3m --until "<regex>"`.
   - Always pass `--for`: without it, `--follow` never ends.
4. Commands that wait for the printer's answer:
   - `pfx do <printer> ping --wait`
   - `pfx do <printer> get_state --wait`
   - `pfx do <printer> test_print --wait`
   - `pfx do <printer> reboot --yes --wait`, which also waits until the printer is back.
5. Firmware:
   - Bump `version` in `firmware/platformio.ini`.
   - Run `pfx ship <printer> --yes`. It builds, uploads, installs and follows the update until the printer runs the new version or rolls back.
   - `pfx ota <printer> <file.bin|version|latest> --yes` installs firmware you already built.
   - `ship` keeps the build's ELF as `firmware/artifacts/postfax-<version>-<board>.elf`. `pfx crash` needs the ELF of exactly the build that crashed, which is one more reason never to reuse a version. `firmware/artifacts/` is not in git, so the ELF exists only on the machine that built it.

Exit codes: 0 ok, 1 failed or timed out, 2 usage or access, 3 server unreachable. Add `--json` for machine-readable output.

## Rules

- **Never erase flash or factory-reset a printer.** Its device secret and Wi-Fi live in NVS.
  - Over USB, use only `pio run -t upload`. Never use `erase`, `erase_upload` or `uploadfs`.
  - Never change the partition table (`min_spiffs.csv`).
- **Interrupting someone's printer needs the user's OK.** This covers reboot, open_portal, clear_jobs, config, ota and ship on a printer the user doesn't own, such as their friend's. All of these interrupt it.
- **Firmware must stay compatible with the live server.**
  - Add no new top-level exchange keys and no new event types unless the live server accepts them. New fields inside `state` are fine.
  - Log lines go through `logf()` into `logs`, with levels i, w and e only.
- **The log ring and the crash record live in RTC memory** (`RTC_NOINIT_ATTR Store` in `firmware/src/logbuf.cpp`).
  - Change `StoreMagic` whenever `Store`, `Line` or `Crash` changes shape.
  - `__wrap_esp_panic_handler` runs inside the panic handler: keep it IRAM-only, with no locks, no flash reads and no libc. Check with `objdump` that it calls only IRAM or ROM functions.
- **An update that never reaches the server rolls back by itself.** `pfx ota` then reports `rolled_back`.
  - Firmware 0.2–0.5 sends `success` only at the start after the update. Until then the server counts "came back on the new version, no rollback in the same poll" as success (`confirmOta` in `src/service.js`).
  - Give every build a new version.
  - The printer refuses the version it already runs unless you pass `--force`.
- **Vercel deploys a push to `main` only if the repo owner wrote the commit, while the repo is private.** `pfx health` shows which commit is live.
- **Keep keys out of commits, issues and chat.** This covers `POSTFAX_TOKEN` and anything else in `.env`.
