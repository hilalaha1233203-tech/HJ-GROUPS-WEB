import { supabase } from '../supabase'
import { normalizeStoryAnalyticsId } from './analyticsIdentity.js'

export { normalizeStoryAnalyticsId } from './analyticsIdentity.js'

const SESSION_KEY = 'hj_analytics_session_id'
const sentKeys = new Set()
const inFlightKeys = new Set()

function getAnonymousSessionId() {
  if (typeof window === 'undefined') return null
  try {
    const existing = window.localStorage.getItem(SESSION_KEY)
    if (existing) return existing
    const randomPart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('')
    const id = `hj_${randomPart}`
    window.localStorage.setItem(SESSION_KEY, id)
    return id
  } catch {
    return null
  }
}

async function getAnalyticsIdentity() {
  try {
    const { data } = await supabase.auth.getSession()
    const session = data?.session
    const userId = session?.user?.id || null
    const isAdmin = String(session?.user?.app_metadata?.role || '').toLowerCase() === 'admin'
    return userId
      ? { user_id: userId, session_id: null, is_admin: isAdmin }
      : { user_id: null, session_id: getAnonymousSessionId(), is_admin: false }
  } catch {
    return { user_id: null, session_id: getAnonymousSessionId() }
  }
}

export async function trackUserActivity(eventType, payload = {}, dedupeKey = null) {
  if (!eventType) return false
  const key = dedupeKey ? `${eventType}:${dedupeKey}` : null
  if (key && (sentKeys.has(key) || inFlightKeys.has(key))) return false
  if (key) inFlightKeys.add(key)

  try {
    const identity = await getAnalyticsIdentity()
    if (identity.is_admin) return false
    if (!identity.user_id && !identity.session_id) return false

    const row = {
      user_id: identity.user_id ?? null,
      session_id: identity.session_id ?? null,
      event_type: eventType,
      story_id: eventType === 'story_view'
        ? normalizeStoryAnalyticsId(payload.story_id)
        : (payload.story_id ?? null),
      episode_id: payload.episode_id ?? null,
      book_id: payload.book_id ?? null,
      video_story_id: payload.video_story_id ?? null,
      video_episode_id: payload.video_episode_id ?? null,
      access_type: payload.access_type ?? null,
      metadata: payload.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
    }

    const { error } = await supabase.from('user_activity').insert(row)
    if (error) {
      console.warn('[HJ GROUPS] Analytics event was not recorded:', error.message)
      return false
    }

    if (key) sentKeys.add(key)
    return true
  } catch (error) {
    console.warn('[HJ GROUPS] Analytics event failed safely:', error)
    return false
  } finally {
    if (key) inFlightKeys.delete(key)
  }
}

export function getAnalyticsSessionId() {
  return getAnonymousSessionId()
}

export async function linkAnalyticsSessionToUser() {
  const sessionId = getAnonymousSessionId()
  if (!sessionId) return false

  try {
    const { data: { session } = {} } = await supabase.auth.getSession()
    if (!session?.user?.id) return false
    if (String(session.user.app_metadata?.role || '').toLowerCase() === 'admin') return false

    const response = await fetch('/api/analytics/link-session', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + session.access_token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ session_id: sessionId }),
      cache: 'no-store',
    })

    if (!response.ok) {
      let payload = null
      try { payload = await response.json() } catch {}
      console.warn(
        '[HJ GROUPS] Analytics session link failed safely:',
        String(payload?.error || 'HTTP ' + response.status)
      )
      return false
    }

    const payload = await response.json().catch(() => null)
    return payload?.linked === true
  } catch (error) {
    console.warn('[HJ GROUPS] Analytics session link failed safely:', error)
    return false
  }
}
