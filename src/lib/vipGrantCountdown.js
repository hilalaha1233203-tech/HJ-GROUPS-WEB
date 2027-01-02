export function getVipAccessCountdown({
  hasVipAccess = false,
  vipAccessExpiresAt = null,
  contentGrants = [],
  contentType = '',
  storyId = null,
  episodeNumber = null,
  nowMs = Date.now(),
} = {}) {
  const expiries = []
  if (hasVipAccess) {
    if (vipAccessExpiresAt == null || vipAccessExpiresAt === '') return { kind: 'lifetime', expiresAt: null }
    const globalExpiry = Date.parse(vipAccessExpiresAt)
    if (Number.isFinite(globalExpiry) && globalExpiry > nowMs) expiries.push(globalExpiry)
  }

  const type = String(contentType || '').toLowerCase()
  const story = storyId == null ? '' : String(storyId)
  const episode = Number(episodeNumber)
  for (const grant of Array.isArray(contentGrants) ? contentGrants : []) {
    const startsAt = Date.parse(grant?.starts_at || '')
    if (grant?.revoked_at || !Number.isFinite(startsAt) || startsAt > nowMs) continue

    let matches = false
    if (grant.scope_type === 'all') matches = true
    else if (grant.scope_type === 'type') matches = grant.content_type === type
    else if (grant.content_type === type && String(grant.story_id) === story) {
      if (grant.scope_type === 'story') matches = true
      else if (grant.scope_type === 'episodes') {
        matches = Number.isInteger(episode) && Array.isArray(grant.episode_numbers) && grant.episode_numbers.some((value) => Number(value) === episode)
      } else if (grant.scope_type === 'range') {
        matches = Number.isInteger(episode) && episode >= Number(grant.episode_start_number) && episode <= Number(grant.episode_end_number)
      }
    }
    if (!matches) continue
    if (grant.expires_at == null || grant.expires_at === '') return { kind: 'lifetime', expiresAt: null }
    const expiresAt = Date.parse(grant.expires_at)
    if (Number.isFinite(expiresAt) && expiresAt > nowMs) expiries.push(expiresAt)
  }

  if (!expiries.length) return null
  return { kind: 'timed', expiresAt: Math.max(...expiries) }
}


export const MAX_VIP_EXPIRY_TIMER_DELAY_MS = 2147483647

export function getVipExpiryTimerDelay(expiresAt, nowMs = Date.now()) {
  const expiry = typeof expiresAt === 'number' ? expiresAt : Date.parse(expiresAt || '')
  if (!Number.isFinite(expiry)) return null
  return Math.min(Math.max(0, expiry - nowMs), MAX_VIP_EXPIRY_TIMER_DELAY_MS)
}
