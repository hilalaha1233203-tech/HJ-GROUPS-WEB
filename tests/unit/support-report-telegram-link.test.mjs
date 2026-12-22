import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/components/SupportReportOverlay.jsx', import.meta.url), 'utf8')

test('support report prefers the native share chooser so Telegram can be selected by the user', () => {
  assert.match(source, /if \(typeof navigator\.share === 'function'\)/)
  assert.match(source, /await navigator\.share\(\{\s*title: 'HJ GROUPS Support Report',\s*text: reportText,/)
  assert.match(source, /Select Telegram, choose the account\/chat/)
  assert.match(source, /review the report and tap Send/i)
})

test('support report uses a prefilled Telegram bot link only as a fallback', () => {
  assert.match(source, /const telegramUrl = SUPPORT_BOT \+ '\?text=' \+ encodeURIComponent\(reportText\)/)
  assert.match(source, /window\.location\.assign\(telegramUrl\)/)
  assert.match(source, /SUPPORT_BOT = 'https:\/\/t\.me\/hjgroups_contact_bot'/)
  assert.match(source, /shareError\?\.name === 'AbortError'/)
})

test('support report retains the explicit user-send step and no unsupported file picker', () => {
  assert.doesNotMatch(source, /type="file"|accept="image\//)
  assert.match(source, /tap Send/i)
})
