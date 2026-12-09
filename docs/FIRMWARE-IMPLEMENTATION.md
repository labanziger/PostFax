# HTTPS firmware implementation and verification

Implemented in the repository's `firmware/` working copy. Original Downloads source remains unchanged: all 17 reference source files match the archived reference, and the complete pin/physical-limit header is byte-identical. No devices were contacted, flashed, erased or reset. No actual user credentials are embedded in firmware.

## Delivered

- Slip 0.2.0 HTTPS transport for LOLIN C3 Mini and LOLIN S3 Mini.
- Separate HTTPS task; existing button loop, printer/LED tasks and command handlers retained.
- Configurable HTTPS origin via the original setup field, preserving the legacy NVS key and every hardware/device setting.
- RAM-only one-hour sessions, random boot/request IDs, stable event retry identities, explicit acknowledgments, 30-second heartbeat, immediate state/button/ack/result exchanges, exponential backoff and Retry-After.
- Bounded queue with eight durable terminal-result slots, same original identity after reboot, recent printed-job persistence before reporting, fail-closed print admission on storage/capacity errors, and no automatic uncertain-job replay.
- Verified HTTPS and trustworthy-clock requirement on API, bitmap and OTA paths; same-origin downloads, exact Content-Length, identity encoding and no redirects. Existing unsafe HTTPS fallback removed.
- Public GTS Root R1 CA and provenance manifest, verified from the actual production hostname `post-fax.vercel.app` without credentials. Host TLS chain proof is not proof of verification on either physical MCU.
- Board-labelled local binaries in ignored `firmware/artifacts/`; exact sizes and SHA-256 in `firmware/BUILD-MANIFEST.json`. Original source hashes in `firmware/ROLLBACK-SOURCE-HASHES.json`.

## Automated evidence

Both actual PlatformIO board builds succeed. The application images fit the existing 1,966,080-byte OTA slots. Each build evaluates 16 compile-time assertions against the actual shared C++ transport policy. The Node host protocol harness passes all three tests. Builds use PlatformIO 6.2.0, Espressif32 6.13.0, Arduino ESP32 2.0.17, WiFiManager 2.0.17 and ArduinoJson 7.4.3.

## Interoperability review

HTTP state and newly queued event uptimes use the 64-bit ESP monotonic timer; existing persisted terminal JSON is never rewritten. Session clock checks account for the complete request/response interval, so a valid slow cold-start response is not mistaken for clock skew. Three additional compile-time checks cover this timing window.

Wake/config flags are consumed under the same mutex used by producers, preventing the classic read-then-clear race that could delay an immediate physical press until the next heartbeat.

Download allowlisting reads a mutex-protected copy of the canonical API origin, avoiding a concurrent mutable-String read while portal settings are changed.

Server regression requirements identified during integration: queued print intents must be cancelled when their job becomes uncertain/failed or its boot changes; selection must independently require an eligible live job/batch; same-boot delayed state cannot trigger the old MQTT uptime-reboot heuristic; token revocation must survive credential reset/re-enrollment; old-boot terminal job and OTA results must not be silently lost. Firmware does not work around these server invariants by authorizing any extra print.

The host harness checks fixtures and response-validation behavior, not an emulation of a physical board. No firmware has yet performed an end-to-end live API exchange. Physical USB provisioning, device TLS negative tests, heap/concurrency, printing and recovery tests, measured paper length and the 48-hour PC-off pilot remain open. See `firmware/README.md` for provisioning and rollback instructions. Do not mark the launch gates verified based on this document alone.
