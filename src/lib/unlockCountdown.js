export function getActiveUnlockExpiry(key, nowMs = Date.now()) {
  if (!key || typeof window === 'undefined') return null
  try {
    const stored = JSON.parse(window.localStorage.getItem('hj_ads_unlock_expiries_v1') || '{}')
    const expiry = Number(stored?.[String(key)])
    return Number.isFinite(expiry) && expiry > nowMs ? expiry : null
  } catch {
    return null
  }
}

export function formatUnlockTimeRemaining(expiresAt, nowMs = Date.now()) {
  const expiry = Number(expiresAt)
  if (!Number.isFinite(expiry)) return ''
  const remainingSeconds = Math.ceil((expiry - nowMs) / 1000)
  if (remainingSeconds <= 0) return ''
  const hours = Math.floor(remainingSeconds / 3600)
  const minutes = Math.floor((remainingSeconds % 3600) / 60)
  const seconds = remainingSeconds % 60
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, '0')).join(':')
}
