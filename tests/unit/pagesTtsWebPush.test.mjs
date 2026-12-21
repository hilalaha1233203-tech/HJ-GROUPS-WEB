import test from 'node:test'
import assert from 'node:assert/strict'
import { onRequest } from '../../functions/[[path]].js'

const json = (value) => JSON.stringify(value)
const request = (path, init = {}) => new Request('https://hj-preview.test' + path, init)
const run = (path, env = {}, init = {}) => onRequest({ request: request(path, init), env: { SUPABASE_URL: 'https://supabase.test', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', ...env } })
function withUserAuth(handler) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const target = String(url?.url || url || '')
    if (target.includes('/auth/v1/user')) {
      const headers = new Headers(init?.headers || {})
      assert.equal(headers.get('apikey'), 'sb_publishable_test')
      assert.equal(headers.get('authorization'), 'Bearer test-user-token')
      return new Response(json({ id: '00000000-0000-4000-8000-000000000099', app_metadata: {} }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    return handler(url, init)
  }
  return () => { globalThis.fetch = originalFetch }
}
const ttsRequest = (text = 'வணக்கம் HJ GROUPS') => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-user-token' },
  body: json({ text, language_code: 'ta-IN', speaker: 'ratan' }),
})
function fakeBucket() {
  const values = new Map()
  let version = 0
  const makeObject = (key, bytes, metadata = {}) => ({
    key,
    size: bytes.byteLength,
    etag: metadata.etag || 'test-etag-' + (++version),
    body: new Response(bytes.slice()).body,
    arrayBuffer: async () => bytes.slice().buffer,
    text: async () => new TextDecoder().decode(bytes),
    customMetadata: metadata.customMetadata || {},
  })
  return {
    values,
    async get(key, options = {}) {
      const saved = values.get(key)
      if (!saved) return null
      const bytes = options.range
        ? saved.bytes.slice(options.range.offset, options.range.offset + options.range.length)
        : saved.bytes
      return makeObject(key, bytes, saved)
    },
    async put(key, value, options = {}) {
      const bytes = typeof value === 'string'
        ? new TextEncoder().encode(value)
        : new Uint8Array(value).slice()
      const existing = values.get(key)
      if (options.onlyIf?.etagMatches && existing?.etag !== options.onlyIf.etagMatches) return null
      if (options.onlyIf?.etagDoesNotMatch === '*' && existing) return null
      const etag = 'test-etag-' + (++version)
      values.set(key, { bytes, etag, customMetadata: options.customMetadata || {}, httpMetadata: options.httpMetadata || {} })
      this.lastPut = { key, options }
      return { etag }
    },
  }
}

test('Pages health requires an official TTS provider and the R2 cache binding', async () => {
  const unavailable = await run('/health')
  const empty = await unavailable.json()
  assert.equal(empty.ttsConfigured, false)
  assert.equal(empty.ttsProviders.sarvam.configured, false)
  assert.equal(empty.ttsProviders.edge.enabled, false)
  assert.equal(empty.ttsProviders.legacyBackend.configured, false)

  const configured = await run('/health', {
    SARVAM_API_KEY: 'test-only-sarvam-key',
    MEDIA_CACHE: fakeBucket(),
  })
  const ready = await configured.json()
  assert.equal(ready.ttsConfigured, true)
  assert.equal(ready.ttsProviders.sarvam.configured, true)
  assert.equal(ready.ttsProviders.edge.enabled, false)
  assert.equal(JSON.stringify(ready).includes('test-only-sarvam-key'), false)
})

test('TTS rejects over-limit text and oversized request bodies before provider access', async () => {
  let fetchCalls = 0
  const restoreFetch = withUserAuth(async () => { fetchCalls += 1; throw new Error('Unexpected provider request') })
  try {
    const overText = await run('/api/tts', {
      SARVAM_API_KEY: 'test-only-sarvam-key',
      MEDIA_CACHE: fakeBucket(),
    }, ttsRequest('x'.repeat(3501)))
    assert.equal(overText.status, 413)
    const overBody = await run('/api/tts', {}, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-user-token' },
      body: json({ text: 'x'.repeat(33000) }),
    })
    assert.equal(overBody.status, 413)
    assert.equal(fetchCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('Edge TTS remains disabled even if the legacy backend URL is present', async () => {
  let fetchCalls = 0
  const restoreFetch = withUserAuth(async () => { fetchCalls += 1; throw new Error('Unexpected provider request') })
  try {
    const response = await run('/api/edge-tts', { HJ_WEB_BACKEND_URL: 'https://legacy.test' }, ttsRequest())
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, 'EDGE_TTS_DISABLED')
    assert.equal(fetchCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('Sarvam TTS requires its provider key and refuses uncached provider calls without R2', async () => {
  const restoreNoKeyFetch = withUserAuth(async () => { throw new Error('Provider must not be called without a key') })
  const noKey = await run('/api/tts', { MEDIA_CACHE: fakeBucket() }, ttsRequest())
  restoreNoKeyFetch()
  assert.equal(noKey.status, 503)
  assert.equal((await noKey.json()).code, 'TTS_PROVIDER_NOT_CONFIGURED')

  let fetchCalls = 0
  const restoreFetch = withUserAuth(async () => { fetchCalls += 1; throw new Error('Provider must not be called without R2') })
  try {
    const noCache = await run('/api/tts', { SARVAM_API_KEY: 'test-only-sarvam-key' }, ttsRequest())
    assert.equal(noCache.status, 503)
    assert.equal((await noCache.json()).code, 'TTS_CACHE_NOT_CONFIGURED')
    assert.equal(fetchCalls, 0)
  } finally {
    restoreFetch()
  }
})

test('Sarvam TTS caches generated audio in R2 and serves repeat requests from cache', async () => {
  const bucket = fakeBucket()
  let providerCalls = 0
  let calledUrl = ''
  let calledHeaders
  let calledBody
  const restoreFetch = withUserAuth(async (url, init) => {
    providerCalls += 1
    calledUrl = String(url)
    calledHeaders = new Headers(init.headers)
    calledBody = JSON.parse(init.body)
    return new Response(new Uint8Array([0x49, 0x44, 0x33, 1]), {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    })
  })
  try {
    const env = { SARVAM_API_KEY: 'test-only-sarvam-key', MEDIA_CACHE: bucket }
    const first = await run('/api/tts', env, ttsRequest())
    assert.equal(first.status, 200)
    assert.equal(first.headers.get('X-TTS-Cache'), 'MISS')
    assert.equal(first.headers.get('X-TTS-Provider'), 'sarvam')
    assert.equal((await first.arrayBuffer()).byteLength, 4)
    assert.equal(calledUrl, 'https://api.sarvam.ai/text-to-speech/stream')
    assert.equal(calledHeaders.get('api-subscription-key'), 'test-only-sarvam-key')
    assert.equal(calledBody.model, 'bulbul:v3')
    assert.equal(calledBody.speaker, 'ratan')
    assert.equal(calledBody.temperature, 0.6)
    assert.equal(calledBody.target_language_code, 'ta-IN')
    assert.equal(calledBody.output_audio_codec, 'mp3')
    assert.equal(bucket.values.size, 2)
    assert.equal(bucket.lastPut.options.httpMetadata.contentType, 'audio/mpeg')

    const second = await run('/api/tts', env, ttsRequest())
    assert.equal(second.status, 200)
    assert.equal(second.headers.get('X-TTS-Cache'), 'HIT')
    assert.equal((await second.arrayBuffer()).byteLength, 4)
    assert.equal(providerCalls, 1)
  } finally {
    restoreFetch()
  }
})

test('Sarvam TTS returns unavailable if the R2 cache write fails', async () => {
  const restoreFetch = withUserAuth(async () => new Response(new Uint8Array([0x49, 0x44, 0x33, 1]), { status: 200 }))
  const bucket = {
    async get() { return null },
    async put(key) {
      if (String(key).startsWith('tts/')) throw new Error('R2 unavailable')
      return { etag: 'usage-etag' }
    },
  }
  try {
    const response = await run('/api/tts', {
      SARVAM_API_KEY: 'test-only-sarvam-key',
      MEDIA_CACHE: bucket,
    }, ttsRequest())
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, 'TTS_CACHE_WRITE_FAILED')
  } finally {
    restoreFetch()
  }
})

test('Web Push subscription storage route authenticates and writes subscription plus preferences', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const target = new URL(String(url))
    calls.push({ url: target.toString(), method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null })
    if (target.pathname === '/auth/v1/user') {
      return new Response(json({ id: '00000000-0000-4000-8000-000000000001', app_metadata: {} }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    if (target.pathname === '/rest/v1/web_push_subscriptions' || target.pathname === '/rest/v1/web_push_preferences') {
      return new Response(null, { status: 201 })
    }
    throw new Error('Unexpected test URL: ' + target.pathname)
  }
  try {
    const response = await run('/api/push/subscribe', {
      WEB_PUSH_VAPID_PUBLIC_KEY: 'test-only-vapid-public-key',
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'test-only-service-role-key',
    }, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer test-user-token',
        'User-Agent': 'HJ test agent',
      },
      body: json({
        subscription: {
          endpoint: 'https://push.example.test/subscription/abc123456789',
          keys: { p256dh: 'test-p256dh', auth: 'test-auth' },
        },
        preferences: { new_episodes: true, new_stories: false },
      }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true })
    assert.deepEqual(calls.map((call) => call.url.split('/').slice(-1)[0]), [
      'user', 'web_push_subscriptions', 'web_push_preferences',
    ])
    assert.equal(calls[1].body.user_id, '00000000-0000-4000-8000-000000000001')
    assert.equal(calls[1].body.subscription.keys.p256dh, 'test-p256dh')
    assert.equal(calls[2].body.new_stories, false)
    assert.equal(calls[2].body.announcements, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('admin Web Push delivery remains explicitly pending', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/auth/v1/user')) {
      return new Response(json({ id: '00000000-0000-4000-8000-000000000002', app_metadata: { role: 'admin' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      })
    }
    throw new Error('Unexpected test URL')
  }
  try {
    const response = await run('/api/admin/notifications/send', {
      SUPABASE_URL: 'https://supabase.test',
      SUPABASE_SERVICE_ROLE_KEY: 'test-only-service-role-key',
    }, {
      method: 'POST',
      headers: { Authorization: 'Bearer test-admin-token', 'Content-Type': 'application/json' },
      body: '{}',
    })
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, 'WEB_PUSH_SEND_NOT_MIGRATED')
  } finally {
    globalThis.fetch = originalFetch
  }
})
