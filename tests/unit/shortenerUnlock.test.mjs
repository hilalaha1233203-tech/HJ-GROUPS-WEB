import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

process.env.UNLOCK_TOKEN_SECRET = 'test-only-hj-groups-unlock-secret'
process.env.AROLINKS_API_TOKEN = 'test-arolinks-token'
process.env.EARN4LINK_API_TOKEN = 'test-earn4link-token'

const {
  getProviderOrder,
  extractProviderUrl,
  callProvider,
  createShortLinkWithFallback,
  hmacToken,
  randomToken,
  safeReturnPath,
  calculateUnlockExpiry,
  isIntentUsable,
  contentPath,
  isReusableShortLink,
  isEntitlementActive,
  chooseUnlockExpiry,
  extractBearer,
  isLikelyJwt,
} = await import('../../server/shortenerUnlock.mjs')

const shortener = await import('../../src/lib/shortenerProviders.js')

test('Bearer authentication header is parsed correctly', () => {
  assert.equal(extractBearer({ headers: { authorization: 'Bearer abc123' } }), 'abc123')
  assert.equal(extractBearer({ headers: { authorization: 'bearer xyz789' } }), 'xyz789')
  assert.equal(extractBearer({ headers: { authorization: 'Basic abc123' } }), '')
  assert.equal(extractBearer({ headers: {} }), '')
})


test('malformed bearer tokens are rejected before remote Supabase verification', () => {
  assert.equal(isLikelyJwt('header.payload.signature'), true)
  assert.equal(isLikelyJwt('abc.def'), false)
  assert.equal(isLikelyJwt(''), false)
  assert.equal(isLikelyJwt('not-a-jwt'), false)
})

test('provider normalization defaults to AroLinks primary and Earn4Link fallback', () => {
  const settings = shortener.normalizeShortenerSettings({})
  assert.equal(settings.primaryProvider, 'arolinks')
  assert.equal(settings.fallbackProvider, 'earn4link')
  assert.equal(shortener.getShortenerProviderHint(settings), 'AroLinks → Earn4Link')
})

test('provider normalization preserves an explicit None fallback', () => {
  const settings = shortener.normalizeShortenerSettings({
    primaryProvider: 'arolinks',
    fallbackProvider: '',
  })
  assert.equal(settings.fallbackProvider, '')
  assert.deepEqual(shortener.getShortenerProviderOrder(settings), ['arolinks'])
})

test('provider normalization persists the Admin primaryShortener field', () => {
  const settings = shortener.normalizeShortenerSettings({
    primaryShortener: 'earn4link',
    fallbackShortener: 'arolinks',
  })
  assert.equal(settings.primaryProvider, 'earn4link')
  assert.equal(settings.primaryShortener, 'earn4link')
  assert.equal(settings.fallbackProvider, 'arolinks')
  assert.equal(settings.fallbackShortener, 'arolinks')
})

test('provider order removes duplicates and ignores unsupported providers', () => {
  assert.deepEqual(
    getProviderOrder({ primary: 'arolinks', fallback: 'arolinks' }),
    ['arolinks']
  )
  assert.deepEqual(
    getProviderOrder({ primary: 'invalid', fallback: 'earn4link' }),
    ['earn4link']
  )
})

test('provider URL extraction accepts documented-style JSON response', () => {
  assert.equal(
    extractProviderUrl(
      'earn4link',
      JSON.stringify({ status: 'success', shortenedUrl: 'https://earn4link.in/abc123' })
    ),
    'https://earn4link.in/abc123'
  )
  assert.equal(
    extractProviderUrl('arolinks', JSON.stringify({
      shortenedUrl: 'https://arolinks.com/xyz789',
    })),
    'https://arolinks.com/xyz789'
  )
})

test('provider URL extraction rejects unrelated hosts', () => {
  assert.equal(
    extractProviderUrl('earn4link', JSON.stringify({
      shortenedUrl: 'https://example.com/not-a-provider-link',
    })),
    ''
  )
})

