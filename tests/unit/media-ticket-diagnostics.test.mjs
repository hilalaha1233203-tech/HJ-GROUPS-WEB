import test from 'node:test'
import assert from 'node:assert/strict'
import { getMediaTicketDiagnostics } from '../../src/lib/mediaTicketDiagnostics.js'

test('prefers the Worker request ID header and keeps response metadata bounded', () => {
    const response = {
      status: 200,
      ok: true,
      headers: new Headers({
        'x-hj-request-id': 'hj-ticket-request-123',
        'x-request-id': 'fallback-id',
        'content-type': 'application/json; charset=utf-8',
      }),
    }

    assert.deepEqual(getMediaTicketDiagnostics(response), {
      status: 200,
      ok: true,
      contentType: 'application/json; charset=utf-8',
      requestId: 'hj-ticket-request-123',
    })
  })

test('uses existing correlation fallbacks when the Worker header is absent', () => {
    const response = {
      status: 503,
      ok: false,
      headers: new Headers({ 'cf-ray': 'ray-123', 'content-type': 'application/json' }),
    }

    assert.equal(getMediaTicketDiagnostics(response).requestId, 'ray-123')
    assert.equal(getMediaTicketDiagnostics(response).status, 503)
  })

test('returns safe empty metadata when response headers are unavailable', () => {
    assert.deepEqual(getMediaTicketDiagnostics(null), {
      status: null,
      ok: false,
      contentType: null,
      requestId: null,
    })
})
