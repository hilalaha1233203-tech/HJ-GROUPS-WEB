import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assertUploadDestinationAllowed,
  isSupabasePublicAudioBucket,
  PUBLIC_AUDIO_UPLOAD_NOTICE,
} from '../../src/lib/uploadPolicy.js'

test('public audio uploads are rejected before any Supabase Storage operation', () => {
  assert.equal(isSupabasePublicAudioBucket('audio'), true)
  assert.equal(isSupabasePublicAudioBucket('AUDIO'), true)
  assert.throws(() => assertUploadDestinationAllowed('audio'), {
    message: PUBLIC_AUDIO_UPLOAD_NOTICE,
  })
})

test('non-audio upload buckets retain their existing destination policy', () => {
  for (const bucket of ['books', 'videos', 'story-covers']) {
    assert.equal(isSupabasePublicAudioBucket(bucket), false)
    assert.doesNotThrow(() => assertUploadDestinationAllowed(bucket))
  }
})