test('primary provider succeeds without invoking fallback', async () => {
  const originalFetch = global.fetch
  const calls = []
  global.fetch = async (url) => {
    calls.push(String(url))
    return new Response(
      JSON.stringify({ shortenedUrl: 'https://arolinks.com/primary123' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  try {
    const result = await createShortLinkWithFallback(
      'https://hj-groups.example/unlock/audio/25',
      'hj-audio-25',
      ['arolinks', 'earn4link']
    )
    assert.equal(result.provider, 'arolinks')
    assert.equal(result.shortUrl, 'https://arolinks.com/primary123')
    assert.equal(calls.length, 1)
    assert.match(calls[0], /arolinks\.com\/api/)
  } finally {
    global.fetch = originalFetch
  }
})

test('failed primary provider falls back to Earn4Link', async () => {
  const originalFetch = global.fetch
  const calls = []
  global.fetch = async (url) => {
    const target = new URL(url)
    calls.push(target.hostname)
    if (target.hostname === 'arolinks.com') {
      return new Response('temporary failure', { status: 503 })
    }
    return new Response(
      JSON.stringify({ status: 'success', shortenedUrl: 'https://earn4link.in/fallback456' }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  try {
    const result = await createShortLinkWithFallback(
      'https://hj-groups.example/unlock/audio/25',
      'hj-audio-25',
      ['arolinks', 'earn4link']
    )
    assert.equal(result.provider, 'earn4link')
    assert.equal(result.shortUrl, 'https://earn4link.in/fallback456')
    assert.deepEqual(calls, ['arolinks.com', 'earn4link.in'])
  } finally {
    global.fetch = originalFetch
  }
})

test('both providers failing returns an aggregated failure', async () => {
  const originalFetch = global.fetch
  global.fetch = async () => new Response('failure', { status: 502 })

  try {
    await assert.rejects(
      createShortLinkWithFallback(
        'https://hj-groups.example/unlock/audio/25',
        '',
        ['arolinks', 'earn4link']
      ),
      /All shortener providers failed/
    )
  } finally {
    global.fetch = originalFetch
  }
})

test('unlock tokens are random and HMAC changes when token changes', () => {
  const first = randomToken()
  const second = randomToken()
  assert.notEqual(first, second)
  assert.equal(first.length >= 40, true)
  assert.notEqual(hmacToken(first), hmacToken(second))
})

test('unlock return paths cannot become open redirects', () => {
  assert.equal(safeReturnPath('/'), '/')
  assert.equal(safeReturnPath('/story/25?episode=3'), '/story/25?episode=3')
  assert.equal(safeReturnPath('https://evil.example/steal'), '/')
  assert.equal(safeReturnPath('//evil.example/steal'), '/')
  assert.equal(safeReturnPath('/\r\nLocation: https://evil.example'), '/')
  assert.equal(safeReturnPath('/\\\\evil.example/path'), '/')
})

test('six-hour expiry uses server-side duration in UTC ISO format', () => {
  const now = Date.parse('2026-09-26T10:00:00.000Z')
  assert.equal(
    calculateUnlockExpiry(now, 360),
    '2026-09-26T16:00:00.000Z'
  )
})

test('unlock intent rejects wrong user, wrong content, expired, and already-used sessions', () => {
  const base = {
    user_id: 'user-1',
    content_type: 'audio',
    content_id: 25,
    status: 'pending',
    expires_at: '2026-09-26T11:00:00.000Z',
  }
  const now = Date.parse('2026-09-26T10:00:00.000Z')

  assert.equal(
    isIntentUsable(base, {
      userId: 'user-1',
      contentType: 'audio',
      contentId: 25,
      nowMs: now,
    }),
    true
  )

  assert.equal(
    isIntentUsable(base, {
      userId: 'user-2',
      contentType: 'audio',
      contentId: 25,
      nowMs: now,
    }),
    false
  )

  assert.equal(
    isIntentUsable(base, {
      userId: 'user-1',
      contentType: 'video',
      contentId: 25,
      nowMs: now,
    }),
    false
  )

  assert.equal(
    isIntentUsable(base, {
      userId: 'user-1',
      contentType: 'audio',
      contentId: 26,
      nowMs: now,
    }),
    false
  )

  assert.equal(
    isIntentUsable({
      ...base,
      expires_at: '2026-09-26T09:59:00.000Z',
    }, {
      userId: 'user-1',
      contentType: 'audio',
      contentId: 25,
      nowMs: now,
    }),
    false
  )

  assert.equal(
    isIntentUsable({
      ...base,
      status: 'completed',
    }, {
      userId: 'user-1',
      contentType: 'audio',
      contentId: 25,
      nowMs: now,
    }),
    false
  )
})

test('callProvider validates provider-specific URL host', async () => {
  const originalFetch = global.fetch
  global.fetch = async () => new Response(
    JSON.stringify({ shortenedUrl: 'https://example.com/wrong' }),
    { status: 200 }
  )

  try {
    await assert.rejects(
      callProvider('earn4link', 'https://hj-groups.example/unlock/audio/25', ''),
      /provider request failed/
    )
  } finally {
    global.fetch = originalFetch
  }
})


test('permanent short-link reuse requires an active matching provider chain', () => {
  assert.equal(
    isReusableShortLink({
      active: true,
      short_url: 'https://arolinks.com/episode25',
      destination_path: '/unlock/audio/25',
      provider_chain: 'arolinks>earn4link',
    }, 'arolinks>earn4link'),
    true
  )
  assert.equal(
    isReusableShortLink({
      active: true,
      short_url: 'https://arolinks.com/episode25',
      destination_path: '/unlock/audio/25',
      provider_chain: 'earn4link',
    }, 'arolinks>earn4link'),
    false
  )
  assert.equal(
    isReusableShortLink({
      active: true,
      short_url: '',
      destination_path: '/unlock/audio/25',
      provider_chain: 'arolinks>earn4link',
    }, 'arolinks>earn4link'),
    false
  )
})

test('temporary entitlement is active only while server expiry is in the future', () => {
  const now = Date.parse('2026-09-26T10:00:00.000Z')
  assert.equal(isEntitlementActive('2026-09-26T10:00:01.000Z', now), true)
  assert.equal(isEntitlementActive('2026-09-26T10:00:00.000Z', now), false)
  assert.equal(isEntitlementActive('2026-09-26T09:59:59.000Z', now), false)
  assert.equal(isEntitlementActive('not-a-date', now), false)
})

test('duplicate unlock completion never shortens an existing later expiry', () => {
  assert.equal(
    chooseUnlockExpiry(
      '2026-09-26T16:00:00.000Z',
      '2026-09-26T12:00:00.000Z'
    ),
    '2026-09-26T16:00:00.000Z'
  )
  assert.equal(
    chooseUnlockExpiry(
      '2026-09-26T12:00:00.000Z',
      '2026-09-26T16:00:00.000Z'
    ),
    '2026-09-26T16:00:00.000Z'
  )
})

test('unlock routes cover audio, video and book content types', () => {
  assert.equal(contentPath('audio', 25), '/unlock/audio/25')
  assert.equal(contentPath('video', 12), '/unlock/video/12')
  assert.equal(contentPath('book', 7), '/unlock/book/7')
})

test('a direct unlock route cannot grant abandoned-flow access', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const start = source.indexOf('async function startUnlock')
  const complete = source.indexOf('async function completeUnlock')
  assert.ok(start >= 0 && complete > start)
  const startBlock = source.slice(start, complete)
  assert.equal(startBlock.includes(".from('shortener_unlocks')"), false)
  assert.equal(startBlock.includes("shortener_unlocks"), false)
  assert.equal(startBlock.includes("createIntent"), true)
})

test('completion polling without a return cookie is a successful no-op', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const completeStart = source.indexOf('async function completeUnlock')
  const block = source.slice(completeStart, source.indexOf('async function unlockLanding'))
  assert.match(
    block,
    /if \(!rawToken\) return json\(res, 200, \{ ok: false, reason: 'no_completion_session' \}\)/
  )
})

test('final completion requires the authenticated completion endpoint to consume the one-time session', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const completeStart = source.indexOf('async function completeUnlock')
  const handlerStart = source.indexOf('export async function handleShortenerRequest')
  assert.ok(completeStart >= 0 && handlerStart > completeStart)
  const block = source.slice(completeStart, handlerStart)
  assert.match(block, /await authenticate\(req\)/)
  assert.match(block, /hj_unlock_code/)
  assert.match(block, /status !== 'pending'/)
  assert.match(block, /from\('shortener_unlocks'\)/)
  assert.match(block, /insert/)
})

test('unlock completion cannot accept arbitrary browser expiry values', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const completeStart = source.indexOf('async function completeUnlock')
  const block = source.slice(completeStart, source.indexOf('async function unlockLanding'))
  assert.equal(block.includes("body?.expiresAt"), false)
  assert.equal(block.includes("body.expiresAt"), false)
  assert.match(block, /calculateUnlockExpiry\(Date\.now\(\), settings\.unlockDurationMinutes\)/)
})

test('provider regeneration does not deactivate the existing link before a replacement succeeds', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const start = source.indexOf('async function getOrCreateShortLink')
  const end = source.indexOf('function isReusableShortLink', start)
  const block = source.slice(start, end)
  const createIndex = block.indexOf('createShortLinkWithFallback(')
  const updateIndex = block.indexOf(".from('shortener_links')\n        .update(")
  assert.ok(createIndex >= 0)
  assert.ok(updateIndex > createIndex)
  assert.equal(block.slice(0, createIndex).includes('deactivateExistingShortLink'), false)
})

test('shortener start re-checks existing server-side access before creating a provider intent', async () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const start = source.indexOf('async function startUnlock')
  const settings = source.indexOf('const settings = await getAdminSettings()', start)
  assert.ok(start >= 0 && settings > start)
  const block = source.slice(start, settings)
  assert.match(block, /getExistingAccess\(user, contentType, contentId, content\)/)
  assert.match(block, /alreadyGranted: true/)
  assert.match(block, /return json\(res, 200/)
})

test('secret configuration is server-only and never referenced through VITE_ variables', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  for (const secret of [
    'AROLINKS_API_TOKEN',
    'EARN4LINK_API_TOKEN',
    'UNLOCK_TOKEN_SECRET',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]) {
    assert.equal(source.includes('VITE_' + secret), false)
  }
})

test('secure media keeps Ads content behind the server entitlement check', async () => {
  const source = readFileSync(
    resolve(process.cwd(), 'src/lib/secureMedia.js'),
    'utf8'
  )
  assert.match(source, /resolveAccessType\(item\)\.includes\('ads'\)/)
  assert.match(source, /fetch\('\/api\/shortener\/access'/)
  assert.match(source, /contentType,\n      contentId/)
})


test('Shortener preview respects the persisted enabled flag and configured provider order', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )
  const previewStart = source.indexOf('async function previewUnlock')
  const start = source.indexOf('const settings = await getAdminSettings()', previewStart)
  const context = source.slice(start, source.indexOf('const { storyId, episodeNumber }', start))
  assert.match(context, /if \(!settings\.shortenerEnabled\)/)
  assert.match(context, /getProviderOrder\(settings\)\.length/)
  assert.match(context, /Shortener unlock is currently disabled/)
})

