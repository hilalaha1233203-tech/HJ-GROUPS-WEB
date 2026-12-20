export function isTelegramDuplicateImportKey({ storyId, messageId, sourcePeerId, importKey }) {
  const id = Number(messageId)
  const key = String(importKey || '').trim()
  if (!Number.isSafeInteger(id) || id <= 0 || !key) return false
  const story = String(storyId)
  const peer = String(sourcePeerId || '').trim()
  const canonicalKey = peer ? story + ':' + peer + ':' + String(id) : story + ':' + String(id)
  const legacyKey = story + ':' + String(id)
  const isStablePeer = /^-100\d+$/.test(peer)
  // Pre-mapping rows used story_id:message_id. Accept only that exact legacy
  // key when the row now carries a valid immutable channel peer ID.
  return key !== canonicalKey && !(isStablePeer && key === legacyKey)
}
