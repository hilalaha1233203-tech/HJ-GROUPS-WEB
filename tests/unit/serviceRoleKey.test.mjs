import test from 'node:test'
import assert from 'node:assert/strict'
import { serviceRoleKey, setRuntimeEnv } from '../../functions/_lib/runtime.js'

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

test.after(() => setRuntimeEnv({}))
