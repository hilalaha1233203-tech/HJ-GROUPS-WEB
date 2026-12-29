import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../supabase'

function formatDate(value) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Just now'
}

export default function AccountInbox({ user, mode = 'page', onOpen }) {
  const [messages, setMessages] = useState([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [popupVisible, setPopupVisible] = useState(false)
  const loadedForRef = useRef('')

  const load = useCallback(async (offset = 0) => {
    if (!user?.id) { loadedForRef.current = ''; setPopupVisible(false); return }
    setBusy(true)
    setError('')
    try {
      const { data: { session } = {} } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Sign in to view your inbox.')
      const response = await fetch('/api/inbox?offset=' + String(offset), { headers: { Authorization: 'Bearer ' + session.access_token }, cache: 'no-store' })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Inbox could not be loaded.')
      const pageMessages = Array.isArray(payload.messages) ? payload.messages : []
      setMessages((current) => offset > 0 ? [...current, ...pageMessages] : pageMessages)
      setHasMore(payload.hasMore === true)
      if (offset === 0) setUnreadCount(Number(payload.unreadCount) || 0)
      if (mode === 'popup') {
        if (Number(payload.unreadCount) > 0 && loadedForRef.current !== user.id) setPopupVisible(true)
        if (!(Number(payload.unreadCount) > 0)) setPopupVisible(false)
      }
      loadedForRef.current = user.id
    } catch (loadError) { setError(String(loadError?.message || 'Inbox could not be loaded.')) }
    finally { setBusy(false) }
  }, [user, mode])

  useEffect(() => {
    const timer = window.setTimeout(() => { void load() }, 0)
    return () => window.clearTimeout(timer)
  }, [load])

  useEffect(() => {
    const handleInboxUpdated = () => { void load(0) }
    window.addEventListener('hj-inbox-updated', handleInboxUpdated)
    return () => window.removeEventListener('hj-inbox-updated', handleInboxUpdated)
  }, [load])

  const markRead = async (ids) => {
    if (!ids.length || !user?.id) return
    try {
      const { data: { session } = {} } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Your session has expired. Sign in again.')
      const response = await fetch('/api/inbox', { method: 'PATCH', headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }) })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(payload.error || 'Could not mark messages as read.')
      const readSet = new Set(ids)
      setMessages((current) => current.map((item) => readSet.has(item.id) ? { ...item, read_at: new Date().toISOString() } : item))
      setUnreadCount((current) => Math.max(0, current - (Number(payload.markedRead) || ids.length)))
      window.dispatchEvent(new Event('hj-inbox-updated'))
    } catch (markError) { setError(String(markError?.message || 'Could not update inbox.')) }
  }

  if (!user?.id) return null
  if (mode === 'popup') {
    if (!popupVisible) return null
    const first = messages.find((item) => !item.read_at)
    return (
      <aside className="hj-inbox-login-notice" role="status" aria-live="polite">
        <div className="hj-inbox-login-head"><strong>📬 HJ GROUPS Inbox</strong><button type="button" onClick={() => setPopupVisible(false)} aria-label="Close inbox notice">×</button></div>
        <p>You have {unreadCount} unread {unreadCount === 1 ? 'message' : 'messages'}.</p>
        {first && <div className="hj-inbox-login-preview"><strong>{first.title}</strong><span>{first.body}</span></div>}
        <div className="hj-inbox-actions"><button type="button" className="primary-btn" onClick={() => { setPopupVisible(false); onOpen?.() }}>Open Inbox</button><button type="button" className="secondary-btn" onClick={() => setPopupVisible(false)}>Later</button></div>
      </aside>
    )
  }

  return (
    <section className="hj-account-inbox" aria-labelledby="hj-account-inbox-title">
      <div className="hj-account-inbox-head"><div><small>ACCOUNT MESSAGES</small><h2 id="hj-account-inbox-title">📬 Inbox</h2><p>VIP access updates and important HJ GROUPS announcements.</p></div><div className="hj-inbox-count">{unreadCount} unread</div></div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="hj-inbox-actions"><button type="button" className="secondary-btn" onClick={() => void load(0)} disabled={busy}>{busy ? 'Refreshing…' : '↻ Refresh'}</button></div>
      {busy && !messages.length ? <p className="hj-inbox-empty">Loading messages…</p> : messages.length ? (
        <div className="hj-inbox-list">
          {messages.map((item) => (
            <article className={'hj-inbox-message' + (item.read_at ? '' : ' unread')} key={item.id}>
              <div className="hj-inbox-message-head"><strong>{item.title}</strong>{!item.read_at && <span>NEW</span>}</div>
              <p>{item.body}</p>
              {item.metadata?.accessSummary && <small className="hj-inbox-meta">Access: {item.metadata.accessSummary}</small>}
              {(item.metadata?.lifetime || item.metadata?.expiresAt) && <small className="hj-inbox-meta">{item.metadata.lifetime ? 'Lifetime access' : 'Access expiry: ' + formatDate(item.metadata.expiresAt)}</small>}
              {item.metadata?.targetUrl && <small className="hj-inbox-meta"><button type="button" onClick={() => window.location.assign(item.metadata.targetUrl)}>Open related page →</button></small>}
              <div className="hj-inbox-message-foot"><time>{formatDate(item.created_at)}</time>{!item.read_at && <button type="button" onClick={() => void markRead([item.id])}>Mark as read</button>}</div>
            </article>
          ))}
        </div>
      ) : <div className="hj-inbox-empty"><span>📭</span><strong>Your inbox is clear</strong><p>New VIP access messages and announcements will appear here.</p></div>}
      {hasMore && <div className="hj-inbox-actions"><button type="button" className="secondary-btn" onClick={() => void load(messages.length)} disabled={busy}>{busy ? 'Loading…' : 'Load older messages'}</button></div>}
    </section>
  )
}
