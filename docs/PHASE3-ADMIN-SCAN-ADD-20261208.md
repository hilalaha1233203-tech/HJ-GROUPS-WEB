# Phase 3 — Admin Scan + Add

Date: 2026-12-08  
Status: **ADMIN CHANNEL SETTINGS + IMMUTABLE PEER MAPPING + PLAYER RESOLUTION IMPLEMENTED; LIVE TELEGRAM VERIFICATION PENDING.**

## User workflow requirement

Preserve the simple admin workflow:

`Telegram single channel → Scan → Episodes list → Select → Add → Website playback`

This phase must not require a Telegram bot for channel discovery, must not bulk-migrate the existing ~950 episodes, and must not alter production. Phase 3 is developed on review branches only. Telegram session creation and real account authorization remain deferred to final pre-production.

## Current HJ Web audit findings (main)

- Admin Create / Manage V2 already exposes a Telegram import panel for Audio, Books and Videos.
- The panel already supports page size 100, older-page cursor headers, selection, Select All, oldest-first import order, progress counters, and duplicate checks.
- The panel's `source` state is rendered as an input labelled `Telegram source/channel (server configured)`, but the value is not sent in the scan request. The request currently sends only `type`, `limit`, and optional `offset_id`.
- The panel uses the authenticated Supabase access token for the scan request.
- Import writes use the existing HJ Web callbacks and current database numbering/idempotency helpers. Preserve these rather than replacing the content model.
- Existing tests cover pagination, oldest-first selection, duplicate/idempotency, and safe import behavior.

## Cross-repository Worker audit findings (main)

- The production Cloudflare Streaming Worker route `GET /telegram/messages` is admin-authenticated.
- Its current implementation reads the `telegram_media_index` table through the configured media-index Supabase connection; it does not scan a live Telegram channel.
- It accepts `type`, `limit`, and `offset_id`, and returns the established `X-HJ-Telegram-Next-Offset` / `X-HJ-Telegram-Has-More` pagination headers.
- The production Worker reports `directTelegram: false` and `botApiStreaming: true`; do not silently change its existing media playback source or R2 path during this phase.
- Phase 2 MTProto proof is a separate, unmerged draft PR. Its build and outbound TCP checks pass, but deployed MTProto handshake, authorized channel scan, media download and Free-plan CPU behavior remain unverified.

## Phase 3 implementation gates

1. Define and test a strict channel-source input contract (public username/link or supported private channel reference); do not silently ignore user input.
2. Add a separate admin-authenticated scan adapter/route for metadata-only Telegram channel scanning. Keep the existing indexed-media scan route compatible until the MTProto route is proven.
3. Paginate safely with bounded page size and stable Telegram message cursor; deduplicate by Telegram message ID across pages.
4. Return only metadata needed by the UI: message ID, file name, MIME, size, duration, dimensions, date, caption/audio title/performer.
5. Preserve Audio / Video / PDF / EPUB filtering, oldest-first episode numbering, duplicate detection, import idempotency, progress, and the existing HJ Web database callbacks.
6. Add tests for invalid source, unauthorized admin, inaccessible channel, empty history, mixed media, pagination, duplicate pages, retries and failed imports.
7. Use mocked Telegram adapter tests while Phase 2 live handshake/session is deferred. Mark live channel scan NOT VERIFIED until final pre-production.
8. Run full HJ Web Quality Check and Worker regression tests on their review branches.

## Hard safety constraints

- No Production Pages or Worker deployment, merge, secrets or binding changes.
- No Supabase Production SQL writes or migrations in Phase 3 without separate approval.
- No bulk scan/import of all ~950 catalog episodes; only explicitly selected items are imported.
- No deletion or modification of original Telegram media or original Supabase Storage objects.
- Do not modify Episode Analytics.
- Keep HJ-GROUPS-OF-FILES independent; neither website nor Streaming Worker may call it at runtime.
- Preserve Premium/VIP/Ads entitlements, tickets, Range/HEAD/CORS, R2 cache and cleanup behavior.
- No Docker, Containers, paid runtime, VPS, or always-on Node service.
- Do not claim unlimited media size or Free-plan compatibility without runtime evidence.

