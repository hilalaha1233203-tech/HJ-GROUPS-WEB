import test from 'node:test'
import assert from 'node:assert/strict'
import { isTelegramDuplicateImportKey } from '../../src/lib/telegramImportKey.js'

test('legacy story/message import keys remain visible after immutable channel mapping', () => {
  assert.equal(isTelegramDuplicateImportKey({ storyId: 3, messageId: 1114, sourcePeerId: '-1004407564857', importKey: '3:1114' }), false)
})

test('canonical peer-scoped import keys remain visible', () => {
  assert.equal(isTelegramDuplicateImportKey({ storyId: 3, messageId: 1114, sourcePeerId: '-1004407564857', importKey: '3:-1004407564857:1114' }), false)
})

test('a mismatched peer-scoped import key remains quarantined', () => {
  assert.equal(isTelegramDuplicateImportKey({ storyId: 3, messageId: 1114, sourcePeerId: '-1004407564857', importKey: '3:-1009999999999:1114' }), true)
})

test('legacy key with an invalid peer ID remains quarantined', () => {
  assert.equal(isTelegramDuplicateImportKey({ storyId: 3, messageId: 1114, sourcePeerId: '1234', importKey: '3:1114' }), true)
})
