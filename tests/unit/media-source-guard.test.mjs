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
