import test from 'node:test'
import assert from 'node:assert/strict'
import { canAccess } from '../../src/lib/accessControl.js'

const audioStoryGrant = {
  scope_type: 'story',
  content_type: 'audio',
  story_id: 42,
  starts_at: '2026-01-01T00:00:00.000Z',
  expires_at: '2027-01-01T00:00:00.000Z',
  starts_at: '2026-01-01T00:00:00.000Z',
  expires_at: '2027-01-01T00:00:00.000Z',
}
const episodeGrant = {
  scope_type: 'episodes',
  content_type: 'audio',
  story_id: 42,
  starts_at: '2026-01-01T00:00:00.000Z',
  expires_at: '2027-01-01T00:00:00.000Z',
  episode_numbers: [3, 7],
}
const options = (temporaryContentGrants, contentType, storyId = 42) => ({
  loggedIn: true,
  contentType,
  storyId,
  temporaryContentGrants,
  purchasedStoryIds: new Set(),
})

test('all-content temporary grant unlocks Audio, Video and Books', () => {
  const grant = { scope_type: 'all', starts_at: '2026-01-01T00:00:00.000Z', expires_at: '2027-01-01T00:00:00.000Z' }
  assert.equal(canAccess({ accessType: 'premium', available: true }, options([grant], 'audio')), true)
  assert.equal(canAccess({ accessType: 'vip', available: true }, options([grant], 'video')), true)
  assert.equal(canAccess({ accessType: 'premium', available: true, type: 'pdf' }, options([grant], 'book')), true)
})

test('complete story grant is restricted to matching media type and story', () => {
  const audioEpisode = { accessType: 'premium', available: true, story_id: 42, number: 9 }
  const otherAudioStory = { ...audioEpisode, story_id: 43 }
  const videoCollision = { accessType: 'premium', available: true, video_story_id: 42, number: 9, type: 'video' }
  assert.equal(canAccess(audioEpisode, options([audioStoryGrant], 'audio')), true)
  assert.equal(canAccess(otherAudioStory, options([audioStoryGrant], 'audio')), false)
  assert.equal(canAccess(videoCollision, options([audioStoryGrant], 'video')), false)
})

test('selected episode grant unlocks only the listed episodes', () => {
  const grant = { ...episodeGrant }
  const selected = { accessType: 'premium', available: true, story_id: 42, number: 7 }
  const unselected = { ...selected, number: 8 }
  assert.equal(canAccess(selected, options([grant], 'audio')), true)
  assert.equal(canAccess(unselected, options([grant], 'audio')), false)
})

test('same numeric Audio and Video story IDs remain isolated', () => {
  const audio = { accessType: 'premium', available: true, story_id: 12, number: 1 }
  const video = { accessType: 'premium', available: true, video_story_id: 12, number: 1, type: 'video' }
  const grant = { scope_type: 'story', content_type: 'video', story_id: 12, starts_at: '2026-01-01T00:00:00.000Z', expires_at: '2027-01-01T00:00:00.000Z' }
  assert.equal(canAccess(audio, options([grant], 'audio', 12)), false)
  assert.equal(canAccess(video, options([grant], 'video', 12)), true)
})

test('unavailable content remains unavailable even with a grant', () => {
  assert.equal(canAccess({ accessType: 'premium', available: false, story_id: 42, number: 1 }, options([{ scope_type: 'all' }], 'audio')), false)
})

test('expired and revoked grants never unlock content', () => {
  const item = { accessType: 'premium', available: true, story_id: 42, number: 3 }
  const expired = { ...episodeGrant, expires_at: '2026-01-01T00:00:00.000Z' }
  const revoked = { ...episodeGrant, revoked_at: '2026-12-20T00:00:00.000Z' }
  assert.equal(canAccess(item, options([expired], 'audio')), false)
  assert.equal(canAccess(item, options([revoked], 'audio')), false)
})
