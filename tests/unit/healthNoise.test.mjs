import test from 'node:test'
import assert from 'node:assert/strict'
import { isCloudflareRumRequest, withoutCloudflareRumNoise, isExpectedPreviewApiFailure, withoutExpectedPreviewApiNoise } from '../e2e/healthNoise.js'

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


test('filters only the known preview configuration endpoints when preview mode is enabled', () => {
  const messages = [
    '500 GET https://preview.hj-groups-web.pages.dev/api/admin/analytics?range=7d',
    '503 POST https://preview.hj-groups-web.pages.dev/api/admin/playwright',
    '500 GET https://preview.hj-groups-web.pages.dev/api/episodes',
    '500 GET https://preview.hj-groups-web.pages.dev/api/shortener/status',
  ]
  assert.equal(isExpectedPreviewApiFailure(messages[0]), true)
  assert.equal(isExpectedPreviewApiFailure(messages[1]), true)
  assert.equal(isExpectedPreviewApiFailure(messages[2]), false)
  assert.deepEqual(withoutExpectedPreviewApiNoise(messages, true), [
    '500 GET https://preview.hj-groups-web.pages.dev/api/episodes',
  ])
  assert.deepEqual(withoutExpectedPreviewApiNoise(messages, false), messages)
})
