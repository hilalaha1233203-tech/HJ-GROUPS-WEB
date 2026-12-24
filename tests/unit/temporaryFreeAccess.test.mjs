import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { canAccess } from '../../src/lib/accessControl.js'

test('temporary all-content grant bypasses premium and ad gates only for the signed-in user', () => {
  const options = { loggedIn: true, hasAllContentFreeAccess: true }
  assert.equal(canAccess({ accessType: 'premium', available: true }, options), true)
  assert.equal(canAccess({ accessType: 'ads', available: true }, options), true)
  assert.equal(canAccess({ accessType: ['premium', 'ads'], available: true }, options), true)
  assert.equal(canAccess({ accessType: 'premium', available: false }, options), false)
  assert.equal(canAccess({ accessType: 'premium', available: true }, { ...options, loggedIn: false }), false)
})

test('temporary story grant unlocks every protected item in only the selected story', () => {
  const grants = new Set(['41'])
  assert.equal(canAccess({ id: 9001, story_id: 41, accessType: 'premium' }, {
    loggedIn: true, temporaryFreeAccessIds: grants,
  }), true)
  assert.equal(canAccess({ id: 9002, story_id: 42, accessType: 'premium' }, {
    loggedIn: true, temporaryFreeAccessIds: grants,
  }), false)
})

test('temporary grants normalize catalog-prefixed Telegram story ids', () => {
  assert.equal(canAccess({ id: 7001, story_id: 'tg-story-41', number: 8, accessType: 'premium' }, {
    loggedIn: true, temporaryFreeAccessIds: new Set(['41']),
  }), true)
  assert.equal(canAccess({ id: 7001, story_id: 'tg-story-41', number: 8, accessType: 'ads' }, {
    loggedIn: true, temporaryFreeAccessIds: new Set(['41:episode:8']),
  }), true)
})

test('temporary episode grant unlocks only the selected episode numbers within its story', () => {
  const grants = new Set(['41:episode:5', '41:episode:12'])
  const options = { loggedIn: true, temporaryFreeAccessIds: grants }
  assert.equal(canAccess({ id: 9005, story_id: 41, number: 5, accessType: 'ads' }, options), true)
  assert.equal(canAccess({ id: 9012, story_id: 41, number: 12, accessType: 'premium' }, options), true)
  assert.equal(canAccess({ id: 9006, story_id: 41, number: 6, accessType: 'premium' }, options), false)
  assert.equal(canAccess({ id: 9005, story_id: 42, number: 5, accessType: 'premium' }, options), false)
})

test('temporary free grants are server-enforced and stored behind admin-only RLS', () => {
  const app = readFileSync('src/App.jsx', 'utf8')
  const access = readFileSync('functions/_lib/shortener.js', 'utf8')
  const admin = readFileSync('functions/_lib/vip.js', 'utf8')
  const migration = readFileSync('supabase/migrations/20261224130000_user_temporary_content_access_grants.sql', 'utf8')
  assert.match(app, /\/api\/vip-access/)
  assert.match(access, /activeContentAccessGrant/)
  assert.match(access, /user_content_access_grants/)
  assert.match(admin, /action === 'grant_content'/)
  assert.match(admin, /action === 'revoke_content'/)
  assert.match(migration, /enable row level security/i)
  assert.match(migration, /public\.is_hj_admin\(\)/)
  assert.match(migration, /expires_at > starts_at/)
})
