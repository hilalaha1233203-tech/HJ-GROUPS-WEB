export function isCurrentMediaSource(media, expectedSource, baseUrl) {
  if (!media || !expectedSource) return false

  const actualSource = String(
    media.currentSrc || media.src || media.getAttribute?.('src') || ''
  ).trim()
  if (!actualSource) return false

  try {
    const base = baseUrl || (typeof window !== 'undefined' ? window.location.href : 'https://hj-groups.invalid/')
    return new URL(actualSource, base).href === new URL(String(expectedSource), base).href
  } catch {
    return actualSource === String(expectedSource)
  }
}

export const MEDIA_STREAM_RECONNECT_AFTER_MS = 90_000

export function shouldReconnectMediaStream(errorCode, pausedForMs, attempts = 0) {
  if (Number(attempts) > 0 || Number(errorCode) === 4) return false
  return Number(errorCode) === 2 || Number(pausedForMs) >= MEDIA_STREAM_RECONNECT_AFTER_MS
}

export function shouldReconnectAfterOfflineFailure({ online, offlineFailure, errorCode, attempts = 0 } = {}) {
  // MediaError code 4 is normally ambiguous. Retry it only when this exact
  // source previously failed while the browser explicitly reported offline,
  // connectivity is now restored, and no reconnect attempt has been used.
  return online === true && offlineFailure === true && Number(errorCode) === 4 && Number(attempts) === 0
}
