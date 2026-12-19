import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceRoleKey, setRuntimeEnv, supabaseRequest, supabaseServerFetch } from '../../functions/_lib/runtime.js'

test('serviceRoleKey accepts the Pages SUPABASE_SECRET_KEY alias', () => {
  setRuntimeEnv({ SUPABASE_SECRET_KEY: 'sb_secret_test_value' })
  assert.equal(serviceRoleKey(), 'sb_secret_test_value')
})

test('serviceRoleKey prefers SUPABASE_SERVICE_ROLE_KEY when both names exist', () => {
  setRuntimeEnv({
    SUPABASE_SERVICE_ROLE_KEY: 'service_role_primary',
    SUPABASE_SECRET_KEY: 'sb_secret_fallback',
  })
  assert.equal(serviceRoleKey(), 'service_role_primary')
})

test('serviceRoleKey returns an empty string when no server key is configured', () => {
  setRuntimeEnv({ SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_public_value' })
  assert.equal(serviceRoleKey(), '')
})

test('Supabase server requests use SUPABASE_SECRET_KEY only as the API key', async () => {
  const originalFetch = globalThis.fetch
  let requestUrl = ''
  let requestHeaders
  globalThis.fetch = async (url, init) => {
    requestUrl = String(url)
    requestHeaders = new Headers(init?.headers)
    return new Response('[]', { status: 200 })
  }
  try {
    setRuntimeEnv({
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SECRET_KEY: 'sb_secret_test_value',
    })
    const response = await supabaseRequest('/rest/v1/app_settings')
    assert.equal(response.status, 200)
    assert.equal(requestUrl, 'https://example.supabase.co/rest/v1/app_settings')
    assert.equal(requestHeaders.get('apikey'), 'sb_secret_test_value')
    assert.equal(requestHeaders.get('authorization'), null)
  } finally {
    globalThis.fetch = originalFetch
    setRuntimeEnv({})
  }
})

test.after(() => setRuntimeEnv({}))

test('server fetch removes only the secret-key bearer and preserves a user JWT', async () => {
  const originalFetch = globalThis.fetch
  const seen = []
  globalThis.fetch = async (_input, init) => {
    seen.push(new Headers(init?.headers))
    return new Response('{}', { status: 200 })
  }
  try {
    const serverFetch = supabaseServerFetch('sb_secret_server_key')
    await serverFetch('https://example.supabase.co/rest/v1/episodes', {
      headers: { Authorization: 'Bearer sb_secret_server_key' },
    })
    await serverFetch('https://example.supabase.co/auth/v1/user', {
      headers: { Authorization: 'Bearer user.jwt.token' },
    })
    assert.equal(seen[0].get('apikey'), 'sb_secret_server_key')
    assert.equal(seen[0].get('authorization'), null)
    assert.equal(seen[1].get('authorization'), 'Bearer user.jwt.token')
  } finally {
    globalThis.fetch = originalFetch
  }
})
