import { describe, expect, it } from 'vitest'
import { getMediaTicketDiagnostics } from '../../src/lib/mediaTicketDiagnostics.js'

describe('media ticket diagnostics', () => {
  it('prefers the Worker request ID header and keeps response metadata bounded', () => {
    const response = {
      status: 200,
      ok: true,
      headers: new Headers({
        'x-hj-request-id': 'hj-ticket-request-123',
        'x-request-id': 'fallback-id',
        'content-type': 'application/json; charset=utf-8',
      }),
    }

    expect(getMediaTicketDiagnostics(response)).toEqual({
      status: 200,
      ok: true,
      contentType: 'application/json; charset=utf-8',
      requestId: 'hj-ticket-request-123',
    })
  })

  it('uses existing correlation fallbacks when the Worker header is absent', () => {
    const response = {
      status: 503,
      ok: false,
      headers: new Headers({ 'cf-ray': 'ray-123', 'content-type': 'application/json' }),
    }

    expect(getMediaTicketDiagnostics(response).requestId).toBe('ray-123')
    expect(getMediaTicketDiagnostics(response).status).toBe(503)
  })

  it('returns safe empty metadata when response headers are unavailable', () => {
    expect(getMediaTicketDiagnostics(null)).toEqual({
      status: null,
      ok: false,
      contentType: null,
      requestId: null,
    })
  })
})
