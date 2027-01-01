import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createMediaSessionMetadata,
  getMediaSessionPositionState,
  getMediaSessionSeekTarget,
} from '../../src/lib/mediaSession.js'

test('media session metadata identifies the active episode number and story', () => {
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

test('media session metadata does not duplicate an episode number already in its title', () => {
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

test('media session metadata falls back safely when the browser API is unavailable', () => {
  assert.equal(createMediaSessionMetadata(null, { number: 12 }, null), null)
})

test('media session position state clamps position and normalizes playback rate', () => {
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

test('media session seek targets clamp to duration and reject invalid values', () => {
  assert.equal(getMediaSessionSeekTarget(-5, 100), 0)
  assert.equal(getMediaSessionSeekTarget(120, 100), 100)
  assert.equal(getMediaSessionSeekTarget(25, Number.NaN), 25)
  assert.equal(getMediaSessionSeekTarget(Number.NaN, 100), null)
})
