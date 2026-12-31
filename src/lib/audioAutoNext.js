export function shouldAutoPlayNext({ mediaType, audioAutoplay, videoAutoplay } = {}) {
  if (mediaType === 'audio') return audioAutoplay === true
  if (mediaType === 'video') return videoAutoplay === true
  return false
}
