import React, { useEffect, useMemo, useState } from 'react'

const SUPPORT_BOT = 'https://t.me/hjgroups_contact_bot'
const ISSUE_TYPES = [
  'Playback / Audio not playing',
  'Episode missing / unavailable',
  'Login / Account',
  'Premium / VIP / Payment',
  'Website / UI error',
  'Book / PDF / Video',
  'Other',
]

function getDeviceDetails() {
  return {
    page: window.location.href,
    time: new Date().toISOString(),
    device: navigator.userAgent,
    language: navigator.language || 'unknown',
  }
}

export default function SupportReportOverlay() {
  const [open, setOpen] = useState(false)
  const [issueType, setIssueType] = useState(ISSUE_TYPES[0])
  const [details, setDetails] = useState('')
  const [screenshot, setScreenshot] = useState(null)
  const [latestError, setLatestError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onError = (event) => {
      const message = String(event?.message || event?.error?.message || 'Unexpected website error').slice(0, 240)
      setLatestError(message)
      setStatus('An error was detected. You can report it to HJ GROUPS Support.')
    }
    const onRejection = (event) => {
      const message = String(event?.reason?.message || event?.reason || 'Unexpected background error').slice(0, 240)
      setLatestError(message)
      setStatus('A background error was detected. You can report it to HJ GROUPS Support.')
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  const reportText = useMemo(() => {
    const device = getDeviceDetails()
    return [
      'HJ GROUPS — SUPPORT REPORT',
      'Issue: ' + issueType,
      'Details: ' + (details.trim() || 'Not provided'),
      'Detected error: ' + (latestError || 'Not captured'),
      'Page: ' + device.page,
      'Time (UTC): ' + device.time,
      'Language: ' + device.language,
      'Device/Browser: ' + device.device,
    ].join('\n')
  }, [issueType, details, latestError])

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setStatus('')
    try {
      const files = screenshot ? [screenshot] : []
      const canShareFiles = files.length && navigator.canShare?.({ files })
      if (navigator.share && (!files.length || canShareFiles)) {
        await navigator.share({
          title: 'HJ GROUPS Support Report',
          text: reportText,
          ...(canShareFiles ? { files } : {}),
        })
        setStatus('Share sheet opened. Select @hjgroups_contact_bot and tap Send.')
        setOpen(false)
        return
      }
      try {
        await navigator.clipboard.writeText(reportText)
      } catch {
        const input = document.createElement('textarea')
        input.value = reportText
        input.setAttribute('readonly', '')
        input.style.position = 'fixed'
        input.style.opacity = '0'
        document.body.appendChild(input)
        input.select()
        document.execCommand('copy')
        input.remove()
      }
      window.location.href = SUPPORT_BOT
      setStatus(screenshot
        ? 'Report copied. In Telegram, open the bot, paste the report and attach your selected screenshot.'
        : 'Report copied. In Telegram, open the bot, paste the report and tap Send.')
    } catch (error) {
      if (error?.name !== 'AbortError') setStatus('Could not open the share sheet. Please try again or open the support bot directly.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <style>{`
        .hj-support-launcher{position:fixed;right:16px;bottom:calc(88px + env(safe-area-inset-bottom));z-index:2200;display:flex;align-items:center;gap:9px;padding:11px 15px;border:1px solid rgba(124,131,255,.5);border-radius:999px;background:#111629;color:#fff;box-shadow:0 10px 34px #0009;font-weight:700;font-size:13px}
        .hj-support-dot{width:8px;height:8px;border-radius:50%;background:#7c83ff;box-shadow:0 0 0 4px #7c83ff22}
        .hj-support-toast{position:fixed;right:14px;bottom:calc(145px + env(safe-area-inset-bottom));z-index:2201;max-width:min(360px,calc(100vw - 28px));padding:12px 14px;border:1px solid #7c83ff66;border-radius:13px;background:#111629;color:#fff;box-shadow:0 12px 35px #0009;font-size:12px;line-height:1.5}
        .hj-support-backdrop{position:fixed;inset:0;z-index:2300;display:grid;place-items:center;padding:16px;background:#02030bd9}
        .hj-support-modal{width:min(480px,100%);max-height:90dvh;overflow:auto;padding:20px;border:1px solid #343b61;border-radius:18px;background:#0d1120;color:#f7f8ff;box-shadow:0 25px 80px #000b}
        .hj-support-modal h2{margin:0 0 6px;font-size:21px}.hj-support-modal p{margin:0 0 16px;color:#a9aec3;font-size:13px;line-height:1.5}
        .hj-support-modal label{display:block;margin:13px 0 6px;color:#cbd0e7;font-size:12px;font-weight:700}
        .hj-support-modal select,.hj-support-modal textarea,.hj-support-modal input[type=file]{width:100%;padding:11px;border:1px solid #343b61;border-radius:10px;background:#080b15;color:#fff}
        .hj-support-modal textarea{min-height:105px;resize:vertical}.hj-support-actions{display:flex;gap:9px;margin-top:16px}.hj-support-actions button{flex:1;padding:12px;border-radius:10px;border:1px solid #444b70;background:#171d33;color:#fff;font-weight:700}.hj-support-actions button[type=submit]{background:#7c83ff;color:#090a14;border-color:#7c83ff}
        .hj-support-status{margin-top:12px;padding:10px;border-radius:9px;background:#171d33;color:#dce0ff;font-size:12px;line-height:1.5}
        @media(max-width:520px){.hj-support-launcher{right:12px;bottom:calc(82px + env(safe-area-inset-bottom));padding:10px 13px}.hj-support-modal{padding:16px}}
      `}</style>
      {status && !open && (
        <div className="hj-support-toast" role="status">
          {status}
          <button type="button" onClick={() => setStatus('')} aria-label="Dismiss" style={{float:'right',marginLeft:8,background:'none',border:0,color:'#fff'}}>✕</button>
        </div>
      )}
      <button className="hj-support-launcher" type="button" onClick={() => setOpen(true)} aria-label="Report a problem to HJ GROUPS Support">
        <span className="hj-support-dot" /> {latestError ? 'Report an Error' : 'Report a Problem'}
      </button>
      {open && (
        <div className="hj-support-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}>
          <form className="hj-support-modal" onSubmit={submit} aria-label="HJ GROUPS support report">
            <h2>Report a Problem</h2>
            <p>Issue details and page/device information will be added automatically. You can attach a screenshot before sending it to our Telegram support bot.</p>
            <label htmlFor="hj-support-type">Issue type</label>
            <select id="hj-support-type" value={issueType} onChange={(event) => setIssueType(event.target.value)}>
              {ISSUE_TYPES.map((item) => <option key={item}>{item}</option>)}
            </select>
            <label htmlFor="hj-support-details">Describe the issue</label>
            <textarea id="hj-support-details" value={details} onChange={(event) => setDetails(event.target.value)} placeholder="Example: Episode 25 loads but audio does not start…" maxLength={2000} />
            <label htmlFor="hj-support-shot">Screenshot (optional, max 8 MB)</label>
            <input id="hj-support-shot" type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => {
              const file = event.target.files?.[0] || null
              if (file && file.size > 8 * 1024 * 1024) {
                setScreenshot(null)
                event.target.value = ''
                setStatus('Screenshot must be 8 MB or smaller.')
                return
              }
              setScreenshot(file)
              setStatus('')
            }} />
            {latestError && <div className="hj-support-status">Detected error: {latestError}</div>}
            <div className="hj-support-actions">
              <button type="button" onClick={() => setOpen(false)}>Cancel</button>
              <button type="submit" disabled={busy}>{busy ? 'Preparing…' : 'Send to Telegram'}</button>
            </div>
            {status && <div className="hj-support-status" role="status">{status}</div>}
            <p style={{marginTop:12,marginBottom:0}}>Telegram: <a href={SUPPORT_BOT} target="_blank" rel="noreferrer" style={{color:'#aeb4ff'}}>@hjgroups_contact_bot</a></p>
          </form>
        </div>
      )}
    </>
  )
}
