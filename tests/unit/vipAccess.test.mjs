import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { accessLabel, canAccess } from '../../src/lib/accessControl.js'

const vipItem = { accessType: 'vip', available: true }
const premiumItem = { accessType: 'premium', available: true }
const freeItem = { accessType: 'free', available: true }

test('user VIP grants are authoritative for VIP/Premium content', () => {
  assert.equal(canAccess(vipItem, { loggedIn: true, hasVipAccess: true }), true)
  assert.equal(canAccess(premiumItem, { loggedIn: true, hasVipAccess: true }), true)
  assert.equal(canAccess(vipItem, { loggedIn: false, hasVipAccess: true }), true)
  assert.equal(canAccess(vipItem, { loggedIn: true, hasVipAccess: false, purchasedStoryIds: new Set() }), false)
  assert.equal(canAccess(freeItem, { loggedIn: false, hasVipAccess: false }), true)
  assert.equal(accessLabel(vipItem, { hasVipAccess: true }), '⭐ VIP Access')
})

test('VIP access invariant survives 10,000 repeated access-control checks', () => {
  for (let i = 0; i < 10_000; i += 1) {
    assert.equal(canAccess(vipItem, { loggedIn: false, hasVipAccess: true }), true)
    assert.equal(canAccess(premiumItem, { loggedIn: true, hasVipAccess: true }), true)
    assert.equal(canAccess(vipItem, { loggedIn: true, hasVipAccess: false, purchasedStoryIds: new Set() }), false)
  }
})

test('VIP implementation keeps the server boundary and admin UI hooks', () => {
  const access = readFileSync('src/lib/accessControl.js', 'utf8')
  const app = readFileSync('src/App.jsx', 'utf8')
  const admin = readFileSync('src/AdminPanel.jsx', 'utf8')
  const server = readFileSync('server/shortenerUnlock.mjs', 'utf8')
  const vipServer = readFileSync('server/vipAccess.mjs', 'utf8')
  const migration = readFileSync('supabase/migrations/20261004030000_user_vip_grants.sql', 'utf8')

  assert.match(access, /hasVipAccess/)
  assert.match(app, /\/api\/vip-access/)
  assert.match(admin, /\/api\/admin\/vip-access/)
  assert.match(server, /hasActiveVipGrant\(user\.id\)/)
  assert.match(vipServer, /isHjAdminUser/)
  assert.match(vipServer, /user_vip_grants/)
  assert.match(migration, /enable row level security/i)
  assert.match(migration, /user_vip_grants_admin_select/)
  assert.match(migration, /public\.is_hj_admin\(\)/)
})


import { parseEpisodeNumberInput } from '../../src/lib/episodeRangeInput.js'

test('temporary episode input expands inclusive ranges above episode 200', () => {
  const parsed = parseEpisodeNumberInput('1101-1110')
  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.numbers, [1101, 1102, 1103, 1104, 1105, 1106, 1107, 1108, 1109, 1110])
})

test('temporary episode input combines comma-separated numbers and ranges', () => {
  const parsed = parseEpisodeNumberInput('1, 5, 1101-1103, 5')
  assert.equal(parsed.error, null)
  assert.deepEqual(parsed.numbers, [1, 5, 1101, 1102, 1103])
})

test('temporary episode input rejects malformed, descending, and over-200 selections', () => {
  assert.ok(parseEpisodeNumberInput('1101-').error)
  assert.ok(parseEpisodeNumberInput('1110-1101').error)
  assert.ok(parseEpisodeNumberInput('1-201').error)
  assert.ok(parseEpisodeNumberInput('').error)
})


import { getVipAccessCountdown, getVipExpiryTimerDelay, MAX_VIP_EXPIRY_TIMER_DELAY_MS } from '../../src/lib/vipGrantCountdown.js'

test('VIP player countdown reports lifetime global grants', () => {
  assert.deepEqual(getVipAccessCountdown({ hasVipAccess: true }), { kind: 'lifetime', expiresAt: null })
})

test('VIP player countdown uses the global grant expiry', () => {
  const result = getVipAccessCountdown({ hasVipAccess: true, vipAccessExpiresAt: '2026-12-27T12:00:00.000Z', nowMs: Date.parse('2026-12-27T11:00:00.000Z') })
  assert.deepEqual(result, { kind: 'timed', expiresAt: Date.parse('2026-12-27T12:00:00.000Z') })
})

