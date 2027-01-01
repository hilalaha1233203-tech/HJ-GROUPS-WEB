import test from 'node:test'
import assert from 'node:assert/strict'
import { isCurrentMediaSource, shouldReconnectAfterOfflineFailure } from '../../src/lib/mediaSourceGuard.js'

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


test('offline playback recovery is limited to a previously active stream with no future data', async () => {
  const { shouldAutoRecoverOfflinePlayback } = await import('../../src/lib/mediaSourceGuard.js')
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: true, wasPlaying: true, userPaused: false, attempts: 0, readyState: 2 }), true)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: false, offlineFailure: true, wasPlaying: true, userPaused: false, attempts: 0, readyState: 2 }), false)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: false, wasPlaying: true, userPaused: false, attempts: 0, readyState: 2 }), false)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: true, wasPlaying: false, userPaused: false, attempts: 0, readyState: 2 }), false)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: true, wasPlaying: true, userPaused: true, attempts: 0, readyState: 2 }), false)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: true, wasPlaying: true, userPaused: false, attempts: 1, readyState: 2 }), false)
  assert.equal(shouldAutoRecoverOfflinePlayback({ online: true, offlineFailure: true, wasPlaying: true, userPaused: false, attempts: 0, readyState: 3 }), false)
})


test('ambiguous MediaError code 4 reconnects only after an observed offline failure and restored connection', () => {
  assert.equal(shouldReconnectAfterOfflineFailure({ online: true, offlineFailure: true, errorCode: 4, attempts: 0 }), true)
  assert.equal(shouldReconnectAfterOfflineFailure({ online: false, offlineFailure: true, errorCode: 4, attempts: 0 }), false)
  assert.equal(shouldReconnectAfterOfflineFailure({ online: true, offlineFailure: false, errorCode: 4, attempts: 0 }), false)
  assert.equal(shouldReconnectAfterOfflineFailure({ online: true, offlineFailure: true, errorCode: 4, attempts: 1 }), false)
  assert.equal(shouldReconnectAfterOfflineFailure({ online: true, offlineFailure: true, errorCode: 2, attempts: 0 }), false)
})


test('offline buffer notice requires an offline, previously active, unpaused-by-user stream with no progress', async () => {
  const { shouldShowOfflineBufferNotice } = await import('../../src/lib/mediaSourceGuard.js')
  const base = { online: false, wasPlaying: true, userPaused: false, readyState: 2, currentTime: 175.1, previousTime: 175.1 }
  assert.equal(shouldShowOfflineBufferNotice(base), true)
  assert.equal(shouldShowOfflineBufferNotice({ ...base, online: true }), false)
  assert.equal(shouldShowOfflineBufferNotice({ ...base, wasPlaying: false }), false)
  assert.equal(shouldShowOfflineBufferNotice({ ...base, userPaused: true }), false)
  assert.equal(shouldShowOfflineBufferNotice({ ...base, readyState: 3 }), false)
  assert.equal(shouldShowOfflineBufferNotice({ ...base, currentTime: 176 }), false)
})


test('offline recovery waits for existing buffered data before reloading', async () => {
  const { shouldWaitForOfflineRecovery } = await import('../../src/lib/mediaSourceGuard.js')
  const base = { online: true, offlineFailure: true, wasPlaying: true, userPaused: false, attempts: 0, readyState: 3 }
  assert.equal(shouldWaitForOfflineRecovery(base), true)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, readyState: 2 }), false)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, online: false }), false)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, offlineFailure: false }), false)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, wasPlaying: false }), false)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, userPaused: true }), false)
  assert.equal(shouldWaitForOfflineRecovery({ ...base, attempts: 1 }), false)
})
