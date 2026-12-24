import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

test('playback listener start requests are invalidated by pause or a newer start', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /const mediaListenerStartRunRef = useRef\(0\)/)
  assert.match(app, /const stopMediaListener = async \(\{ invalidatePending = true \} = \{\}\) =>/)
  assert.match(app, /const startRunId = \+\+mediaListenerStartRunRef\.current/)
  assert.match(app, /await stopMediaListener\(\{ invalidatePending: false \}\)/)
  assert.match(app, /if \(mediaListenerStartRunRef\.current !== startRunId\) \{/)
  assert.match(app, /\/listener\/end/)
  assert.match(app, /return false/)
})


test('stale pause events do not release the newly playing episode listener session', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /const handleMediaPause = \(event\) => \{[\s\S]*?const media = event\?\.currentTarget \|\| getMediaElement\(\)[\s\S]*?media !== getMediaElement\(\)[\s\S]*?!media\.paused[\s\S]*?void stopMediaListener\(\)/)
})

test('45-second playback heartbeat fits within the 120-second Worker lease', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /\}, 45_000\)/)
})

test('protected PDF/EPUB preview fails clearly instead of requesting an unsupported Worker route', () => {
  const secureMedia = fs.readFileSync('src/lib/secureMedia.js', 'utf8')
  assert.match(secureMedia, /if \(previewOnly\)/)
  assert.match(secureMedia, /A protected PDF\/EPUB preview file is not configured yet/)
  assert.doesNotMatch(secureMedia, /document\/preview\/message/)
})

test('audio, video and Telegram book URLs carry the per-device media identity', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /url\.searchParams\.set\('listener_id', listenerId\)/)
  assert.match(app, /withMediaListenerIdentity\(mediaSrc\)/)
  assert.match(app, /withMediaListenerIdentity\(source\)/)
})

test('Playwright health workflow targets the playback guard preview for PR 32', () => {
  const workflow = fs.readFileSync('.github/workflows/playwright.yml', 'utf8')
  assert.match(workflow, /fromJSON\\('\[[^']*32[^']*60[^']*'\\)/)
  assert.match(workflow, /github\.event\.pull_request\.number == 32/)
  assert.match(workflow, /https:\/\/feat-playback-session-guard\.hj-groups-web\.pages\.dev/)
  assert.match(workflow, /https:\/\/fix-legacy-episode-catalog-d\.hj-groups-web\.pages\.dev/)
  assert.match(workflow, /github\.event\.pull_request\.number == 35/)
  assert.match(workflow, /https:\/\/fix-playback-switch-stale-pa\.hj-groups-web\.pages\.dev/)
  assert.match(workflow, /github\.event\.pull_request\.number == 42/)
  assert.match(workflow, /https:\/\/fix-analytics-picker-tts-dev\.hj-groups-web\.pages\.dev/)
  assert.match(workflow, /github\.event\.pull_request\.number == 44/)
  assert.match(workflow, /https:\/\/fb6c3638\.hj-groups-web\.pages\.dev/)
  assert.match(workflow, /github\\.event\\.pull_request\\.number == 60/)
  assert.match(workflow, /https:\\/\\/test-admin-analytics-dynamic\\.hj-groups-web\\.pages\\.dev/)
  assert.match(workflow, /npx playwright test tests\\/e2e\\/admin-health\\.spec\\.js/)
})

test('late full-book unlock responses cannot reopen a closed or replaced reader', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /const readerSessionRunId = readerMediaSessionRunRef\.current/)
  assert.match(app, /if \(readerSessionRunId !== readerMediaSessionRunRef\.current\) return/)
})
