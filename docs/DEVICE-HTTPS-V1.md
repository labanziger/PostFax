# PostFax device HTTPS transport v1

Status: implementation contract, 9 December 2026. Production base URL is supplied during provisioning; never embed database or Supabase keys in firmware. This replaces MQTT delivery only; existing Slip v1 command/state/job payloads and physical print semantics remain authoritative.

## TLS and identity

Only HTTPS in production, verified against the actual API/download hostname and approved public root CA bundle. Synchronize NTP before connecting. Missing CA, wrong hostname, invalid validity period or unavailable trustworthy time must fail closed. No setInsecure or HTTP downgrade. Existing NVS device ID (`slip-` + 12 lowercase hex digits) and 32 lowercase hex secret remain unchanged. `boot_id` is 32 random lowercase hex digits generated once each boot; never regenerate it on token refresh or reconnect.

## Session

`POST /api/device/v1/session`, Content-Type application/json, maximum 4096 bytes:

```json
{"v":1,"device_id":"slip-aabbccddeeff","secret":"0123456789abcdef0123456789abcdef","boot_id":"00112233445566778899aabbccddeeff"}
```

Response 200:

```json
{"v":1,"token":"opaque-base64url-token","expires_at":1800003600000,"server_time_ms":1800000000000,"next_poll_ms":30000}
```

Tokens contain 256 random bits, expire after one hour, are held in firmware RAM, and are SHA-256 hashed in the database. Authenticate every connection; enrollment of a new identity requires its exact ID in the deployment allowlist. Same-boot token renewal changes no print or ownership state. A new boot invalidates prior sessions and marks ambiguous active jobs uncertain. Retired boot IDs cannot be reactivated by delayed requests. No session creation authorizes printing. Credentials and tokens must not appear in logs.

## Exchange

`POST /api/device/v1/exchange`, `Authorization: Bearer <token>`, JSON maximum 65536 bytes:

```json
{"v":1,"boot_id":"00112233445566778899aabbccddeeff","request_id":"ffeeddccbbaa99887766554433221100","state":{"v":1,"device_id":"slip-aabbccddeeff","uptime_ms":12000,"printer":"idle","paper":"ok","fw":"0.2.0","board":"lolin_c3_mini"},"events":[{"v":1,"type":"button","seq":1,"uptime_ms":12000,"ts":1800000000000,"press":"short","queued":false,"age_ms":0}]}
```

`request_id`: 32 random lowercase hex digits per HTTP attempt, for correlation only. `state` is the current existing Slip state; `events` contains at most eight existing Slip events. Every event has an immutable sequence, creation uptime and creation timestamp. Event identity is `(device_id, event.boot_id or request.boot_id, seq)`. Event sequences start at 1 per boot. A retried event keeps its identity; its delivery flags/age may change. The server acknowledges duplicate events without executing them twice.

Response 200:

```json
{"v":1,"acknowledged_events":[{"boot_id":"00112233445566778899aabbccddeeff","seq":1}],"commands":[{"v":1,"id":"11111111-2222-4333-8444-555555555555","type":"led","effect":"solid","color":"#00CC66","brightness":200,"period_ms":2000,"duration_ms":0}],"next_poll_ms":30000,"server_time_ms":1800000000100}
```

At most four commands, each below 3500 JSON bytes, response below 16384 bytes. Existing command field `id` is the acknowledgment's `cmd_id`; `job_id` identifies a physical print. Commands are handed to the existing command handler only after the complete successful JSON response has been parsed and validated. No partial-response execution. The server persists dispatch before returning commands. It never automatically redispatches a print after ambiguous delivery; expiry becomes uncertain and requires deliberate recipient recovery. Lost responses therefore may require a new deliberate resolution, but never silently create an extra print.

