import test from 'node:test'
import assert from 'node:assert/strict'
import { formatUnlockTimeRemaining, getActiveUnlockExpiry } from '../../src/lib/unlockCountdown.js'

test('formats a server expiry as a live HH:MM:SS countdown', () => {
  const now = 1_800_000_000_000
  assert.equal(formatUnlockTimeRemaining(now + 5 * 60 * 60 * 1000 + 42 * 60 * 1000 + 18_000, now), '05:42:18')
  assert.equal(formatUnlockTimeRemaining(now + 1500, now), '00:00:02')
  assert.equal(formatUnlockTimeRemaining(now, now), '')
  assert.equal(formatUnlockTimeRemaining(now - 1, now), '')
  assert.equal(formatUnlockTimeRemaining(null, now), '')
})

test('reads only a future expiry from the existing server-derived unlock cache', () => {
  const now = 1_800_000_000_000
  const previousWindow = globalThis.window
  const values = new Map([['hj_ads_unlock_expiries_v1', JSON.stringify({ 'episode:9:1002': now + 60_000, 'episode:9:1003': now - 1 })]])
  globalThis.window = { localStorage: { getItem: (key) => values.get(key) ?? null } }
  try {
    assert.equal(getActiveUnlockExpiry('episode:9:1002', now), now + 60_000)
    assert.equal(getActiveUnlockExpiry('episode:9:1003', now), null)
    assert.equal(getActiveUnlockExpiry('episode:9:missing', now), null)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})
