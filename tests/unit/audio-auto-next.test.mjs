import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { shouldAutoPlayNext } from '../../src/lib/audioAutoNext.js'

test('audio auto-next is on by default and follows an explicit saved preference', () => {
  assert.equal(shouldAutoPlayNext({ mediaType: 'audio' }), true)
  assert.equal(shouldAutoPlayNext({ mediaType: 'audio', audioAutoplay: false }), false)
  assert.equal(shouldAutoPlayNext({ mediaType: 'audio', audioAutoplay: true }), true)
})

test('video auto-play keeps its independent preference', () => {
  assert.equal(shouldAutoPlayNext({ mediaType: 'video', videoAutoplay: true }), true)
  assert.equal(shouldAutoPlayNext({ mediaType: 'video', audioAutoplay: true }), false)
  assert.equal(shouldAutoPlayNext({ mediaType: 'video', videoAutoplay: false }), false)
})

test('unsupported media types never auto-advance', () => {
  assert.equal(shouldAutoPlayNext({ mediaType: 'book', audioAutoplay: true, videoAutoplay: true }), false)
})

test('audio auto-next continues through the existing episode access gate', async () => {
  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8')
  const selectStart = app.indexOf('const selectEpisode = (episode) => {')
  const selectEnd = app.indexOf('\n  useEffect(', selectStart)
  assert.ok(selectStart >= 0 && selectEnd > selectStart)
  const selectEpisode = app.slice(selectStart, selectEnd)
  assert.match(selectEpisode, /requestAccess\(episode, adsKey,[\s\S]*?prepareEpisodePlayback\(episode, currentStory\)/)
  assert.match(app, /shouldAutoPlayNext\(\{[\s\S]*?audioAutoplay: accountSettings\.audioAutoplay/)
})


test('legacy account settings are migrated to audio auto-next enabled once', async () => {
  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8')
  assert.match(app, /audioAutoplayPreferenceVersion/)
  assert.match(app, /merged\.audioAutoplay = true/)
  assert.match(app, /cloudPreferenceVersion >= 1/)
})
