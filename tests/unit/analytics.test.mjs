import fs from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeStoryAnalyticsId } from '../../src/lib/analyticsIdentity.js'
import { ANALYTICS_BATCH_SIZES, getEpisodeAnalyticsBatch, summarizeEpisodeAnalyticsBatch } from '../../src/lib/analyticsBatch.js'

test('story_view normalizes Telegram story IDs to the real numeric story ID', () => {
  assert.equal(normalizeStoryAnalyticsId('tg-story-3'), 3)
  assert.equal(normalizeStoryAnalyticsId(3), 3)
  assert.equal(normalizeStoryAnalyticsId('3'), 3)
  assert.equal(normalizeStoryAnalyticsId('tg-story-invalid'), null)
  assert.equal(normalizeStoryAnalyticsId(null), null)
})

 
test('episode analytics uses the synchronously selected media context before playback starts', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  for (const startMarker of ['const openPlayer = (story, episode) =>', 'const selectEpisode = (episode) =>']) {
    const start = app.indexOf(startMarker)
    const prepare = app.indexOf('void prepareEpisodePlayback', start)
    const analyticsRef = app.indexOf('analyticsCurrentMediaRef.current =', start)
    assert.ok(start >= 0 && analyticsRef > start && prepare > analyticsRef)
  }
  const playHandler = app.slice(
    app.indexOf('const handleMediaPlay = () =>'),
    app.indexOf('const handleLoadedMetadata =', app.indexOf('const handleMediaPlay = () =>'))
  )
  assert.match(playHandler, /analyticsCurrentMediaRef\.current/)
  assert.match(playHandler, /episode_id:/)
  assert.match(playHandler, /story_id:/)
})


test('episode analytics keeps one logical media-play session when the same episode is reopened', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.ok(app.includes('const analyticsActiveMediaKeyRef = useRef(null)'))
  assert.ok(app.includes('const mediaKey ='))
  assert.ok(app.includes('if (playerOpen && analyticsActiveMediaKeyRef.current === mediaKey)'))
  assert.ok(app.includes('analyticsActiveMediaKeyRef.current = null'))
  assert.ok(app.includes('analyticsPlaybackSessionRef.current = null'))
})
test('episode analytics batches start at the selected episode and cap at the available rows', () => {
  const episodes = Array.from({ length: 12 }, (_, index) => ({ id: index + 1, episode_number: index + 1 }))
  assert.deepEqual(
    getEpisodeAnalyticsBatch(episodes, 6, 10).map((episode) => episode.episode_number),
    [6, 7, 8, 9, 10, 11, 12]
  )
  assert.equal(getEpisodeAnalyticsBatch(episodes, 10, 100).length, 3)
})

test('episode analytics batch summary keeps additive metrics without summing unique viewers', () => {
  assert.deepEqual(
    summarizeEpisodeAnalyticsBatch([
      { total_plays: 4, completed_plays: 1, ad_unlock_starts: 2, ad_unlock_completions: 1, shortener_unlock_completions: 1, actual_unlocks: 1 },
      { total_plays: 6, completed_plays: 2, ad_unlock_starts: 3, ad_unlock_completions: 2, shortener_unlock_completions: 2, actual_unlocks: 4 },
    ]),
    {
      episode_count: 2,
      total_plays: 10,
      completed_plays: 3,
      ad_unlock_starts: 5,
      ad_unlock_completions: 3,
      shortener_unlock_completions: 3,
      average_plays_per_episode: 5,
    }
  )
})

test('analytics batch size options are fixed to supported review sizes', () => {
  assert.deepEqual([...ANALYTICS_BATCH_SIZES], [10, 25, 50, 100])
})


test('admin analytics explicitly separates rewarded Ads from Shortener unlocks', () => {
  const panel = fs.readFileSync('src/AdminPanel.jsx', 'utf8')
  const migration = fs.readFileSync('supabase/migrations/20261003102000_user_activity_actual_unlock_counts.sql', 'utf8')
  assert.match(panel, /Rewarded Ad Unlocks/)
  assert.match(panel, /Shortener Unlocks/)
  assert.match(panel, /Actual Shortener Unlocks/)
  assert.match(panel, /Rewarded Ads and Shortener are separate unlock paths/)
  assert.match(migration, /shortener_unlock_completions/)
  assert.match(migration, /total_unlocks/)
  assert.match(migration, /actual_shortener_unlocks/)
  assert.match(migration, /from public\.ad_unlocks u where u\.user_id=a\.user_id and u\.provider='rewarded_ad'/)
  assert.match(migration, /from public\.shortener_unlocks u where u\.user_id=a\.user_id/)
})


