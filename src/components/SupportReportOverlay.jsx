import { useEffect, useState } from 'react'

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

function safeText(value, maxLength = 240) {
  return String(value ?? '')
    .replace(/(access[_-]?token|refresh[_-]?token|authorization|ticket|session|access[_-]?hash|api[_-]?hash|bot[_-]?token)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => {
      try {
        const url = new URL(raw)
        return url.origin + url.pathname
      } catch {
        return raw.split('?')[0]
      }
    })
    .slice(0, maxLength)
}

function sanitizeDiagnostic(value) {
  if (!value || typeof value !== 'object') return null
  const textFields = [
    'event', 'at', 'storyId', 'storyTitle', 'episodeId', 'episodeNumber',
    'episodeTitle', 'telegramMessageId', 'sourcePeerId', 'sourceDocumentId',
    'sourceMimeType', 'sourceFileName', 'sourceFileUniqueId', 'sourceMappingStatus',
    'sourceMappingUpdatedAt', 'sourceMappingError', 'mediaType', 'accessType',
    'mediaPath', 'mediaErrorMessage', 'errorName', 'errorMessage', 'requestId',
    'visibility', 'playbackTraceId', 'mediaTicket.contentType', 'mediaTicket.requestId',
  ]
  const numberFields = [
    'mediaErrorCode', 'sourceFileSize', 'networkState', 'readyState', 'currentTime', 'duration', 'mediaResponseStatus', 'mediaTransferSize', 'mediaEncodedBodySize', 'mediaTicket.status',
  ]
  const result = {}
  for (const key of textFields) {
    if (value[key] !== undefined && value[key] !== null && value[key] !== '') {
      result[key] = safeText(value[key], key === 'mediaPath' ? 180 : 160)
    }
  }
  for (const key of numberFields) {
    if (value[key] !== null && value[key] !== undefined && value[key] !== '' && Number.isFinite(Number(value[key]))) result[key] = Number(value[key])
  }
  for (const key of ['paused', 'ended', 'online', 'sourceAccessHashPresent']) {
    if (typeof value[key] === 'boolean') result[key] = value[key]
  }
  if (value.mediaTicket && typeof value.mediaTicket === 'object') {
    result.mediaTicket = {
      status: Number.isFinite(Number(value.mediaTicket.status)) ? Number(value.mediaTicket.status) : null,
      ok: typeof value.mediaTicket.ok === 'boolean' ? value.mediaTicket.ok : null,
      contentType: safeText(value.mediaTicket.contentType || '', 120) || null,
      requestId: safeText(value.mediaTicket.requestId || '', 120) || null,
    }
  }
  if (Array.isArray(value.buffered)) {
    result.buffered = value.buffered.slice(0, 4).map((range) => ({
      start: Number(Number(range.start).toFixed(2)),
      end: Number(Number(range.end).toFixed(2)),
    }))
  }
  return result
}

function getDeviceDetails() {
  return {
    page: window.location.origin + window.location.pathname,
    time: new Date().toISOString(),
    device: safeText(navigator.userAgent, 260),
    platform: safeText(navigator.userAgentData?.platform || navigator.platform || 'unknown', 80),
    language: safeText(navigator.language || 'unknown', 40),
    online: navigator.onLine,
    viewport: window.innerWidth + 'x' + window.innerHeight,
  }
}

