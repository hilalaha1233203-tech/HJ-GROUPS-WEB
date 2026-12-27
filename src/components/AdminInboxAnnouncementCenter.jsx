import { useState } from 'react'
import { supabase } from '../supabase'

export default function AdminInboxAnnouncementCenter() {
  const [kind, setKind] = useState('announcement')
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [targetUrl, setTargetUrl] = useState('/')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')

  const send = async () => {
    setResult('')
    if (!title.trim() || !message.trim()) { setResult('Enter a title and message before sending.'); return }
    setBusy(true)
    try {
      const { data: { session } = {} } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Admin session is required.')
      const response = await fetch('/api/admin/inbox/send', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, title, message, targetUrl }) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || 'Inbox announcement failed.')
      setResult('✓ Inbox message delivered to ' + data.sent + ' of ' + data.targetedUsers + ' accounts.')
      setTitle('')
      setMessage('')
    } catch (error) { setResult(String(error?.message || 'Inbox announcement failed.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="admin-settings-card admin-settings-wide web-push-admin-card">
      <div className="admin-settings-card-head"><div><small>ACCOUNT INBOX</small><h3>📬 User Inbox Announcements</h3></div><span>📢</span></div>
      <p className="admin-settings-note">Send a persistent in-app message to all registered accounts. Users can read it later in Account → Inbox; browser push permission is not required.</p>
      <div className="admin-settings-form-grid">
        <label>Message type<select value={kind} onChange={(event) => setKind(event.target.value)}><option value="announcement">Announcement</option><option value="promotion">Promotion</option><option value="account_update">Account update</option></select></label>
        <label>Open page after tapping (optional)<input value={targetUrl} onChange={(event) => setTargetUrl(event.target.value)} placeholder="/" /></label>
        <label className="admin-settings-field-wide">Title<input maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="HJ GROUPS update" /></label>
        <label className="admin-settings-field-wide">Message<textarea maxLength={2000} rows={4} value={message} onChange={(event) => setMessage(event.target.value)} placeholder="Write an important update for all users…" /></label>
      </div>
      {result && <div className="admin-settings-save-status saved" role="status">{result}</div>}
      <button type="button" className="admin-submit" onClick={send} disabled={busy}>{busy ? 'Sending…' : '📢 Send to all users'}</button>
    </div>
  )
}
