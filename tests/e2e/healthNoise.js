export function isCloudflareRumRequest(url) {
  try {
    const parsed = new URL(url)
    return parsed.hostname === 'cloudflareinsights.com' && parsed.pathname === '/cdn-cgi/rum'
  } catch {
    return false
  }
}

export function withoutCloudflareRumNoise(messages, telemetryFailureCount = 0) {
  let genericFailuresToIgnore = Math.max(0, Number(telemetryFailureCount) || 0)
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
  const match = String(message || '').match(/\\b(?:400|401|403|404|500|502|503)\\s+(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\\s+(https?:\\/\\/\\S+)/i)
  if (!match) return false
  try {
    return PREVIEW_ONLY_API_FAILURE_PATHS.has(new URL(match[1]).pathname)
  } catch {
    return false
  }
}

export function withoutExpectedPreviewApiNoise(messages, enabled = false) {
  if (!enabled) return messages
  return messages.filter((message) => !isExpectedPreviewApiFailure(message))
}
