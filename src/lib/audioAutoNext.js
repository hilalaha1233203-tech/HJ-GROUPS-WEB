export function shouldAutoPlayNext({ mediaType, audioAutoplay = true, videoAutoplay = false } = {}) {
  if (mediaType === 'audio') return audioAutoplay === true
  if (mediaType === 'video') return videoAutoplay === true
  return false
}
