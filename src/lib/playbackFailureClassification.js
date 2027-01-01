export function classifyPlaybackFailure({ online, offlineInterruption, mediaErrorCode, mediaResponseStatus } = {}) {
  const errorCode = Number(mediaErrorCode)
  const responseStatus = Number(mediaResponseStatus)

  // A failed HTTP response from the actual media resource is stronger evidence
  // than either the browser connectivity hint or the generic MediaError. It
  // identifies the delivery path, not necessarily which upstream component caused it.
  if (Number.isFinite(responseStatus) && responseStatus >= 500 && responseStatus <= 599) {
    return {
      kind: 'media_delivery_server_error',
      confidence: 'http_response',
      reportable: true,
      message: 'We’re having trouble delivering this episode right now. Please send a playback report so our team can investigate.',
    }
  }

  // navigator.onLine is only a browser connectivity signal. Do not infer an
  // application/server failure from MediaError code 2 or a stalled event.
  if (online === false) {
    return {
      kind: 'browser_offline',
      confidence: 'browser_signal',
      reportable: false,
      message: 'Your device reports that it is offline. Please reconnect to the internet and try again.',
    }
  }

  // Keep a code-2 error tied to a confirmed offline interruption non-reportable
  // even if navigator.onLine has already changed back to true. A restored
  // browser connection does not prove that the failed media request was an HJ
  // delivery failure. Explicit HTTP 5xx evidence above still takes priority.
  if (offlineInterruption === true && errorCode === 2) {
    return {
      kind: 'offline_interruption',
      confidence: 'browser_signal',
      reportable: false,
      message: 'Internet restored. Reconnecting audio…',
    }
  }

  if (errorCode === 4) {
    return {
      kind: 'media_source_error',
      confidence: 'browser_media_error',
      reportable: true,
      message: 'Playback could not start. Please send a playback report so we can investigate the media source.',
    }
  }

  if (errorCode === 2) {
    return {
      kind: 'media_transport_error',
      confidence: 'browser_media_error',
      reportable: true,
      message: 'Playback was interrupted. Please try Play again. If the problem continues, send a playback report so we can investigate.',
    }
  }

  return {
    kind: 'unknown_playback_error',
    confidence: 'insufficient_evidence',
    reportable: true,
    message: 'Playback could not be completed. Please send a playback report so we can investigate.',
  }
}