## Branches

- HJ Web: `phase3-admin-scan-add-20261208` from `main`.
- Streaming Worker: `phase3-admin-scan-add-20261208` from Phase 2 proof branch `phase2-mtproto-worker-proof-20261205` (stacked dependency; do not merge independently ahead of Phase 2).

## Current decision

Phase 3 can proceed with contract design, mocked adapter, UI wiring, and automated tests. Real Telegram channel scan remains a deferred pre-production gate until Phase 2 MTProto runtime handshake and authorized-session tests pass. No Production change is authorized by this phase document.

## Implemented on the Phase 3 review branch

- Admin Management & Settings now persists one `telegram.sourceChannel` value in the existing `hj_admin_settings` JSON setting.
- The Telegram import panel reads that saved channel; it no longer asks for a separate per-scan source. A channel change affects future scans only.
- Audio and video imports attach `telegram_source_channel` beside `telegram_message_id`; the import idempotency key now includes story + channel + message ID.
- Book volume JSON retains `telegramSourceChannel` and `telegramMessageId`.
- Added `supabase/phase3-telegram-source-mapping.sql` for the two nullable source-channel columns and lookup indexes. It is not applied to Production.
- The Admin calls a separate `/telegram/scan` endpoint; the existing indexed `/telegram/messages` route is not repurposed.
- Scan pages are deduplicated by message ID. A channel-mapped playback request is not allowed to fall through to the old message-ID-only media index, preventing accidental playback of a different channel's same-numbered message.

## Remaining hard gates

- The isolated Worker route validates/admin-gates the channel source but intentionally returns `MTPROTO_CHANNEL_SCAN_NOT_READY` until Phase 2 has a real authorized MTProto session and working channel-history adapter.
- The Worker returns `MTPROTO_SOURCE_MAPPING_NOT_READY` for channel-pinned playback rather than risking a wrong-source match. Actual Channel 1 playback after switching settings to Channel 2 is therefore **NOT VERIFIED / NOT YET IMPLEMENTED**.
- Apply the SQL migration only in the approved pre-production window, then test source persistence and same-message-ID collisions across two channels.
- No live channel scan, real import, or source-aware playback is claimed by this branch.

## Current Phase 3 implementation

- Admin Management & Settings persists the active scan channel reference in `app_settings.hj_admin_settings.value.telegram.sourceChannel`.
- Scan uses that saved source. A changed source blocks pagination/import of stale scan results.
- Worker scan responses provide canonical `sourcePeerId`; selected imports require a valid `-100...` peer ID.
- Audio/video episode rows store both the human-readable original channel reference and immutable `telegram_source_peer_id`. Import identity and duplicate checks use story + peer ID + message ID.
- Book volumes store `telegramSourceChannel`, `telegramSourcePeerId`, and `telegramMessageId` in their existing `volumes` JSON array.
- Public catalog and player resolvers preserve source peer IDs. Protected tickets also carry the peer ID.
- Added a non-applied SQL migration to add peer/channel columns, lookup indexes, drop message-only unique indexes, and create channel + message composite uniqueness. Apply only after review in pre-production.
- Existing legacy episodes with no source peer mapping retain the previous indexed playback route; their original channel cannot be inferred safely and requires an explicit backfill plan.

## Runtime verification still required

- Real MTProto login/session, live channel scan, selected import, and playback are not yet verified.
- Confirm Channel 1 import, change Management Settings to Channel 2, import another episode, then play both channels' episodes and verify identical message IDs cannot collide.
- Apply the migration before deploying the updated public catalog/player code; it is not applied to Production.

- Each imported media item also stores Telegram's account-scoped channel access hash. Audio/video use the private `telegram_source_access_hash` columns; Books store `telegramSourceAccessHash` inside the volume JSON. The public catalog removes these values; the browser receives only the canonical peer ID.
- Worker playback looks up the matching peer + message row, reads the access hash server-side, and resolves an explicit `Api.InputPeerChannel`. Changing the active channel cannot rewrite this mapping.
