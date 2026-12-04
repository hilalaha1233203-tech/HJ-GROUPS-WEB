import test from 'node:test'
import assert from 'node:assert/strict'
import { onRequestPost } from '../../functions/api/admin/covers/upload.js'

function webpBytes() {
  return new Uint8Array([0x52,0x49,0x46,0x46,0x04,0,0,0,0x57,0x45,0x42,0x50])
}
function uploadRequest({ oversized = false } = {}) {
  const form = new FormData()
  form.append('thumbnail', new Blob([webpBytes()], { type: 'image/webp' }), 'thumb.webp')
  form.append('large', new Blob([webpBytes()], { type: 'image/webp' }), 'large.webp')
  form.append('width', '800')
  form.append('height', '1200')
  const headers = new Headers({ Authorization: 'Bearer admin-test-token' })
  if (oversized) headers.set('Content-Length', String(3 * 1024 * 1024))
  return new Request('https://hj-preview.test/api/admin/covers/upload', {
    method: 'POST',
    headers,
    body: form,
  })
}
function fakeBucket() {
  const objects = new Map()
  return {
    objects,
    async put(key, value, options) {
      objects.set(key, { value: new Uint8Array(value), options })
    },
  }
}

test('cover upload rejects unauthenticated requests before writing to R2', async () => {
  const bucket = fakeBucket()
  const request = new Request('https://hj-preview.test/api/admin/covers/upload', { method: 'POST', body: new FormData() })
  const response = await onRequestPost({ request, env: { COVERS_BUCKET: bucket } })
  assert.equal(response.status, 401)
  assert.equal(bucket.objects.size, 0)
})

test('cover upload rejects oversized multipart requests before parsing or R2 writes', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: '00000000-0000-4000-8000-000000000001',
    app_metadata: { role: 'admin' },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const bucket = fakeBucket()
  try {
    const response = await onRequestPost({
      request: uploadRequest({ oversized: true }),
      env: {
        SUPABASE_URL: 'https://supabase.test',
        SUPABASE_PUBLISHABLE_KEY: 'test-public-key',
        COVERS_BUCKET: bucket,
      },
    })
    assert.equal(response.status, 413)
    assert.equal((await response.json()).code, 'COVER_REQUEST_TOO_LARGE')
    assert.equal(bucket.objects.size, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('authenticated bounded WebP cover upload stores both immutable variants', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({
    id: '00000000-0000-4000-8000-000000000001',
    app_metadata: { role: 'admin' },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  const bucket = fakeBucket()
  try {
    const response = await onRequestPost({
      request: uploadRequest(),
      env: {
        SUPABASE_URL: 'https://supabase.test',
        SUPABASE_PUBLISHABLE_KEY: 'test-public-key',
        COVERS_BUCKET: bucket,
        CF_PAGES_BRANCH: 'preview-test',
      },
    })
    assert.equal(response.status, 201)
    const payload = await response.json()
    assert.match(payload.url, /^\/api\/covers\/preview-[a-f0-9]{64}-800\.webp$/)
    assert.equal(bucket.objects.size, 2)
    for (const object of bucket.objects.values()) {
      assert.equal(object.options.httpMetadata.contentType, 'image/webp')
      assert.equal(object.options.httpMetadata.cacheControl, 'public, max-age=31536000, immutable')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})
