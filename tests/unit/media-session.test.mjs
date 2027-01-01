import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createMediaSessionMetadata,
  getMediaSessionPositionState,
  getMediaSessionSeekTarget,
  isFrozenPagePlayInterruption,
  syncMediaSessionPositionState,
} from '../../src/lib/mediaSession.js'

test('notification metadata shows active episode title, number, and story', () => {
  class FakeMediaMetadata {
    constructor(value) { Object.assign(this, value) }
  }
  const metadata = createMediaSessionMetadata(
    FakeMediaMetadata,
    { number: 12, title: 'Episode Twelve' },
    { title: 'கி. பி 2500' },
  )
  assert.deepEqual(
    { title: metadata.title, artist: metadata.artist, album: metadata.album },
    { title: 'Episode Twelve · EP 12', artist: 'கி. பி 2500', album: 'HJ GROUPS' },
  )
})

test('notification metadata does not duplicate an episode number already in title', () => {
  class FakeMediaMetadata {
    constructor(value) { Object.assign(this, value) }
  }
  const metadata = createMediaSessionMetadata(
    FakeMediaMetadata,
    { episode_number: 1152, episode_title: '@hjgroups_1 கி.பி2500 EP1152' },
    { name: 'கி. பி 2500' },
  )
  assert.equal(metadata.title, '@hjgroups_1 கி.பி2500 EP1152')
  assert.equal(metadata.artist, 'கி. பி 2500')
})

test('metadata safely falls back when MediaMetadata is unavailable', () => {
  assert.equal(createMediaSessionMetadata(null, { number: 12 }, null), null)
})

test('position state clamps position and normalizes playback rate', () => {
  assert.deepEqual(
    getMediaSessionPositionState({ duration: 100, position: 140, playbackRate: 0 }),
    { duration: 100, position: 100, playbackRate: 1 },
  )
  assert.deepEqual(
    getMediaSessionPositionState({ duration: 100, position: -5, playbackRate: 1.5 }),
    { duration: 100, position: 0, playbackRate: 1.5 },
  )
  assert.equal(getMediaSessionPositionState({ duration: 0, position: 10 }), null)
})

test('seek targets clamp to duration and reject invalid values', () => {
  assert.equal(getMediaSessionSeekTarget(-5, 100), 0)
  assert.equal(getMediaSessionSeekTarget(120, 100), 100)
  assert.equal(getMediaSessionSeekTarget(25, Number.NaN), 25)
  assert.equal(getMediaSessionSeekTarget(Number.NaN, 100), null)
})


test('notification timeline sync uses live media duration and position', () => {
  const calls = []
  const mediaSession = { setPositionState: (state) => calls.push(state) }
  const media = { duration: 603.72, currentTime: 74.85, playbackRate: 1 }
  assert.equal(syncMediaSessionPositionState(mediaSession, media), true)
  assert.deepEqual(calls, [{ duration: 603.72, position: 74.85, playbackRate: 1 }])
})

test('notification timeline sync safely waits for usable duration', () => {
  const mediaSession = { setPositionState() { throw new Error('should not be called') } }
  assert.equal(syncMediaSessionPositionState(mediaSession, { duration: Number.NaN, currentTime: 0 }), false)
})

test('frozen-page play interruption is recognized without masking other failures', () => {
  assert.equal(isFrozenPagePlayInterruption(new DOMException('The play() request was interrupted because the containing page was frozen.', 'AbortError')), true)
  assert.equal(isFrozenPagePlayInterruption(new DOMException('The request is not allowed by the user agent.', 'NotAllowedError')), false)
})
