import test from 'node:test'
import assert from 'node:assert/strict'
import { isCloudflareRumRequest, withoutCloudflareRumNoise } from '../e2e/healthNoise.js'

test('recognizes only the Cloudflare Web Analytics RUM endpoint', () => {
  assert.equal(isCloudflareRumRequest('https://cloudflareinsights.com/cdn-cgi/rum'), true)
  assert.equal(isCloudflareRumRequest('https://cloudflareinsights.com.evil.test/cdn-cgi/rum'), false)
  assert.equal(isCloudflareRumRequest('https://example.com/cdn-cgi/rum'), false)
  assert.equal(isCloudflareRumRequest('not a url'), false)
})

test('filters only the matching RUM CORS error and its generic failed-resource message', () => {
  const messages = [
    'Access to XMLHttpRequest at https://cloudflareinsights.com/cdn-cgi/rum was blocked by CORS',
    'Failed to load resource: net::ERR_FAILED',
    'TypeError: application code failed',
    'Failed to load resource: net::ERR_FAILED',
  ]
  assert.deepEqual(withoutCloudflareRumNoise(messages, 1), [
    'TypeError: application code failed',
    'Failed to load resource: net::ERR_FAILED',
  ])
})

test('does not hide generic failed-resource errors without a matching telemetry failure', () => {
  assert.deepEqual(
    withoutCloudflareRumNoise(['Failed to load resource: net::ERR_FAILED'], 0),
    ['Failed to load resource: net::ERR_FAILED']
  )
})
