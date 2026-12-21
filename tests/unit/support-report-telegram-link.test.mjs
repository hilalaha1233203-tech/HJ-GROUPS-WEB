import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/components/SupportReportOverlay.jsx', import.meta.url), 'utf8')

test('support report opens the bot chat with the report prefilled instead of invoking the share chooser', () => {
  assert.match(source, /const telegramUrl = SUPPORT_BOT \+ '\?text=' \+ encodeURIComponent\(reportText\)/)
  assert.match(source, /window\.location\.assign\(telegramUrl\)/)
  assert.doesNotMatch(source, /navigator\.share\s*\(/)
  assert.match(source, /SUPPORT_BOT = 'https:\/\/t\.me\/hjgroups_contact_bot'/)
})

test('support report retains the explicit user-send step', () => {
  assert.match(source, /review it and tap Send/i)
})
