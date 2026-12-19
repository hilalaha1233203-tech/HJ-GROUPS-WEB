export function isCloudflareRumRequest(url) {
  try {
    const parsed = new URL(url)
    return parsed.hostname === 'cloudflareinsights.com' && parsed.pathname === '/cdn-cgi/rum'
  } catch {
    return false
  }
}

export function withoutCloudflareRumNoise(messages, telemetryFailureCount = 0) {
  const rumConsoleFailureCount = messages.filter((message) =>
    String(message).includes('cloudflareinsights.com/cdn-cgi/rum')
  ).length
  let genericFailuresToIgnore = Math.max(
    0,
    Number(telemetryFailureCount) || 0,
    rumConsoleFailureCount
  )
  return messages.filter((message) => {
    if (message.includes('cloudflareinsights.com/cdn-cgi/rum')) return false
    if (message === 'Failed to load resource: net::ERR_FAILED' && genericFailuresToIgnore > 0) {
      genericFailuresToIgnore -= 1
      return false
    }
    return true
  })
}

const PREVIEW_ONLY_API_FAILURE_PATHS = new Set([
  '/api/analytics/link-session',
  '/api/ads/entitlements',
  '/api/shortener/complete',
  '/api/shortener/entitlements',
  '/api/push/status',
  '/api/admin/analytics',
  '/api/admin/playwright',
  '/api/admin/vip-access',
  '/api/shortener/status',
])

export function isExpectedPreviewApiFailure(message) {
  const match = String(message || '').match(/\b(?:400|401|403|404|500|502|503)\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(https?:\/\/\S+)/i)
  if (!match) return false
  try {
    return PREVIEW_ONLY_API_FAILURE_PATHS.has(new URL(match[1]).pathname)
  } catch {
    return false
  }
}

export function withoutExpectedPreviewApiNoise(messages, enabled = false, badResponses = [], allowWorkerCorsNoise = false) {
  if (!enabled) return messages

  const expectedStatusCounts = new Map()
  for (const response of badResponses) {
    if (!isExpectedPreviewApiFailure(response)) continue
    const status = String(response).match(/^([0-9]{3})\s/)?.[1]
    if (status) expectedStatusCounts.set(status, (expectedStatusCounts.get(status) || 0) + 1)
  }

  let expectedWorkerCorsFailures = 0
  const filtered = []
  for (const message of messages) {
    if (isExpectedPreviewApiFailure(message)) continue
    if (message.includes('cloudflareinsights.com/cdn-cgi/rum')) continue

    if (
      allowWorkerCorsNoise &&
      /blocked by CORS policy/i.test(message) &&
      String(message).includes('https://hj-telegram-streaming.hilalaha1233203.workers.dev/')
    ) {
      expectedWorkerCorsFailures += 1
      continue
    }

    const genericStatus = String(message).match(/Failed to load resource: the server responded with a status of ([0-9]{3})/i)
    if (genericStatus) {
      const count = expectedStatusCounts.get(genericStatus[1]) || 0
      if (count > 0) {
        expectedStatusCounts.set(genericStatus[1], count - 1)
        continue
      }
    }

    if (message === 'Failed to load resource: net::ERR_FAILED' && expectedWorkerCorsFailures > 0) {
      expectedWorkerCorsFailures -= 1
      continue
    }

    filtered.push(message)
  }
  return filtered
}