test('server unlock flow is range-aware and keeps secure access on the existing API path', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )

  assert.match(source, /\/api\/shortener\/preview/)
  assert.match(source, /resolveAdUnlockPlan\(episodeNumber, settings\.episodeUnlockRules\)/)
  assert.match(source, /start_episode_number/)
  assert.match(source, /end_episode_number/)
  assert.match(source, /getExistingEpisodeNumbers\(/)
  assert.match(source, /findActiveShortenerUnlock\(/)
  assert.match(source, /\.eq\('story_id', storyId\)/)
  assert.match(source, /\.lte\('start_episode_number', episodeNumber\)/)
  assert.match(source, /\.gte\('end_episode_number', episodeNumber\)/)
  assert.match(source, /episodeNumbers/)
})

test('audio Ads range lookup supports both number and legacy episode_number columns', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )

  assert.match(source, /const \[numberResult, episodeNumberResult\]/)
  assert.match(source, /\.gte\('number', startEpisode\)/)
  assert.match(source, /\.lte\('number', endEpisode\)/)
  assert.match(source, /\.gte\('episode_number', startEpisode\)/)
  assert.match(source, /\.lte\('episode_number', endEpisode\)/)
  assert.match(source, /\[\.\.\.\(numberResult\.data \|\| \[\]\), \.\.\.\(episodeNumberResult\.data \|\| \[\]\)\]/)
})