test('analytics session linking is wired to authenticated profiles', () => {
  const analytics = fs.readFileSync('src/lib/analytics.js', 'utf8')
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const panel = fs.readFileSync('src/AdminPanel.jsx', 'utf8')

  assert.match(analytics, /linkAnalyticsSessionToUser/)
  assert.match(analytics, /fetch\('\/api\/analytics\/link-session'/)
  assert.doesNotMatch(analytics, /supabase\.rpc\('link_analytics_session'/)
  assert.match(app, /linkAnalyticsSessionToUser\(\)/)
  assert.match(panel, /Known Account/)
  assert.match(panel, /Anonymous visitor/)
})

test('user activity unlock columns are sourced from actual entitlement tables, not completion events', () => {
  const migration = fs.readFileSync('supabase/migrations/20261003102000_user_activity_actual_unlock_counts.sql', 'utf8')
  const userRows = migration.slice(migration.indexOf('  user_rows as ('), migration.indexOf('  anonymous_rows as ('))
  assert.match(userRows, /from public\.ad_unlocks.*ad_unlocks/)
  assert.match(userRows, /from public\.shortener_unlocks.*shortener_unlocks/)
  assert.doesNotMatch(userRows, /ad_unlocks.*filter\(where a\.event_type='ad_unlock_completed'/)
})


test('admin/test telemetry is excluded from future client analytics writes', () => {
  const analytics = fs.readFileSync('src/lib/analytics.js', 'utf8')
  assert.match(analytics, /app_metadata\?\.role/)
  assert.match(analytics, /if \(identity\.is_admin\) return false/)
})

test('story analytics uses a stable story-view dedupe key', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /story-view:\$\{storyAnalyticsId\}/)
})


test('analytics session links are routed through the authenticated backend endpoint', () => {
  const server = fs.readFileSync('server/analyticsSession.mjs', 'utf8')
  const root = fs.readFileSync('server.mjs', 'utf8')
  assert.match(server, /SUPABASE_SERVICE_ROLE_KEY/)
  assert.match(server, /auth\.getUser\(accessToken\)/)
  assert.match(server, /analytics_session_links/)
  assert.match(server, /session_id/)
  assert.match(root, /\/api\/analytics\/link-session/)
})


test('Pages analytics session linking uses the signed-in user role and remains idempotent without broad SELECT grants', () => {
  const handler = fs.readFileSync('functions/_lib/analytics.js', 'utf8')
  assert.match(handler, /role: 'user'/)
  assert.match(handler, /authorization: bearerToken\(request\)/)
  assert.match(handler, /Prefer: 'return=minimal'/)
  assert.match(handler, /response\.status !== 409/)
  assert.doesNotMatch(handler, /resolution=ignore-duplicates/)
})

test('Pages Web Push reads and writes only the signed-in user rows through RLS', () => {
  const handler = fs.readFileSync('functions/_lib/webPush.js', 'utf8')
  assert.match(handler, /role:'user'/)
  assert.match(handler, /authorization:bearerToken\(request\)/)
})


test('analytics event payload contains only columns defined by user_activity', () => {
  const analytics = fs.readFileSync('src/lib/analytics.js', 'utf8')
  const row = analytics.slice(analytics.indexOf('    const row = {'), analytics.indexOf('    const { error }', analytics.indexOf('    const row = {')))
  assert.match(row, /user_id: identity\.user_id/)
  assert.match(row, /session_id: identity\.session_id/)
  assert.doesNotMatch(row, /\.\.\.identity/)
  assert.doesNotMatch(row, /is_admin/)
})


test('admin sessions are excluded from analytics account linking on both client and server', () => {
  const client = fs.readFileSync('src/lib/analytics.js', 'utf8')
  const server = fs.readFileSync('functions/_lib/analytics.js', 'utf8')
  assert.match(client, /session\.user\.app_metadata\?\.role/)
  assert.match(server, /user\.app_metadata\?\.role/)
  assert.match(server, /linked: false/)
})
