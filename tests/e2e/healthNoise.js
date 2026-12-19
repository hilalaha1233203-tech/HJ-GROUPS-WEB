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
