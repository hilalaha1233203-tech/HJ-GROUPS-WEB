import test from 'node:test'
import assert from 'node:assert/strict'
import { onRequestGet } from '../../functions/api/public-catalog.js'

function makeCache() {
  const values = new Map()
  return {
    values,
    async match(request) {
      return values.get(request.url)?.clone() || null
    },
    async put(request, response) {
      values.set(request.url, response.clone())
    },
  }
}

function makeBucket(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    async get(key) {
      const value = values.get(key)
      return value == null ? null : { text: async () => String(value) }
    },
    async put(key, value) {
      values.set(key, String(value))
      return { etag: 'test-etag' }
    },
  }
}

function context(host, env) {
  const pending = []
  return {
    request: new Request('https://' + host + '/api/public-catalog'),
    env,
    pending,
    waitUntil(promise) { pending.push(promise) },
  }
}

const emptyCatalog = {
  ok: true,
  catalogVersion: 3,
  stories: [],
  episodes: [],
  books: [],
  videoStories: [],
  videoEpisodes: [],
}

test('public catalog stores the latest successful snapshot in shared R2 cache', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  const cache = makeCache()
  const bucket = makeBucket()
  let fetchCalls = 0
  globalThis.caches = { default: cache }
  globalThis.fetch = async () => {
    fetchCalls += 1
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const ctx = context('catalog-success.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
      MEDIA_CACHE: bucket,
    })
    const response = await onRequestGet(ctx)
    await Promise.all(ctx.pending)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-HJ-Public-Catalog-Cache'), 'MISS')
    assert.equal(fetchCalls, 5)
    assert.equal(bucket.values.has('streaming-cache/public-catalog-v2.json'), true)
    assert.deepEqual(JSON.parse(bucket.values.get('streaming-cache/public-catalog-v2.json')), emptyCatalog)
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})

test('public catalog serves a bounded stale R2 snapshot when Supabase is unavailable', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  globalThis.caches = { default: makeCache() }
  globalThis.fetch = async () => new Response('{"message":"quota unavailable"}', {
    status: 402,
    headers: { 'Content-Type': 'application/json' },
  })
  try {
    const bucket = makeBucket({ 'streaming-cache/public-catalog-v2.json': JSON.stringify(emptyCatalog) })
    const ctx = context('catalog-stale.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
      MEDIA_CACHE: bucket,
    })
    const response = await onRequestGet(ctx)
    await Promise.all(ctx.pending)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-HJ-Public-Catalog-Cache'), 'STALE')
    assert.equal(response.headers.get('X-HJ-Public-Catalog-Stale'), 'true')
    assert.equal(response.headers.get('Cache-Control'), 'public, max-age=60, s-maxage=60')
    assert.deepEqual(await response.json(), emptyCatalog)
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})

test('public catalog still fails closed when Supabase and the R2 backup are unavailable', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  globalThis.caches = { default: makeCache() }
  globalThis.fetch = async () => new Response('quota unavailable', { status: 402 })
  try {
    const ctx = context('catalog-empty.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
      MEDIA_CACHE: makeBucket(),
    })
    const response = await onRequestGet(ctx)
    assert.equal(response.status, 503)
    assert.equal((await response.json()).error, 'PUBLIC_CATALOG_UNAVAILABLE')
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})

test('public catalog story projection matches the deployed stories table schema', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  globalThis.caches = { default: makeCache() }
  const requests = []
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url))
    requests.push(parsed)
    const selected = parsed.searchParams.get('select')?.split(',') || []
    if (parsed.pathname.endsWith('/stories') && selected.some((column) => ['cover_file_id', 'access_type'].includes(column))) {
      return new Response(JSON.stringify({
        code: '42703',
        message: 'column does not exist',
      }), { status: 400, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const ctx = context('catalog-schema.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
    })
    const response = await onRequestGet(ctx)
    assert.equal(response.status, 200)
    const storyRequest = requests.find((request) => request.pathname.endsWith('/stories'))
    assert.ok(storyRequest, 'stories table should be queried')
    const selected = storyRequest.searchParams.get('select').split(',')
    assert.equal(selected.includes('cover_file_id'), false)
    assert.equal(selected.includes('access_type'), false)
    assert.equal(selected.includes('cover_url'), true)
    assert.equal(selected.includes('cover_path'), true)
    assert.equal(selected.includes('status'), true)
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})


