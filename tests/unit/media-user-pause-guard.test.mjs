import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { shouldStartMediaAutoplay } from '../../src/lib/mediaSourceGuard.js'

test('an explicit Pause during fresh-ticket resolution prevents the delayed autoplay', () => {
  assert.equal(shouldStartMediaAutoplay({ autoplay: true, userPaused: true }), false)
  assert.equal(shouldStartMediaAutoplay({ autoplay: true, userPaused: false }), true)
  assert.equal(shouldStartMediaAutoplay({ autoplay: false, userPaused: false }), false)
})

test('fresh-ticket recovery preserves explicit pause intent until the delayed start check', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const prepareStart = app.indexOf('const prepareEpisodePlayback = async')
  const resolveStart = app.indexOf('await resolveMediaSource(episode', prepareStart)
  const resolveEnd = app.indexOf('if (runId !== mediaResolveRunRef.current) return', resolveStart)
  const sourceSetup = app.slice(resolveEnd, app.indexOf('setCurrentMediaSrc(guardedMediaSrc)', resolveEnd))
  assert.match(app.slice(prepareStart, resolveStart), /if \(!recoveryAttempt && !preserveUserPause\) mediaUserPausedRef\.current = false/)
  assert.doesNotMatch(sourceSetup, /mediaUserPausedRef\.current = false/)
  assert.match(app, /shouldStartMediaAutoplay\(\{ autoplay, userPaused: mediaUserPausedRef\.current \}\)/)
})


test('a late playing event cannot clear an explicit Pause intent', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  const playingStart = app.indexOf("if (eventName === 'playing') {")
  const playingEnd = app.indexOf("if (eventName === 'playing' || eventName === 'canplay'", playingStart)
  const playingHandler = app.slice(playingStart, playingEnd)
  assert.doesNotMatch(playingHandler, /mediaUserPausedRef\.current = false/)
  assert.match(app, /mediaUserPausedRef\.current = false[\s\S]*playMedia\(\)/)
})
