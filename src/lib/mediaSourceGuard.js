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


export function shouldAutoRecoverOfflinePlayback({ online, offlineFailure, wasPlaying, userPaused, attempts = 0, readyState, haveFutureData = 3 } = {}) {
  return online === true && offlineFailure === true && wasPlaying === true && userPaused !== true &&
    Number(attempts) === 0 && Number(readyState) < Number(haveFutureData)
}


export function shouldReconnectAfterOfflineFailure({ online, offlineFailure, errorCode, attempts = 0 } = {}) {
  return online === true && offlineFailure === true && Number(errorCode) === 4 && Number(attempts) === 0
}


export function shouldShowOfflineBufferNotice({ online, wasPlaying, userPaused, readyState, haveFutureData = 3, currentTime, previousTime } = {}) {
  const current = Number(currentTime)
  const previous = Number(previousTime)
  return online === false && wasPlaying === true && userPaused !== true &&
    Number(readyState) < Number(haveFutureData) &&
    Number.isFinite(current) && Number.isFinite(previous) &&
    Math.abs(current - previous) < 0.25
}


export function shouldWaitForOfflineRecovery({ online, offlineFailure, wasPlaying, userPaused, attempts = 0, readyState, haveFutureData = 3 } = {}) {
  return online === true && offlineFailure === true && wasPlaying === true && userPaused !== true &&
    Number(attempts) === 0 && Number(readyState) >= Number(haveFutureData)
}