export default function SupportReportOverlay() {
  const [open, setOpen] = useState(false)
  const [issueType, setIssueType] = useState(ISSUE_TYPES[0])
  const [details, setDetails] = useState('')
  const [latestError, setLatestError] = useState('')
  const [diagnostics, setDiagnostics] = useState([])
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const onError = (event) => {
      const message = safeText(event?.message || event?.error?.message || 'Unexpected website error', 240)
      setLatestError(message)
      setStatus('A browser error was detected. You can report it to HJ GROUPS Support.')
    }
    const onRejection = (event) => {
      const message = safeText(event?.reason?.message || event?.reason || 'Unexpected background error', 240)
      setLatestError(message)
      setStatus('A background error was detected. You can report it to HJ GROUPS Support.')
    }
    const onPlaybackDiagnostic = (event) => {
      const diagnostic = sanitizeDiagnostic(event?.detail)
      if (!diagnostic) return
      setDiagnostics((previous) => [...previous.slice(-19), diagnostic])
      if (['error', 'play_rejected', 'media_load_failed', 'source_resolve_failed', 'stalled'].includes(diagnostic.event)) {
        setLatestError(safeText(
          diagnostic.errorMessage || diagnostic.mediaErrorMessage ||
          diagnostic.event + (diagnostic.mediaErrorCode ? ' (media error ' + diagnostic.mediaErrorCode + ')' : ''),
          240,
        ))
        setStatus('A playback problem was detected. The report will include story, episode and Telegram source details.')
      }
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    window.addEventListener('hj-playback-diagnostic', onPlaybackDiagnostic)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
      window.removeEventListener('hj-playback-diagnostic', onPlaybackDiagnostic)
    }
  }, [])

  const buildReportText = () => {
    const device = getDeviceDetails()
    const current = diagnostics[diagnostics.length - 1] || {}
    const playerState = {
      mediaErrorCode: current.mediaErrorCode ?? null,
      mediaErrorMessage: current.mediaErrorMessage || null,
      networkState: current.networkState ?? null,
      readyState: current.readyState ?? null,
      paused: current.paused ?? null,
      ended: current.ended ?? null,
      currentTime: current.currentTime ?? null,
      duration: current.duration ?? null,
      buffered: current.buffered || [],
      online: current.online ?? device.online,
    }
    const recentEvents = diagnostics.slice(-10).map((item) => JSON.stringify(item))
    const report = [
      'HJ GROUPS — SUPPORT REPORT',
      'Issue: ' + issueType,
      'User description: ' + safeText(details.trim() || 'Not provided', 900),
      'Story title: ' + safeText(current.storyTitle || 'Not captured', 140),
      'Story ID: ' + safeText(current.storyId || 'Not captured', 100),
      'Episode DB ID: ' + safeText(current.episodeId || 'Not captured', 80),
      'Episode number: ' + safeText(current.episodeNumber || 'Not captured', 40),
      'Episode title: ' + safeText(current.episodeTitle || 'Not captured', 180),
      'Telegram message ID: ' + safeText(current.telegramMessageId || 'Not captured', 60),
      'Telegram source peer ID: ' + safeText(current.sourcePeerId || 'Not captured', 60),
      'Telegram document ID: ' + safeText(current.sourceDocumentId || 'Not captured', 100),
      'Source file size: ' + safeText(current.sourceFileSize ?? 'Not captured', 40),
      'Source MIME / file name: ' + safeText(current.sourceMimeType || 'Not captured', 60) + ' / ' + safeText(current.sourceFileName || 'Not captured', 120),
      'Source file unique ID: ' + safeText(current.sourceFileUniqueId || 'Not captured', 100),
      'Source mapping status / updated: ' + safeText(current.sourceMappingStatus || 'Not captured', 80) + ' / ' + safeText(current.sourceMappingUpdatedAt || 'Not captured', 80),
      'Source mapping error: ' + safeText(current.sourceMappingError || 'None captured', 160),
      'Access hash present (value withheld): ' + (current.sourceAccessHashPresent === true ? 'yes' : current.sourceAccessHashPresent === false ? 'no' : 'not captured'),
      'Media type / access: ' + safeText(current.mediaType || 'unknown', 30) + ' / ' + safeText(current.accessType || 'unknown', 50),
      'Media route: ' + safeText(current.mediaPath || 'Not captured', 180),
      'Worker request ID: ' + safeText(current.requestId || 'Not captured', 100),
      'Media ticket status / content type: ' + safeText(current.mediaTicket?.status ?? 'Not captured', 20) + ' / ' + safeText(current.mediaTicket?.contentType || 'Not captured', 120),
      'Media ticket request ID: ' + safeText(current.mediaTicket?.requestId || 'Not captured', 120),
      'Media stream response status: ' + safeText(current.mediaResponseStatus ?? 'Not exposed by browser', 30),
      'Media stream transfer / encoded bytes: ' + safeText(current.mediaTransferSize ?? 'Not exposed', 30) + ' / ' + safeText(current.mediaEncodedBodySize ?? 'Not exposed', 30),
      'Playback trace ID: ' + safeText(current.playbackTraceId || 'Not captured', 80),
      'Player state: ' + JSON.stringify(playerState),
      'Latest playback event: ' + safeText(current.event || 'Not captured', 40),
      'Detected browser error: ' + safeText(latestError || 'Not captured', 240),
      'Page: ' + device.page,
      'Time (UTC): ' + device.time,
      'Online: ' + device.online,
      'Viewport: ' + device.viewport,
      'Platform: ' + device.platform,
      'Language: ' + device.language,
      'Device/Browser: ' + device.device,
      'Recent playback events:',
      ...(recentEvents.length ? recentEvents : ['No playback events captured']),
    ].join('\n')
    return report.slice(0, 3800)
  }

  const submit = async (event) => {
    event.preventDefault()
    setBusy(true)
    setStatus('')
    try {
      const reportText = buildReportText()
      // Prefer Android's native share chooser so the user can select Telegram
      // and choose the intended Telegram account/chat. Nothing is sent automatically.
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({
            title: 'HJ GROUPS Support Report',
            text: reportText,
          })
          setOpen(false)
          setStatus('Share sheet opened. Select Telegram, choose the account/chat, review the report and tap Send.')
          return
        } catch (shareError) {
          if (shareError?.name === 'AbortError') {
            setStatus('Share cancelled. Your report was not sent.')
            return
          }
        }
      }

      // Fallback for browsers without Web Share support or if the chooser fails.
      const telegramUrl = SUPPORT_BOT + '?text=' + encodeURIComponent(reportText)
      window.location.assign(telegramUrl)
      setOpen(false)
      setStatus('Telegram bot chat opened with the report ready. Review it and tap Send.')
    } catch {
      setStatus('Could not open Telegram. Please check that Telegram is installed and try again.')
    } finally {
      setBusy(false)
    }
  }

  const latestDiagnostic = diagnostics[diagnostics.length - 1]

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
        <span className="hj-support-dot" /> {latestError ? 'Report a Playback Error' : 'Report a Problem'}
      </button>
      {open && (
        <div className="hj-support-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false) }}>
          <form className="hj-support-modal" onSubmit={submit} aria-label="HJ GROUPS support report">
            <h2>Report a Problem</h2>

            {latestDiagnostic && (
              <div className="hj-support-status">
                Captured: {safeText(latestDiagnostic.storyTitle || 'Story', 80)} · Episode {safeText(latestDiagnostic.episodeNumber || '—', 20)} · Telegram message {safeText(latestDiagnostic.telegramMessageId || '—', 30)}
              </div>
            )}
            <label htmlFor="hj-support-type">Issue type</label>
            <select id="hj-support-type" value={issueType} onChange={(event) => setIssueType(event.target.value)}>
              {ISSUE_TYPES.map((item) => <option key={item}>{item}</option>)}
            </select>
            <label htmlFor="hj-support-details">Describe the issue</label>
            <textarea id="hj-support-details" value={details} onChange={(event) => setDetails(event.target.value)} placeholder="Example: Episode 25 loads but audio does not start…" maxLength={1200} />
            {latestError && <div className="hj-support-status">Detected error: {latestError}</div>}
            <div className="hj-support-actions">
              <button type="button" onClick={() => setOpen(false)}>Cancel</button>
              <button type="submit" disabled={busy}>{busy ? 'Preparing…' : 'Share with Telegram'}</button>
            </div>
            {status && <div className="hj-support-status" role="status">{status}</div>}
            <p style={{marginTop:12,marginBottom:0}}>Telegram: <a href={SUPPORT_BOT} target="_blank" rel="noreferrer" style={{color:'#aeb4ff'}}>@hjgroups_contact_bot</a></p>
          </form>
        </div>
      )}
    </>
  )
}
