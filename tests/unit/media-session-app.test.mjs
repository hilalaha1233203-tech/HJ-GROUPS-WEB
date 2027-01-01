import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

test('audio player registers Android media-session metadata and transport controls', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /navigator\.mediaSession/)
  for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack']) {
    assert.ok(app.includes(`registerAction('${action}'`), `Missing media-session action: ${action}`)
  }
  assert.match(app, /getMediaSessionPositionState/)
  assert.match(app, /createMediaSessionMetadata/)
})
