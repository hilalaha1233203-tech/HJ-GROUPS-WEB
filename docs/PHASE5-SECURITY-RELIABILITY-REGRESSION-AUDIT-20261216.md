# Phase 5 — Security, reliability and regression audit

Audit date: 2026-12-16  
Status: **CURRENT AUTOMATED BRANCH CHECKS PASS; PHASE 3 SCHEMA APPLIED; PREVIEW CONFIGURATION, E2E AND LIVE PLAYBACK STILL BLOCK PRODUCTION READINESS.**

## Verified repository work

- Phase 3 Admin Scan + Add remains a draft dependency: [PR #17](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/17).
- Phase 4 private MTProto metadata remains a draft: [Web PR #19](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/pull/19) and [Worker PR #15](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/pull/15).
- Phase 4 implementation keeps access hashes and document cache metadata in the RLS-protected `telegram_source_mappings` table; public episode/video/book rows and public book-volume JSON do not receive the access hash or Phase 4 cache fields.
- Phase 3 Web CI [#48700205869](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/48700205869) passed on the current Phase 3 Web head; Phase 3 Worker CI [#48700747882](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/48700747882) passed on the implementation commit (the current Phase 3 branch head adds documentation only).
- Phase 4 Web CI [#49791382282](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791382282) and [#49791373887](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/49791373887) passed on the synchronized Phase 4 branch. Phase 4 Worker CI [#49792202811](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/49792202811) passed on the current Worker Phase 4 head: 46 integration tests, root and Worker production dependency audits, development dependency audit, Wrangler 4.173.1 dry-run and containerless source guard.
- Latest current-head Quality Check [#50014882365](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/50014882365) passed on PR #20 head `ef8f6d5c182c687ce55dffabbe5ea55be1316e53`, including dependency audits, lint/build/unit tests, Pages route smoke tests, secret scan and source guards.
- Added a CORS regression test: Pages Functions now reject the retired Voroa origin even if the stale `CORS_ALLOWED_ORIGINS` binding still contains it; the current Pages origin remains allowed.
- The full dependency audit initially found nine development-tree advisories (including one critical). `npm audit fix --package-lock-only` resolved them; the refreshed lockfile was committed to this draft branch and is now installed reproducibly with `npm ci`. The audit reports **zero vulnerabilities**. Updated lock versions include cross-spawn 7.1.2, eslint 10.17.0, Vite 8.4.4, and zod 4.6.7.
- Mobile featured-hero artwork was reduced to 205 px for widths up to 450 px to address the recorded first-viewport overflow. The branch build and quality checks passed; a browser E2E rerun against this preview is still pending.

## Production database — Phase 3 applied

On 2026-12-17, the owner approved Phase 3 only. Migration `20261217093720_phase3_telegram_source_mapping` was applied to Supabase project `yajkfglagnyvenddyvok`.

Post-apply checks:
- `public.telegram_source_mappings` exists; RLS is enabled and one admin policy is present.
- Source identity columns exist on episodes, video_episodes and books (six columns total).
- Eight expected indexes exist.
- `public.episodes` remains 951 rows and `telegram_source_mappings` has 0 rows.
- No existing media or Storage objects were changed.
- Phase 4 metadata migration `20261211120000_phase4_mtproto_r2_metadata` is still unapplied and requires separate explicit owner approval.

The Phase 3 schema blocker is resolved. A fresh Preview catalog/E2E run remains necessary after the Preview runtime is correctly configured.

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

- **COMPLETED:** Phase 3 Supabase migration applied and verified after owner approval.
- **REQUIRES MY APPROVAL:** apply the additive Phase 4 Supabase metadata migration.
- **REQUIRES MY APPROVAL:** add `SUPABASE_SERVICE_ROLE_KEY` to Cloudflare Pages production (and preview if required) for Admin User Export.
- **REQUIRES MY APPROVAL:** any production Pages/Worker CORS binding cleanup or other secret/binding changes.
- **NOT VERIFIED:** MTProto session authorization, Admin channel scan, mapping persistence in the live database, first media fetch, R2 cache hit, Range/HEAD playback and Premium/VIP/Ads playback regression.
- **NOT VERIFIED:** real Free-plan usage under the expected audience and media sizes.
- **PENDING:** update stale Playwright selectors/network assumptions, provide a non-production QA fixture, and rerun browser E2E after the preview branch is testable.
- All Phase 3/4 PRs remain draft. No PR was merged and no production Pages/Worker deployment was made. Phase 3 schema migration only was applied after owner approval; Phase 4 remains pending.


## 2026-12-18 latest Preview E2E addendum

- Latest Web Quality Check [#50289347914](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/50289347914): **SUCCESS** on PR #20 head `6e233a85f89d125de68a1efb07786d1f4b0f44be`.
- Latest Worker Verify [#50288315306](https://github.com/hilalaha1233203-tech/HJ-Telegram-Streaming/actions/runs/50288315306): **SUCCESS** on PR #15 head `b5a1d323d0e87cae4c39a3a81b5422f806cc7a19`.
- Latest Preview Playwright [#50289347947](https://github.com/hilalaha1233203-tech/HJ-GROUPS-WEB/actions/runs/50289347947): **12 passed, 2 failed**. The exact Preview commit health check passed. Remaining failures are Admin health/navigation; privileged Admin/entitlement endpoints return HTTP 500 because Preview health reports `supabaseServerConfigured:false`. Google identity authorization returns HTTP 404.
- Read-only Supabase policy inspection shows `ad_unlocks` and `shortener_unlocks` explicitly deny browser/anon/authenticated table access. Do not bypass this by changing the handlers to use a publishable key. Privileged API access needs the existing Preview-only server secret.
- Supabase Auth Manual Linking is the remaining project-level prerequisite for `auth.linkIdentity()` / Google backup identity linking. No Auth setting changed.
- Phase 3 remains applied; Phase 4 remains unapplied and requires separate approval. 951 episodes remain preserved and mapping table has 0 rows.
- No Production deployment, PR merge, secret/binding update, Phase 4 migration, Telegram session authorization, scan/import, R2 media cache fill, original media deletion, or Episode Analytics change occurred.
- **Production remains NO-GO.**
