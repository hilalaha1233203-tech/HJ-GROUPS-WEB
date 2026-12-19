import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceRoleKey, setRuntimeEnv, supabaseRequest } from '../../functions/_lib/runtime.js'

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

test('Supabase server requests use SUPABASE_SECRET_KEY for both API and bearer auth', async () => {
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
    assert.equal(requestHeaders.get('authorization'), 'Bearer sb_secret_test_value')
  } finally {
    globalThis.fetch = originalFetch
    setRuntimeEnv({})
  }
})

test.after(() => setRuntimeEnv({}))
