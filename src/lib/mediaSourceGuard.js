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
