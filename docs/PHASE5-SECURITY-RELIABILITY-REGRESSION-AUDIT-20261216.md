# Phase 5 — Security, reliability and regression audit

Audit date: 2026-12-16  
Status: **AUTOMATED BRANCH CHECKS PASS; PRODUCTION READINESS BLOCKED BY UNAPPLIED SCHEMA, MISSING PAGES SECRET, AND UNVERIFIED PLAYBACK.**

## Verified repository work

- Phase 3 Admin Scan + Add remains a draft dependency: [PR #17](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/17).
- Phase 4 private MTProto metadata remains a draft: [Web PR #19](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/19) and [Worker PR #15](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/pull/15).
- Phase 4 implementation keeps access hashes and document cache metadata in the RLS-protected `telegram_source_mappings` table; public episode/video/book rows and public book-volume JSON do not receive the access hash or Phase 4 cache fields.
- Phase 3 Web CI [#48700205869](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/48700205869) passed on the current Phase 3 Web head; Phase 3 Worker CI [#48700747882](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/48700747882) passed on the implementation commit (the current Phase 3 branch head adds documentation only).
- Phase 4 Web CI [#49791382282](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791382282) and [#49791373887](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791373887) passed on the synchronized Phase 4 branch. Phase 4 Worker CI [#49792202811](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/49792202811) passed on the current Worker Phase 4 head: 46 integration tests, root and Worker production dependency audits, development dependency audit, Wrangler 4.173.1 dry-run and containerless source guard.
- Latest Phase 5 CI [#49794905131](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49794905131) passed: reproducible `npm ci`, production and full dependency audits (zero vulnerabilities), lint, build, unit tests, Pages Functions route smoke tests, secret scan, migration filename checks, cover asset checks and source guards.
- Added a CORS regression test: Pages Functions now reject the retired Voroa origin even if the stale `CORS_ALLOWED_ORIGINS` binding still contains it; the current Pages origin remains allowed.
- The full dependency audit initially found nine development-tree advisories (including one critical). `npm audit fix --package-lock-only` resolved them; the refreshed lockfile was committed to this draft branch and is now installed reproducibly with `npm ci`. The audit reports **zero vulnerabilities**. Updated lock versions include cross-spawn 7.1.2, eslint 10.17.0, Vite 8.4.4, and zod 4.6.7.
- Mobile featured-hero artwork was reduced to 205 px for widths up to 450 px to address the recorded first-viewport overflow. The branch build and quality checks passed; a browser E2E rerun against this preview is still pending.

## Production database — read-only inspection

- Supabase migration history currently ends at `20261204031511_phase5v_dispatch_state_lockdown`.
- Neither `20261217093720_phase3_telegram_source_mapping` nor `20261218124022_phase4_mtproto_r2_metadata` is recorded as applied.
- Read-only `information_schema.columns` inspection found no `public.telegram_source_mappings` table and no `telegram_source_peer_id` columns on `episodes`, `books`, or `video_episodes`.
- Therefore Phase 3/4 MTProto source mapping is **not production-operational**. Phase 3 schema must be reviewed/applied first; Phase 4 metadata migration follows. Both require explicit owner approval. No migration was applied.

## Live production E2E findings

Main-branch Playwright run [#49740384384](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49740384384) produced six failure categories:

1. Admin health test expects an obsolete `Audio Stories` tab inside the admin overlay; current admin navigation is `Overview / Create / Manage / Analytics / Security / Management & Settings`. The test selector needs updating.
2. Admin User Export returned HTTP 401. Cloudflare Pages project inspection shows no `SUPABASE_SERVICE_ROLE_KEY` in either production or preview environment configuration. The export handler requires this server-side key. Adding it is a secret change and requires explicit approval.
3. Latest Episodes E2E timed out waiting for the legacy direct `/rest/v1/episodes` request. The test's network assumption needs review against the current public-catalog route; the page itself rendered the existing catalog.
4. Playback E2E did not observe a media request after selecting Episode 1. This is **NOT VERIFIED** and remains a release blocker until the correct deployed mapping, Worker and Telegram source are exercised.
5. The live QA test expected a seeded `Empty Description` story that was not present in the production catalog. Treat this as a missing test fixture, not proof of a catalog regression.
6. Mobile featured hero measured about 662 px against a 633 px first-viewport threshold at 375×812. The CSS correction is on this branch; it has not yet been browser-verified on the preview deployment.

## Cloudflare and R2 inspection — read-only

- The deployed Worker has secret bindings named `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_SESSION`, `TELEGRAM_BOT_TOKEN`, and Supabase service-role keys. Secret values were not read. A configured secret name or `telegramConfigured` status does **not** prove MTProto authorization or channel access; no Telegram RPC, channel scan or media playback was run.
- Existing `hj-groups-media` R2 bucket is in APAC. Inspection found one approximately 455 KB public-catalog object under `streaming-cache/` and no MTProto media-cache objects. The existing two-day lifecycle was not changed.
- R2 bucket CORS still lists retired Voroa/Vercel origins and does not list the Pages origin. The deployed Worker and Pages `CORS_ALLOWED_ORIGINS` bindings also still include the retired Voroa origin. The Phase 4 Worker source removes Voroa from its default allowlist, but the deployed binding overrides that default. The media path is Worker-proxied and uses Worker CORS. Bucket CORS and deployed Pages/Worker bindings were not changed; cleanup requires owner approval.
- Current documented Workers Free limits: 100,000 requests/day, 10 ms CPU/request, 128 MB memory/isolate and 50 subrequests/request ([Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/)).
- Current R2 Standard Free allowances: 10 GB-month storage, 1 million Class A and 10 million Class B operations/month, with free internet egress ([R2 pricing](https://developers.cloudflare.com/r2/pricing/)). Account monthly operation/storage consumption and actual MTProto CPU/memory use have not been measured; Free-plan feasibility is therefore **NOT VERIFIED**.
- No production Worker deployment, R2 lifecycle change, Pages binding change or secret update was made.

## Supabase advisors — read-only

- Security: one warning — leaked-password protection is disabled ([Supabase guidance](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)). Enabling it changes Auth behavior and is not performed here.
- Performance: five unindexed foreign keys and twenty currently unused indexes were reported. These are informational; no indexes were added or removed without query/workload evidence.
- Health: no advisor findings returned.

## Repository independence and preservation

- Code search found no HJ-GROUPS-OF-FILES runtime dependency in HJ-GROUPS-WEB or HJ-Telegram-Streaming; the only Web match was historical migration documentation.
- No bulk episode migration, media copy, compression, remapping or deletion was performed.
- Episode Analytics was not changed.
- Existing Bot API routes and access checks remain in place; no architecture/runtime migration was made.

## Remaining gates

- **REQUIRES MY APPROVAL:** apply Phase 3 and Phase 4 Supabase migrations, in dependency order.
- **REQUIRES MY APPROVAL:** add `SUPABASE_SERVICE_ROLE_KEY` to Cloudflare Pages production (and preview if required) for Admin User Export.
- **REQUIRES MY APPROVAL:** any production Pages/Worker CORS binding cleanup or other secret/binding changes.
- **NOT VERIFIED:** MTProto session authorization, Admin channel scan, mapping persistence in the live database, first media fetch, R2 cache hit, Range/HEAD playback and Premium/VIP/Ads playback regression.
- **NOT VERIFIED:** real Free-plan usage under the expected audience and media sizes.
- **PENDING:** update stale Playwright selectors/network assumptions, provide a non-production QA fixture, and rerun browser E2E after the preview branch is testable.
- All Phase 3/4 PRs remain draft. No PR was merged, no production deployment was made, and no production database migration was applied.


---

## 2026-12-19 continuation correction — supersedes stale statements above where noted

The 2026-12-16 audit is retained as a historical checkpoint. The following read-only checks were performed on 2026-12-19:

### Supabase Phase 3/4 schema and migration state — VERIFIED
- `supabase_migrations.schema_migrations` contains `20261217093720` (Phase 3 Telegram source mapping) and `20261218124022` (Phase 4 MTProto/R2 metadata), as well as `20261204031511`.
- `public.telegram_source_mappings` and `public.streaming_media_sources` both exist.
- Both tables have RLS enabled. `telegram_source_mappings` has an authenticated `is_hj_admin()` policy; `streaming_media_sources` is service-role-only.
- Required `episodes` source-peer/source-channel columns exist. `video_episodes` has `number`, `telegram_source_channel`, and `telegram_source_peer_id`; it does not have `episode_number`.
- Current counts: 951 `episodes`; 0 `video_episodes`; 0 `telegram_source_mappings`; 0 `streaming_media_sources`. All 951 legacy audio/book episodes with Telegram message IDs remain unpinned. No data was changed.

### Pages Production configuration — VERIFIED
- Production now lists `SUPABASE_SECRET_KEY` and `SUPABASE_PUBLISHABLE_KEY` as `secret_text`; secret values were not read.
- Production has `COVERS_BUCKET` and `MEDIA_CACHE` bindings. Preview intentionally has no Supabase secret; no production secret was copied to Preview.
- `HJ_WEB_BACKEND_URL` remains a stale configured variable, but the current source/build guard rejects its use in `src/`, `functions/`, and `dist/`. It was not removed from Production.

### R2 and Worker — VERIFIED configuration, live media NOT VERIFIED
- `hj-groups-media` is bound as Worker `MEDIA_CACHE`.
- Live lifecycle API: `streaming-cache/` expires after 172800 seconds (48 hours); `media/` expires after 600 seconds; `tts/` after 604800 seconds; `tts-usage/` after 172800 seconds.
- R2 object listing returned 0 objects, including `streaming-cache/mtproto-media/`. No real MTProto cache fill/hit has been verified.
- Worker secret inventory contains the names `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, and `TELEGRAM_SESSION`. Values were not read. Secret presence does not prove session authorization.
- Worker telemetry over the last 24 hours returned zero events for `/telegram/scan` and `/audio/message/`; no live scan/playback was triggered in this continuation.

### Current code/Preview verification
- Web PR #25 Quality Check `50520738559`: PASS; Preview Playwright `50520738584`: 12 passed, 3 skipped, 0 failed. Skips are intentional for unconfigured TTS, Worker preview CORS awaiting Worker PR #19, and real Telegram playback awaiting channel-pinned test media/session authorization.
- Web PR #24 Quality Check `50521718845`: PASS after private invite URL UI handling and channel-scan query normalization fix. PR #24 is retargeted to current main and GitHub reports mergeable/clean.
- Web PR #26 Quality Check `50520370729`: PASS.
- Web PR #27 Quality Check `50520273060`: PASS, including Pages and legacy server export schema tests. Authenticated production XLSX download remains not verified.
- Worker PR #19 and #20 checks pass; both remain Draft and are not deployed.

### Still not verified / still gated
- MTProto session authorization and channel membership have not been tested. The authorized Telegram account must already be a member of the private channel; Worker PR #20 uses a read-only check and never auto-joins.
- No live Admin scan, mapping write, first media fetch, R2 cache HIT, Range/HEAD, or browser playback has been performed.
- No production PR merge/deploy was performed. Worker PR #19/#20 and Web PR #24/#25/#26/#27/#29 remain Draft.
- Leaked Password Protection remains intentionally disabled per owner preference.
