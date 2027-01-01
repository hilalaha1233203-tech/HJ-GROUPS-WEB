import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

test('audio player registers Android media-session metadata and transport controls', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /navigator\.mediaSession/)
  for (const action of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack']) {
    assert.ok(app.includes(`registerAction('${action}'`), `Missing media-session action: ${action}`)
  }
  assert.match(app, /syncMediaSessionPositionState/)
  assert.match(app, /createMediaSessionMetadata/)
})

test('media notification remains active across audio episode transitions', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const actionEffectStart = app.indexOf("if (typeof navigator === 'undefined') return undefined")
  const actionEffectEnd = app.indexOf("  }, [currentEpisode?.type])", actionEffectStart)
  const transitionRegion = app.slice(actionEffectStart, actionEffectEnd)
  assert.ok(actionEffectEnd > actionEffectStart, 'Media Session action effect should be scoped to audio type')
  assert.match(transitionRegion, /registerAction\('nexttrack'/)
  assert.doesNotMatch(transitionRegion, /mediaSession\.metadata = null|playbackState = 'none'/)
  assert.match(app, /: 'paused'/)
  assert.match(app, /currentEpisode\?\.type === 'audio' \|\| typeof navigator === 'undefined'/)
})


test('notification Pause marks explicit user intent and Play clears it', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const pauseAction = app.slice(app.indexOf("registerAction('pause'"), app.indexOf("registerAction('seekbackward'"))
  const playAction = app.slice(app.indexOf("registerAction('play'"), app.indexOf("registerAction('pause'"))
  assert.match(pauseAction, /mediaUserPausedRef\.current = true/)
  assert.match(playAction, /mediaUserPausedRef\.current = false/)
  assert.match(app, /const mediaUserPausedRef = useRef\(false\)/)
})


test('notification timeline is synced directly from metadata and timeupdate events', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /syncMediaSessionPositionState\(navigator\.mediaSession, media\)/)
  assert.match(app, /onDurationChange=\{handleLoadedMetadata\}/)
})

test('frozen-page next-track play is retained and retried after foregrounding', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /isFrozenPagePlayInterruption\(error\)/)
  assert.match(app, /pendingMediaStartRef\.current = \{ runId, media \}/)
  assert.match(app, /document\.addEventListener\('visibilitychange', resumePending\)/)
  assert.match(app, /window\.addEventListener\('pageshow', resumePending\)/)
  assert.match(app, /window\.addEventListener\('focus', resumePending\)/)
  assert.match(app, /mediaUserPausedRef\.current \|\|/)
})
