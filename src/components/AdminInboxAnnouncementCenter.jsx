import { useState } from 'react'
import { supabase } from '../supabase'

export default function AdminInboxAnnouncementCenter() {
  const [kind, setKind] = useState('announcement')
  const [title, setTitle] = useState('')
  const [message, setMessage] = useState('')
  const [targetUrl, setTargetUrl] = useState('/')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [partialFailure, setPartialFailure] = useState(false)

  const updateDraft = (setter, value) => {
    setter(value)
    setConfirming(false)
    setConfirmed(false)
    setResult('')
    if (!partialFailure) setPartialFailure(false)
  }

  const review = () => {
    setResult('')
    if (partialFailure) {
      setResult('A previous announcement was partially delivered. Refresh this Admin page and verify the delivery before starting another announcement.')
      return
    }
    if (!title.trim() || !message.trim()) {
      setResult('Enter a title and message before reviewing.')
      return
    }
    setConfirming(true)
    setConfirmed(false)
  }

  const send = async () => {
    if (!confirming || !confirmed) return
    setResult('')
    setBusy(true)
    try {
      const { data: { session } = {} } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Admin session is required.')
      const response = await fetch('/api/admin/inbox/send', { method: 'POST', headers: { Authorization: 'Bearer ' + session.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, title, message, targetUrl }) })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        if (Number(data.sent) > 0) {
          setPartialFailure(true)
          setConfirming(false)
          setConfirmed(false)
          throw new Error(data.error || ('Announcement partially delivered to ' + data.sent + ' accounts. Refresh this Admin page and verify delivery before sending anything else.'))
        }
        throw new Error(data.error || 'Inbox announcement failed.')
      }
      setResult('✓ Inbox message delivered to ' + data.sent + ' of ' + data.targetedUsers + ' accounts.')
      setTitle('')
      setMessage('')
      setConfirming(false)
      setConfirmed(false)
    } catch (error) { setResult(String(error?.message || 'Inbox announcement failed.')) }
    finally { setBusy(false) }
  }

  return (
    <div className="admin-settings-card admin-settings-wide web-push-admin-card">
      <div className="admin-settings-card-head"><div><small>ACCOUNT INBOX</small><h3>📬 User Inbox Announcements</h3></div><span>📢</span></div>
      <p className="admin-settings-note">Send a persistent in-app message to all registered accounts. Users can read it later in Account → Inbox; browser push permission is not required.</p>
      <div className="admin-settings-form-grid">
        <label>Message type<select value={kind} onChange={(event) => updateDraft(setKind, event.target.value)}><option value="announcement">Announcement</option><option value="promotion">Promotion</option><option value="account_update">Account update</option></select></label>
        <label>Open page after tapping (optional)<input value={targetUrl} onChange={(event) => updateDraft(setTargetUrl, event.target.value)} placeholder="/" /></label>
        <label className="admin-settings-field-wide">Title<input maxLength={120} value={title} onChange={(event) => updateDraft(setTitle, event.target.value)} placeholder="HJ GROUPS update" /></label>
        <label className="admin-settings-field-wide">Message<textarea maxLength={2000} rows={4} value={message} onChange={(event) => updateDraft(setMessage, event.target.value)} placeholder="Write an important update for all users…" /></label>
      </div>
      {confirming && (
        <div className="admin-settings-note" role="group" aria-label="Review inbox announcement">
          <strong>Review before sending</strong>
          <p><b>Audience:</b> All registered, non-anonymous accounts (maximum 5,000).</p>
          <p><b>Type:</b> {kind.replaceAll('_', ' ')}</p>
          <p><b>Title:</b> {title}</p>
          <p><b>Message:</b> {message}</p>
          <p><b>Open page:</b> {targetUrl || '/'}</p>
          <p>The exact recipient count is returned after delivery. This review step does not send a message or query the user list.</p>
          <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I confirm that this message should be sent to every account in the audience above.</label>
        </div>
      )}
      {result && <div className="admin-settings-save-status saved" role="status">{result}</div>}
      {confirming ? (
        <div className="admin-settings-form-grid">
          <button type="button" className="secondary-btn" onClick={() => { setConfirming(false); setConfirmed(false) }} disabled={busy}>Cancel review</button>
          <button type="button" className="admin-submit" onClick={send} disabled={busy || !confirmed}>{busy ? 'Sending…' : 'Confirm & send to all users'}</button>
        </div>
      ) : (
        <button type="button" className="admin-submit" onClick={review} disabled={busy || partialFailure}>Review announcement</button>
      )}
    </div>
  )
}
