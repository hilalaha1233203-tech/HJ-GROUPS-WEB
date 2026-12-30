import test from 'node:test'
import assert from 'node:assert/strict'
import { shouldRefreshTelegramCatalog } from '../../src/lib/telegramImportRefresh.js'

test('refreshes the public catalog after new episodes are imported', () => {
  assert.equal(shouldRefreshTelegramCatalog({ imported: 56, linked: 0 }), true)
})

test('refreshes the public catalog after legacy episodes are linked', () => {
  assert.equal(shouldRefreshTelegramCatalog({ imported: 0, linked: 3 }), true)
})

test('does not refresh when every selected item was skipped or failed', () => {
  assert.equal(shouldRefreshTelegramCatalog({ imported: 0, linked: 0 }), false)
  assert.equal(shouldRefreshTelegramCatalog({ imported: 0, linked: 0, duplicates: 10, failed: 2 }), false)
})
