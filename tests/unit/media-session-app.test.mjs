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


test('Android notification stays playing only while an accessible audio next episode resolves', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /const mediaSessionTransitionRef = useRef\(false\)/)
  const nextStart = app.indexOf('const nextEpisode =')
  const nextEnd = app.indexOf('const previousEpisode =', nextStart)
  const nextHandler = app.slice(nextStart, nextEnd)
  assert.match(nextHandler, /next\.type === 'audio' && canAccessContent/)
  assert.match(nextHandler, /mediaSessionTransitionRef\.current = currentEpisode\.type === 'audio' && nextIsAccessibleAudio/)
  const stateEffectStart = app.indexOf('mediaSession.playbackState = currentMediaSrc')
  const stateEffect = app.slice(stateEffectStart - 100, stateEffectStart + 300)
  assert.match(stateEffect, /if \(!mediaSessionTransitionRef\.current\)/)
  assert.match(app, /if \(eventName === 'playing'\) \{\s*mediaSessionTransitionRef\.current = false/)
  assert.match(app, /mediaSessionTransitionRef\.current = false\s*console\.error\('Media play failed:'/)
})

test('locked next episode does not keep a stale Android notification alive', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const nextStart = app.indexOf('const nextEpisode =')
  const nextEnd = app.indexOf('const previousEpisode =', nextStart)
  const nextHandler = app.slice(nextStart, nextEnd)
  assert.match(nextHandler, /nextIsAccessibleAudio/)
  assert.match(nextHandler, /else \{\s*mediaSessionTransitionRef\.current = false/)
})

test('resolved next-audio handoff keeps the outgoing media source attached until React replaces it', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const helperStart = app.indexOf('const selectNextAudioEpisode =')
  const helperEnd = app.indexOf('const nextEpisode =', helperStart)
  const helper = app.slice(helperStart, helperEnd)
  assert.ok(helper.includes('detachOutgoingMediaForEpisodeSwitch({ preserveSource: true })'))
  assert.ok(!helper.includes('detachOutgoingMediaForEpisodeSwitch()'))
})

test('next-audio transitions retain the current media source until replacement resolves', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /detachOutgoingMediaForEpisodeSwitch = \(\{ preserveSource = false \} = \{\}\)/)
  assert.match(app, /detachOutgoingMediaForEpisodeSwitch\(\{ preserveSource: mediaSessionTransitionRef\.current \}\)/)
  assert.match(app, /if \(!mediaSessionTransitionRef\.current\) setCurrentMediaSrc\(''\)/)
  assert.match(app, /if \(!preserveSource\) \{\s+outgoing\.removeAttribute\('src'\)\s+outgoing\.load\(\)/)
})

test('expected outgoing pause during next-audio handoff preserves Android notification and listener', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const pauseStart = app.indexOf('const handleMediaPause =')
  const pauseEnd = app.indexOf('const handleLoadedMetadata', pauseStart)
  const pauseHandler = app.slice(pauseStart, pauseEnd)
  const transitionGuard = pauseHandler.indexOf("if (mediaSessionTransitionRef.current && currentEpisode?.type === 'audio')")
  const listenerStop = pauseHandler.indexOf('void stopMediaListener()')
  assert.ok(transitionGuard >= 0, 'handoff pause must be explicitly recognized')
  assert.ok(listenerStop > transitionGuard, 'handoff pause must not stop the outgoing listener')
  assert.doesNotMatch(pauseHandler, /navigator\.mediaSession\.playbackState =/)
  assert.match(pauseHandler, /transition_pause_preserved/)
  assert.match(pauseHandler, /navigator\.mediaSession\.playbackState = 'playing'/)
})

test('source resolution emits bounded stage diagnostics for episode transitions', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /emitPlaybackDiagnostic\('source_resolve_started'[\s\S]*stage: 'resolve_media_source'[\s\S]*resolveRunId: runId/)
  assert.match(app, /emitPlaybackDiagnostic\('source_resolved'[\s\S]*sourceReturned: true/)
})

test('failed next-track source resolution clears the retained outgoing media source', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const failureStart = app.indexOf("emitPlaybackDiagnostic('source_resolve_failed'")
  const failureEnd = app.indexOf("alert(error?.message", failureStart)
  const failureHandler = app.slice(failureStart, failureEnd)
  assert.ok(failureEnd > failureStart, 'Source-resolution failure handler should be present')
  assert.match(failureHandler, /setCurrentMediaSrc\(''\)/)
  assert.match(failureHandler, /failedMedia\.removeAttribute\('src'\)/)
  assert.match(failureHandler, /failedMedia\.load\(\)/)
  assert.match(failureHandler, /mediaTicketDiagnosticRef\.current = null/)
})

test('accessible next audio resolves before pausing or switching the active episode', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const helperStart = app.indexOf('const selectNextAudioEpisode =')
  const helperEnd = app.indexOf('const nextEpisode =', helperStart)
  const helper = app.slice(helperStart, helperEnd)
  assert.ok(helperEnd > helperStart, 'Pre-resolved next-audio handoff should exist')
  assert.ok(helper.indexOf('await resolveMediaSource') < helper.indexOf('detachOutgoingMediaForEpisodeSwitch({ preserveSource: true })'))
  assert.ok(helper.indexOf('await resolveMediaSource') < helper.indexOf('setCurrentEpisode(episode)'))
  assert.match(helper, /currently playing episode/)
  assert.match(helper, /autoplay: shouldAutoplayIncoming/)
  assert.match(app, /resolvedMediaSrc = null, resolvedMediaDiagnostic = null, preserveUserPause = false/)
  assert.match(app, /const mediaSrc = resolvedMediaSrc \|\| await resolveMediaSource/)
  const nextStart = app.indexOf('const nextEpisode =')
  const nextEnd = app.indexOf('const previousEpisode =', nextStart)
  assert.match(app.slice(nextStart, nextEnd), /selectNextAudioEpisode\(next, currentStory\)/)
})

test('manual episode selection and player close invalidate pending next-audio source resolution', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /const selectEpisode = \(episode\) => \{\s*nextTrackResolveRunRef\.current \+= 1/)
  const closeStart = app.indexOf('const closePlayer =')
  assert.ok(closeStart >= 0)
  assert.match(app.slice(closeStart, closeStart + 1800), /nextTrackResolveRunRef\.current \+= 1/)
})
test('stale next-audio access callbacks cannot restart a cancelled transition', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const start = app.indexOf('const selectNextAudioEpisode =')
  const end = app.indexOf('const nextEpisode =', start)
  const helper = app.slice(start, end)
  const callbackStart = helper.indexOf('requestAccess(episode, adsKey, () => {')
  const callbackGuard = helper.indexOf('if (transitionRunId !== nextTrackResolveRunRef.current) return', callbackStart)
  const transitionStart = helper.indexOf('mediaSessionTransitionRef.current = true', callbackStart)
  assert.ok(callbackStart >= 0 && callbackGuard > callbackStart && transitionStart > callbackGuard)
})