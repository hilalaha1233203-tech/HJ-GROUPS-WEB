const CONTENT_ID_PREFIXES = Object.freeze({
  audio: 'tg-story-',
  video: 'tg-video-',
  book: 'tg-book-',
})

/**
 * Public catalog IDs are namespaced for client-side identity. Grant records
 * store the underlying numeric Supabase IDs, so normalize at the boundary.
 */
export function normalizeContentGrantTargetId(contentType, value) {
  const text = String(value ?? '').trim()
  if (!text) return null

  const prefix = CONTENT_ID_PREFIXES[String(contentType || '').trim().toLowerCase()]
  if (!prefix) return null

  const normalized = text.toLowerCase().startsWith(prefix)
    ? text.slice(prefix.length)
    : /^tg-/i.test(text)
      ? ''
      : text
  if (!/^\\d+$/.test(normalized)) return null

  const id = Number(normalized)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}