test('public catalog projects immutable Telegram source peer IDs for audio and video episodes', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  globalThis.caches = { default: makeCache() }
  const requests = []
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url))
    requests.push(parsed)
    const body = parsed.pathname.endsWith('/books')
      ? JSON.stringify([{ id: 1, volumes: [{
        telegramMessageId: 1,
        telegramSourcePeerId: '-100123456',
        telegramSourceAccessHash: 'private-hash-value',
        telegramSourceDocumentId: 'private-document-id',
        telegramSourceFileSize: 123456,
        telegramSourceMimeType: 'audio/mpeg',
        telegramSourceFileName: 'track.mp3',
      }] }])
      : '[]'
    return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const ctx = context('catalog-peer-mapping.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
    })
    const response = await onRequestGet(ctx)
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(JSON.stringify(payload).includes('private-hash-value'), false)
    const audio = requests.find((request) => request.pathname.endsWith('/episodes'))
    const video = requests.find((request) => request.pathname.endsWith('/video_episodes'))
    const books = requests.find((request) => request.pathname.endsWith('/books'))
    assert.ok(books)
    assert.equal(books.searchParams.get('select').split(',').includes('telegram_source_access_hash'), false)
    assert.ok(audio)
    assert.ok(video)
    assert.equal(audio.searchParams.get('select').split(',').includes('telegram_source_peer_id'), true)
    assert.equal(video.searchParams.get('select').split(',').includes('telegram_source_peer_id'), true)
    assert.equal(audio.searchParams.get('select').split(',').includes('telegram_source_access_hash'), false)
    assert.equal(video.searchParams.get('select').split(',').includes('telegram_source_access_hash'), false)
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})

test('fresh public-catalog refresh bypasses and replaces the canonical edge cache', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  const cache = makeCache()
  const oldCatalog = { ...emptyCatalog, stories: [{ id: 1, title: 'stale' }] }
  await cache.put(new Request('https://catalog-fresh.test/api/public-catalog?catalog_version=3'), new Response(JSON.stringify(oldCatalog)))
  let fetchCalls = 0
  globalThis.caches = { default: cache }
  globalThis.fetch = async () => {
    fetchCalls += 1
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const ctx = context('catalog-fresh.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
    })
    ctx.request = new Request('https://catalog-fresh.test/api/public-catalog?refresh=after-admin-write')
    const response = await onRequestGet(ctx)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('X-HJ-Public-Catalog-Cache'), 'MISS')
    assert.equal(fetchCalls, 5)
    const canonical = await cache.match(new Request('https://catalog-fresh.test/api/public-catalog?catalog_version=3'))
    assert.ok(canonical)
    assert.deepEqual(await canonical.json(), emptyCatalog)
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})


test('public catalog paginates tables beyond Supabase default 1000-row limit', async () => {
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches
  globalThis.caches = { default: makeCache() }
  const requests = []
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url))
    requests.push(parsed)
    if (parsed.pathname.endsWith('/episodes')) {
      const offset = Number(parsed.searchParams.get('offset') || 0)
      const limit = Number(parsed.searchParams.get('limit') || 0)
      const count = offset === 0 ? limit : 50
      return new Response(JSON.stringify(Array.from({ length: count }, (_, index) => ({
        id: offset + index + 1,
        story_id: 3,
        number: offset + index + 1,
        access_type: ['premium', 'vip', 'ads'],
      }))), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const ctx = context('catalog-pagination.test', {
      VITE_SUPABASE_URL: 'https://supabase.test',
      VITE_HJ_CLIENT_KEY: 'sb_publishable_test',
    })
    const response = await onRequestGet(ctx)
    assert.equal(response.status, 200)
    const payload = await response.json()
    assert.equal(payload.episodes.length, 1050)
    assert.equal(payload.episodes[0].id, 1)
    assert.equal(payload.episodes[1049].id, 1050)
    const episodeRequests = requests.filter((request) => request.pathname.endsWith('/episodes'))
    assert.equal(episodeRequests.length, 2)
    assert.equal(episodeRequests[0].searchParams.get('limit'), '1000')
    assert.equal(episodeRequests[0].searchParams.get('offset'), '0')
    assert.equal(episodeRequests[1].searchParams.get('offset'), '1000')
    assert.deepEqual(payload.episodes[1049].access_type, ['premium', 'vip', 'ads'])
  } finally {
    globalThis.fetch = originalFetch
    if (originalCaches === undefined) delete globalThis.caches
    else globalThis.caches = originalCaches
  }
})
