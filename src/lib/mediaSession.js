export function createMediaSessionMetadata(MediaMetadataConstructor, episode, story) {
  if (typeof MediaMetadataConstructor !== 'function') return null
  const episodeNumber = episode?.number ?? episode?.episode_number ?? episode?.episodeNumber
  const title = String(
    episode?.title ||
    episode?.episode_title ||
    (episodeNumber != null ? `Episode ${episodeNumber}` : 'HJ GROUPS Audio')
  ).slice(0, 200)
  const artist = String(story?.title || story?.name || 'HJ GROUPS').slice(0, 200)
  try {
    return new MediaMetadataConstructor({
      title,
      artist,
      album: 'HJ GROUPS',
    })
  } catch {
    return null
  }
}

export function getMediaSessionSeekTarget(requestedTime, duration) {
  const target = Number(requestedTime)
  if (!Number.isFinite(target)) return null
  const safeTarget = Math.max(0, target)
  const safeDuration = Number(duration)
  return Number.isFinite(safeDuration) && safeDuration > 0
    ? Math.min(safeTarget, safeDuration)
    : safeTarget
}

export function getMediaSessionPositionState({ duration, position, playbackRate } = {}) {
  const safeDuration = Number(duration)
  if (!Number.isFinite(safeDuration) || safeDuration <= 0) return null
  const safePosition = Number(position)
  const safeRate = Number(playbackRate)
  return {
    duration: safeDuration,
    position: Number.isFinite(safePosition)
      ? Math.min(Math.max(0, safePosition), safeDuration)
      : 0,
    playbackRate: Number.isFinite(safeRate) && safeRate > 0 ? safeRate : 1,
  }
}