The server acknowledges events only after commit, including duplicates and deliberately ignored stale button events. Remove only explicitly acknowledged identities. Unacknowledged job terminal results remain pending across reconnects and reboot in bounded NVS storage. Such replayed terminal events carry their original `boot_id` and `seq`; terminal OTA success/rolled_back/failed reports also retain original identity and include release version and board. Old-boot buttons/accepted/printing events are never fresh authorizations. Keep at least the existing eight recent printed job IDs; persist a successful ID before reporting printed. Full buffers must block new printing safely rather than drop unacknowledged terminal results. Do not retain user content.

## Freshness and scheduling

- Normally poll every 30000 ms, without long polling. Exchange immediately on physical button, relevant state change, command acknowledgment and print/OTA result. Flush additional queued events after a successful exchange. One request at a time; no overlapping exchanges.
- A first online physical press uses queued=false and age_ms=0, with its original NTP ts. Server accepts personal print authorization only for the current boot, an available idle printer, and ts no more than 10000 ms old or 5000 ms in the future. Unknown/stale time fails safe.
- After a failed attempt, button retries use queued=true and elapsed age, preserving original timestamp/sequence. Offline presses are diagnostics only; reconnect requires a new physical press. Reconnecting, token renewal, website send, cron and heartbeat never authorize personal prints.
- Short prints the oldest eligible message; double snapshots the current FIFO queue. A failed/uncertain oldest job remains a barrier. Claim and explicit admin diagnostic commands retain existing behavior.
- Failures back off from 2 seconds exponentially to 60 seconds, with jitter. Do not monopolize printer/button tasks. Honor Retry-After on 429/503. After 401 obtain a session for the same boot, then retry pending events with button retry flags. On 403 stop authentication retries until configuration/operator action. NTP/server time may diagnose skew but cannot replace verified TLS clock initialization.

## Errors and downloads

400 malformed/oversize/unsupported version (do not execute response); 401 expired/invalid token (same-boot reauthenticate); 403 enrollment/credential/boot rejected (operator action); 429 rate limited (Retry-After); 503 temporary/unconfigured/not-ready (backoff). Errors are JSON `{error,code}` and never disclose secrets.

Bitmap/firmware download URLs remain in existing commands. HTTPS GET with verified TLS, Content-Length, identity encoding and no redirect to an unapproved host. Preserve 384px/1-bit/MSB-first/48 bytes per row, maximum application bitmap height 3900 and two feed lines. Preserve hardware pins, baud, CTS, heat and paper handling. An incomplete/ambiguous download must not be reported printed.

Fixtures: `test/fixtures/device-https-v1.json`. Firmware and server must use these examples; any wire change requires updating this document and fixtures before release. Firmware handoff: `docs/FIRMWARE-AGENT-PROMPT.md`. No physical acceptance is implied by simulator/build results.

## Additive extensions (2026-12-16, still `v:1`)

Nothing here changes the version number; every addition is ignorable by older parties.

- **Unknown event types.** The server accepts any `type` matching `^[a-z][a-z0-9_]{0,23}$`. Types it does not act on are acknowledged and logged once. The server live before this date (c6b4971) still refuses unknown types and unknown top-level request keys with 400, so firmware must not send either until that server is replaced; `test/contract.test.js` enforces this.
- **Capabilities.** Firmware 0.4+ adds `state.caps`, an array of short strings. `led_state`: follows the declared LED. `server_url`: accepts `server_url` in the `config` command.
- **Declared LED.** For a printer with `led_state`, every exchange reply carries
  `desired: {led: {base: {effect,color,brightness,period_ms}, overlay: null | {id,effect,color,brightness,period_ms,until_ms}}}`
  and the server sends no `led` commands to it. The printer applies `base` only when it differs from what it shows (a base change ends any overlay, as before) and starts an overlay once per `id`, for `until_ms - server_time_ms` from the same reply. A `null` overlay ends one the server started. The printer reports `state.led.overlay` with the id it last showed. Firmware without the capability keeps getting `led` commands and ignores `desired`.
- **Server address.** The `config` command may carry `server_url` (an `https://` origin). Firmware with `server_url` opens a session against the new origin first, switches only when that succeeds and no job is running, and falls back to the previous origin after repeated failures.
