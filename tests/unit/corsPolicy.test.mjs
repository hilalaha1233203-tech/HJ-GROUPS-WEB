import assert from 'node:assert/strict'
import test from 'node:test'
import { headersForCors, setRuntimeEnv } from '../../functions/_lib/runtime.js'

const RETIRED_ORIGIN = 'https://hj-groups-website.getvoroa.com'
const PAGES_ORIGIN = 'https://hj-groups-web.pages.dev'

test('Pages CORS rejects retired Voroa even if stale environment binding still contains it', () => {
  setRuntimeEnv({ CORS_ALLOWED_ORIGINS: `${RETIRED_ORIGIN},${PAGES_ORIGIN}` })
  try {
    const retired = headersForCors(new Request('https://api.example.test', {
      headers: { Origin: RETIRED_ORIGIN },
    }))
    const pages = headersForCors(new Request('https://api.example.test', {
      headers: { Origin: PAGES_ORIGIN },
    }))

    assert.equal(retired.get('Access-Control-Allow-Origin'), null)
    assert.equal(pages.get('Access-Control-Allow-Origin'), PAGES_ORIGIN)
  } finally {
    setRuntimeEnv({})
  }
})