test('legacy single-episode entitlements remain readable alongside range entitlements', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )

  assert.match(source, /start_episode_number == null/)
  assert.match(source, /episodeNumber = row\.start_episode_number \?\?/)
  assert.match(source, /unlockEndEpisode: row\.end_episode_number \?\? episodeNumber/)
})

test('legacy active Ads entitlement is enriched with story and episode identity before returning alreadyGranted', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )

  assert.ok(source.includes("if (['audio', 'video'].includes(contentType) && (exact.start_episode_number == null || exact.end_episode_number == null))"))
  assert.ok(source.includes('existingStoryId = existingStoryId ?? context.storyId'))
  assert.ok(source.includes('existingStartEpisode = existingStartEpisode ?? context.episodeNumber'))
  assert.ok(source.includes('episodeNumbers: existingEpisodeNumbers'))
})

test('Shortener rule configuration errors are treated as server configuration failures', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'server/shortenerUnlock.mjs'),
    'utf8'
  )

  assert.match(source, /Shortener episode unlock rules are invalid/)
})


test('Pages completion probe runs only after the verified shortener return redirect', () => {
  const handler = readFileSync(
    resolve(process.cwd(), 'functions/_lib/shortener.js'),
    'utf8'
  )
  const app = readFileSync(
    resolve(process.cwd(), 'src/App.jsx'),
    'utf8'
  )
  assert.match(handler, /target\.searchParams\.set\('shortener_return','1'\)/)
  assert.match(app, /returnUrl\.searchParams\.get\('shortener_return'\) !== '1'/)
  assert.match(app, /currentUrl\.searchParams\.delete\('shortener_return'\)/)
  assert.match(app, /if \(response\.status === 204\) \{[\s\S]*?unlock confirmation cookie was missing[\s\S]*?return/)
  assert.match(handler, /if \(!rawCode\) return jsonResponse\(request,400,\{error:'Unlock return cookie is missing/)
  const completionEffect = app.slice(
    app.indexOf("const returnUrl = new URL(window.location.href)"),
    app.indexOf("/* =======================================================\\n     SEARCH", app.indexOf("const returnUrl = new URL(window.location.href)"))
  )
  assert.match(completionEffect, /if \(!response\.ok\) \{[\s\S]*?setShortenerReturnError/)
  assert.match(completionEffect, /if \(!session\?\.access_token\) \{[\s\S]*?setShortenerReturnError/)
  assert.match(completionEffect, /catch \(error\) \{[\s\S]*?setShortenerReturnError/)
  assert.match(app, /Retry unlock/)
  assert.match(app, /window\.location\.reload\(\)/)
  assert.match(completionEffect, /if \(!response\.ok\)[\s\S]*?return[\s\S]*?clearShortenerReturnMarker\(\)/)
})


test('Pages shortener landing validates the one-time intent cookie without requiring a navigation bearer token', () => {
  const handler = readFileSync(
    resolve(process.cwd(), 'functions/_lib/shortener.js'),
    'utf8'
  )
  const landingStart = handler.indexOf("if (path.startsWith('/unlock/'))")
  const authStart = handler.indexOf("const user=await authenticateUser(request)", landingStart)
  assert.ok(landingStart >= 0 && authStart > landingStart)
  const landing = handler.slice(landingStart, authStart)
  assert.match(landing, /hj_unlock_intent/)
  assert.match(landing, /token_hash/)
  assert.doesNotMatch(landing, /authenticateUser\(request\)/)
  assert.match(handler, /if \(path==='\/api\/shortener\/complete' && request\.method==='POST'\)/)
  assert.match(handler, /const user=await authenticateUser\(request\)/)
})

test('protected-media access recognizes Google Rewarded Ads grants stored in ad_unlocks', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'functions/_lib/shortener.js'),
    'utf8'
  )
  assert.match(source, /async function activeRewardedAdUnlock\(userId,type,id,row\)/)
  const helperStart = source.indexOf('async function activeRewardedAdUnlock')
  const helperEnd = source.indexOf('async function purchaseAccess', helperStart)
  const helper = source.slice(helperStart, helperEnd)
  assert.match(helper, /\/rest\/v1\/ad_unlocks/)
  assert.match(helper, /provider:'eq\.rewarded_ad'/)
  assert.match(helper, /start_episode_number:'lte\.'\+episodeNumber/)
  assert.match(helper, /end_episode_number:'gte\.'\+episodeNumber/)
  const accessStart = source.indexOf('async function existingAccess')
  const accessEnd = source.indexOf('async function findPermanentLink', accessStart)
  const access = source.slice(accessStart, accessEnd)
  assert.match(access, /activeRewardedAdUnlock\(userId,type,id,row\)/)
  assert.match(access, /source:'rewarded_ad'/)
})

test('admin entitlement probes bypass user unlock ledger database reads', async () => {
  const { setRuntimeEnv } = await import('../../functions/_lib/runtime.js')
  const { handleAds } = await import('../../functions/_lib/ads.js')
  const { handleShortener } = await import('../../functions/_lib/shortener.js')
  const originalFetch = global.fetch
  const calls = []
  setRuntimeEnv({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  })
  global.fetch = async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify({
      id: 'admin-user',
      app_metadata: { role: 'admin' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const headers = { Authorization: 'Bearer test-admin-jwt' }
    const ads = await handleAds(new Request('https://preview.example/api/ads/entitlements', { headers }))
    const shortener = await handleShortener(new Request('https://preview.example/api/shortener/entitlements', { headers }))
    const access = await handleShortener(new Request('https://preview.example/api/shortener/access', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ contentType: 'audio', contentId: 965 }),
    }))

    assert.equal(ads.status, 200)
    assert.deepEqual(await ads.json(), { unlocks: [] })
    assert.equal(shortener.status, 200)
    assert.deepEqual(await shortener.json(), { unlocks: [] })
    assert.equal(access.status, 200)
    assert.deepEqual(await access.json(), { ok: true, source: 'admin', expiresAt: null })
    assert.equal(calls.length, 3)
    assert.ok(calls.every((url) => url.includes('/auth/v1/user')))
  } finally {
    global.fetch = originalFetch
    setRuntimeEnv({})
  }
})

test('Google Rewarded Ads configuration is explicitly limited to Google Ad Manager web rewarded units', () => {
  const panel = readFileSync(resolve(process.cwd(), 'src/AdminPanel.jsx'), 'utf8')
  const ads = readFileSync(resolve(process.cwd(), 'functions/_lib/ads.js'), 'utf8')
  const client = readFileSync(resolve(process.cwd(), 'src/lib/rewardedAds.js'), 'utf8')
  assert.match(panel, /Google Ad Manager \(Web rewarded\)/)
  assert.match(panel, /Rewarded Ad Unit Path/)
  assert.match(panel, /\/network-code\/ad-unit/)
  assert.doesNotMatch(panel, /Google AdMob|Google Ad Manager \/ AdSense/)
  assert.equal((ads.match(/Configure a Google Ad Manager web rewarded unit path/g) || []).length, 2)
  assert.equal((ads.split("!/^\\/\\d+\\/[^\\s]+$/").length - 1), 2)
  assert.match(client, /Google Ad Manager web ad unit/)
})


test('shortener completion rejects a return request when the one-time cookie is missing', async () => {
  const { setRuntimeEnv } = await import('../../functions/_lib/runtime.js')
  const { handleShortener } = await import('../../functions/_lib/shortener.js')
  const originalFetch = global.fetch
  const calls = []
  setRuntimeEnv({
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  })
  global.fetch = async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify({
      id: 'user-123',
      app_metadata: {},
      user_metadata: {},
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  try {
    const response = await handleShortener(new Request('https://preview.example/api/shortener/complete', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-user-jwt' },
    }))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /return cookie is missing/i)
    assert.equal(calls.length, 1, 'must authenticate but must not query or mutate unlock records')
    assert.ok(calls[0].includes('/auth/v1/user'))
  } finally {
    global.fetch = originalFetch
    setRuntimeEnv({})
  }
})


test('each shortener attempt creates a unique user-bound provider URL token', () => {
  const source = readFileSync(
    resolve(process.cwd(), 'functions/_lib/shortener.js'),
    'utf8'
  )
  const start = source.slice(
    source.indexOf("if (path==='/api/shortener/start'"),
    source.indexOf("if (path==='/api/shortener/access'")
  )
  assert.match(start, /const rawToken=randomToken\(\)/)
  assert.match(start, /destinationPath='\/unlock\/'\+type\+'\/'\+id\+'\?key='/)
  assert.match(start, /createShortLinkWithFallback\(destinationUrl,order\)/)
  assert.match(start, /createIntent\(user,type,id,link\.provider,destinationPath,returnPath,rawToken\)/)
  const landing = source.slice(
    source.indexOf("if (path.startsWith('/unlock/'))"),
    source.indexOf("const user=await authenticateUser(request)")
  )
  assert.match(landing, /landingUrl\.searchParams\.get\('key'\)/)
  assert.match(landing, /token_hash/)
})