test('VIP player countdown reports lifetime for matching content-specific grants', () => {
  const nowMs = Date.parse('2026-12-27T11:00:00.000Z')
  const grants = [
    { scope_type: 'range', content_type: 'audio', story_id: 42, episode_start_number: 1101, episode_end_number: 1110, starts_at: '2026-12-27T10:00:00.000Z', expires_at: null },
    { scope_type: 'story', content_type: 'audio', story_id: 99, starts_at: '2026-12-27T10:00:00.000Z', expires_at: null },
  ]
  assert.deepEqual(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1105, nowMs }), { kind: 'lifetime', expiresAt: null })
  assert.equal(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1001, nowMs }), null)
})

test('VIP player countdown matches episode-range grants for the active episode', () => {
  const grants = [{ scope_type: 'range', content_type: 'audio', story_id: 42, episode_start_number: 1101, episode_end_number: 1110, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T14:00:00.000Z' }]
  const result = getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1105, nowMs: Date.parse('2026-12-27T11:00:00.000Z') })
  assert.deepEqual(result, { kind: 'timed', expiresAt: Date.parse('2026-12-27T14:00:00.000Z') })
})

test('VIP player countdown ignores unrelated, revoked, and expired grants', () => {
  const grants = [
    { scope_type: 'range', content_type: 'audio', story_id: 42, episode_start_number: 1101, episode_end_number: 1110, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T14:00:00.000Z', revoked_at: '2026-12-27T10:30:00.000Z' },
    { scope_type: 'story', content_type: 'audio', story_id: 99, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T14:00:00.000Z' }
  ]
  assert.equal(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1105, nowMs: Date.parse('2026-12-27T11:00:00.000Z') }), null)
})


test('VIP expiry timers cap long grants to the browser-safe 32-bit delay', () => {
  const now = Date.parse('2026-12-27T00:00:00.000Z')
  const fortyDays = now + 40 * 24 * 60 * 60 * 1000
  assert.equal(getVipExpiryTimerDelay(fortyDays, now), MAX_VIP_EXPIRY_TIMER_DELAY_MS)
  assert.equal(getVipExpiryTimerDelay(now + 5000, now), 5000)
  assert.equal(getVipExpiryTimerDelay(now - 1, now), 0)
  assert.equal(getVipExpiryTimerDelay('not-a-date', now), null)
})


test('VIP player countdown matches story, content-type, all-content, and exact-episode grants', () => {
  const nowMs = Date.parse('2026-12-27T11:00:00.000Z')
  const grants = [
    { scope_type: 'story', content_type: 'book', story_id: 7, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T14:00:00.000Z' },
    { scope_type: 'type', content_type: 'video', starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T15:00:00.000Z' },
    { scope_type: 'all', starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T16:00:00.000Z' },
    { scope_type: 'episodes', content_type: 'audio', story_id: 42, episode_numbers: [1001, 1002], starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T17:00:00.000Z' },
  ]

  assert.deepEqual(getVipAccessCountdown({ contentGrants: grants, contentType: 'book', storyId: 7, episodeNumber: 1, nowMs }), { kind: 'timed', expiresAt: Date.parse('2026-12-27T16:00:00.000Z') })
  assert.deepEqual(getVipAccessCountdown({ contentGrants: grants, contentType: 'video', storyId: 9, episodeNumber: 1, nowMs }), { kind: 'timed', expiresAt: Date.parse('2026-12-27T16:00:00.000Z') })
  assert.deepEqual(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1002, nowMs }), { kind: 'timed', expiresAt: Date.parse('2026-12-27T17:00:00.000Z') })
})

test('VIP player countdown selects the latest expiry among overlapping active grants', () => {
  const nowMs = Date.parse('2026-12-27T11:00:00.000Z')
  const grants = [
    { scope_type: 'story', content_type: 'audio', story_id: 42, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T13:00:00.000Z' },
    { scope_type: 'range', content_type: 'audio', story_id: 42, episode_start_number: 1000, episode_end_number: 1010, starts_at: '2026-12-27T10:00:00.000Z', expires_at: '2026-12-27T15:00:00.000Z' },
  ]
  assert.deepEqual(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1005, nowMs }), { kind: 'timed', expiresAt: Date.parse('2026-12-27T15:00:00.000Z') })
})

test('VIP player countdown ignores grants that have not started yet', () => {
  const grants = [{ scope_type: 'all', starts_at: '2026-12-27T12:00:00.000Z', expires_at: '2026-12-27T16:00:00.000Z' }]
  assert.equal(getVipAccessCountdown({ contentGrants: grants, contentType: 'audio', storyId: 42, episodeNumber: 1, nowMs: Date.parse('2026-12-27T11:00:00.000Z') }), null)
})
