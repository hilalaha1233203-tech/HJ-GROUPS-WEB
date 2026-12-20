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
