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

test('playback heartbeat remains below the 60-second Worker lease expiry', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const worker = fs.readFileSync('cloudflare-worker/src/index.js', 'utf8')
  assert.match(app, /\}, 30_000\)/)
  assert.match(worker, /const PLAYBACK_SESSION_IDLE_TTL_MS = 60_000/)
})

test('protected PDF/EPUB preview fails clearly instead of requesting an unsupported Worker route', () => {
  const secureMedia = fs.readFileSync('src/lib/secureMedia.js', 'utf8')
  assert.match(secureMedia, /if \(previewOnly\)/)
  assert.match(secureMedia, /A protected PDF\/EPUB preview file is not configured yet/)
  assert.doesNotMatch(secureMedia, /document\/preview\/message/)
})

test('audio, video and Telegram book URLs carry the per-device media identity', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const worker = fs.readFileSync('cloudflare-worker/src/index.js', 'utf8')
  assert.match(app, /url\.searchParams\.set\('listener_id', listenerId\)/)
  assert.match(app, /withMediaListenerIdentity\(mediaSrc\)/)
  assert.match(app, /withMediaListenerIdentity\(source\)/)
  assert.match(worker, /PLAYBACK_MEDIA_REQUEST_LIMITS = Object\.freeze\(\{ audio: 180, video: 180, document: 360 \}\)/)
  assert.match(worker, /recordMediaRequest\(deviceHash, kind/)
  assert.match(worker, /playback_device_media_cooldown/)
})
