import test from 'node:test'
import assert from 'node:assert/strict'
import { isCurrentMediaSource } from '../../src/lib/mediaSourceGuard.js'

test('current media source guard accepts the exact active source', () => {
  const media = {
    currentSrc: 'https://hj-groups-web.pages.dev/audio/message/1568?ticket=active',
    src: '',
  }
  assert.equal(
    isCurrentMediaSource(media, '/audio/message/1568?ticket=active', 'https://hj-groups-web.pages.dev/'),
    true,
  )
})

test('current media source guard rejects detached and previous episode sources', () => {
  const detached = { currentSrc: '', src: '' }
  const previousEpisode = { currentSrc: 'https://hj-groups-web.pages.dev/audio/message/1568', src: '' }
  const nextEpisode = '/audio/message/1569'

  assert.equal(isCurrentMediaSource(detached, nextEpisode, 'https://hj-groups-web.pages.dev/'), false)
  assert.equal(isCurrentMediaSource(previousEpisode, nextEpisode, 'https://hj-groups-web.pages.dev/'), false)
})

test('current media source guard rejects a source with a stale unlock ticket', () => {
  const media = { currentSrc: 'https://hj-groups-web.pages.dev/audio/message/1568?ticket=old', src: '' }
  assert.equal(
    isCurrentMediaSource(media, '/audio/message/1568?ticket=new', 'https://hj-groups-web.pages.dev/'),
    false,
  )
})

test('stale or failed network streams reconnect once on explicit resume', async () => {
  const { shouldReconnectMediaStream } = await import('../../src/lib/mediaSourceGuard.js')
  assert.equal(shouldReconnectMediaStream(2, 0, 0), true)
  assert.equal(shouldReconnectMediaStream(0, 120_000, 0), true)
  assert.equal(shouldReconnectMediaStream(0, 30_000, 0), false)
  assert.equal(shouldReconnectMediaStream(4, 120_000, 0), false)
  assert.equal(shouldReconnectMediaStream(2, 120_000, 1), false)
})


test('code-4 source refresh is limited to a previously playable online episode and one attempt', async () => {
  const { shouldRefreshPreviouslyPlayableSource } = await import('../../src/lib/mediaSourceGuard.js')
  const valid = { errorCode: 4, online: true, previouslyPlayable: true, attempts: 0, userPaused: false, playerOpen: true, ended: false }
  assert.equal(shouldRefreshPreviouslyPlayableSource(valid), true)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, errorCode: 2 }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, online: false }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, previouslyPlayable: false }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, attempts: 1 }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, userPaused: true }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, playerOpen: false }), false)
  assert.equal(shouldRefreshPreviouslyPlayableSource({ ...valid, ended: true }), false)
})
