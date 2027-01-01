import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyPlaybackFailure } from '../../src/lib/playbackFailureClassification.js'

test('a confirmed offline interruption stays non-reportable after browser connectivity returns', () => {
  const failure = classifyPlaybackFailure({
    online: true,
    offlineInterruption: true,
    mediaErrorCode: 2,
  })
  assert.equal(failure.kind, 'offline_interruption')
  assert.equal(failure.reportable, false)
  assert.match(failure.message, /Internet restored/)
})

test('a real media HTTP 5xx remains reportable even during an offline interruption', () => {
  const failure = classifyPlaybackFailure({
    online: true,
    offlineInterruption: true,
    mediaErrorCode: 2,
    mediaResponseStatus: 503,
  })
  assert.equal(failure.kind, 'media_delivery_server_error')
  assert.equal(failure.reportable, true)
})

test('an uncorrelated online MediaError code 2 remains a generic transport failure', () => {
  const failure = classifyPlaybackFailure({
    online: true,
    offlineInterruption: false,
    mediaErrorCode: 2,
  })
  assert.equal(failure.kind, 'media_transport_error')
  assert.equal(failure.reportable, true)
})
