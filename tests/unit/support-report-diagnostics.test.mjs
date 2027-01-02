import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { classifyPlaybackFailure } from '../../src/lib/playbackFailureClassification.js'

const app = fs.readFileSync('src/App.jsx', 'utf8')
const support = fs.readFileSync('src/components/SupportReportOverlay.jsx', 'utf8')

test('player diagnostics include story, episode, Telegram source and media state', () => {
  const start = app.indexOf('const emitPlaybackDiagnostic')
  const end = app.indexOf('const getMediaListenerIdentity', start)
  assert.ok(start >= 0 && end > start, 'playback diagnostic helper must exist')
  const helper = app.slice(start, end)
  for (const field of [
    'storyId', 'storyTitle', 'episodeId', 'episodeNumber', 'episodeTitle',
    'telegramMessageId', 'sourcePeerId', 'sourceDocumentId', 'sourceFileSize',
    'sourceMimeType', 'sourceFileName', 'sourceFileUniqueId', 'sourceMappingStatus',
    'sourceMappingUpdatedAt', 'sourceMappingError', 'sourceAccessHashPresent',
    'requestId', 'playbackTraceId', 'mediaType', 'accessType', 'mediaPath', 'mediaErrorCode',
    'networkState', 'readyState', 'paused', 'ended', 'currentTime', 'duration', 'buffered',
  ]) {
    assert.match(helper, new RegExp('\\b' + field + '\\b'), 'missing diagnostic field: ' + field)
  }
  assert.match(helper, /new CustomEvent\('hj-playback-diagnostic'/)
  assert.match(helper, /mediaUrl\.split\('\?'\)/)
  assert.match(helper, /getMediaResourceDiagnostics\(performance\.getEntriesByName\(mediaUrl\)\)/)
  assert.match(app, /import \{ getMediaResourceDiagnostics \} from '\.\/lib\/mediaResourceDiagnostics\.js'/)
  const detailStart = helper.indexOf('const detail = {')
  const detailEnd = helper.indexOf('\n    }', detailStart)
  assert.ok(detailStart >= 0 && detailEnd > detailStart, 'diagnostic detail object must exist')
  const detail = helper.slice(detailStart, detailEnd)
  assert.doesNotMatch(detail, /(?:telegram_)?source_access_hash\s*[:=]|(?:source)?accessHash\s*[:=]|\bticket\s*[:=]|\bauthorization\s*[:=]/i)
  assert.match(helper, /const sourceMetadataValue = episode\.telegram_source_access_hash/)
  assert.match(detail, /sourceAccessHashPresent:\s*sourceMetadataValue == null \? null : Boolean\(sourceMetadataValue\)/)
})

test('audio and video emit buffering, failure and playback lifecycle events', () => {
  for (const eventName of ['onLoadStart', 'onCanPlay', 'onPlaying', 'onWaiting', 'onStalled']) {
    assert.ok(app.includes(eventName + '={handleMediaDiagnostic}'), 'missing media event: ' + eventName)
  }
  assert.match(app, /onError=\{handleMediaError\}/)
  assert.match(app, /const handleMediaError = \(event\) =>/)
  assert.match(app, /handleMediaDiagnostic\(event\)/)
  assert.match(app, /emitPlaybackDiagnostic\('play_rejected'/)
  assert.match(app, /emitPlaybackDiagnostic\('source_resolve_failed'/)
  assert.match(app, /emitPlaybackDiagnostic\('pause'/)
})

test('support report includes exact content identity and a bounded playback event trail', () => {
  for (const field of [
    'Story ID:', 'Episode DB ID:', 'Episode number:', 'Telegram message ID:',
    'Telegram source peer ID:', 'Telegram document ID:', 'Source file size:',
    'Source MIME / file name:', 'Source file unique ID:', 'Source mapping status / updated:',
    'Access hash present (value withheld):', 'Media route:', 'Worker request ID:', 'Playback trace ID:',
    'Player state:', 'Recent playback events:',
  ]) assert.ok(support.includes(field), 'missing support report field: ' + field)
  assert.match(support, /diagnostics\.slice\(-10\)/)
  assert.match(support, /report\.slice\(0, 3800\)/)
  assert.match(support, /hj-playback-diagnostic/)
  assert.match(support, /'visibility', 'playbackTraceId'/)
  assert.match(support, /https:\/\/t\.me\/hjgroups_contact_bot/)
})

test('support report redacts sensitive URL query values and never serializes access hashes', () => {
  assert.match(support, /access\[_-\]\?hash/)
  assert.match(support, /authorization/)
  const start = support.indexOf('const buildReportText')
  const end = support.indexOf('const submit', start)
  const builder = support.slice(start, end)
  assert.doesNotMatch(builder, /current\.(?:sourceAccessHash|accessHash|telegram_source_access_hash)\b(?!Present)|bot_token/i)
  assert.match(builder, /current\.sourceAccessHashPresent/)
  assert.match(support, /window\.location\.origin \+ window\.location\.pathname/)
})

test('support report opens the native text share chooser and preserves explicit Telegram send', () => {
  assert.match(support, /typeof navigator\.share === 'function'/)
  assert.match(support, /title: 'HJ GROUPS Support Report'/)
  assert.match(support, /text: reportText/)
  assert.match(support, /shareError\?\.name === 'AbortError'/)
  assert.match(support, /Share cancelled\. Your report was not sent\./)
  assert.match(support, /SUPPORT_BOT \+ '\?text=' \+ encodeURIComponent\(reportText\)/)
  assert.match(support, /review the report and tap Send/)
  assert.doesNotMatch(support, /const \[screenshot, setScreenshot\]/)
  assert.doesNotMatch(support, /hj-support-shot/)
})


test('episode source startup is generation-guarded and React remains the single src owner', () => {
  const start = app.indexOf('const loadAndPlay =')
  const end = app.indexOf('const prepareEpisodePlayback =', start)
  assert.ok(start >= 0 && end > start, 'loadAndPlay helper must exist')
  const helper = app.slice(start, end)
  assert.match(helper, /runId = mediaResolveRunRef\.current/)
  assert.match(helper, /runId !== mediaResolveRunRef\.current/)
  assert.match(helper, /runId === mediaResolveRunRef\.current/)
  assert.match(helper, /const applySavedPosition = \(\) =>/)
  assert.match(helper, /media\.readyState >= HTMLMediaElement\.HAVE_METADATA/)
  assert.doesNotMatch(helper, /media\.load\(\)/)
  assert.match(helper, /savedPosition > 0/)
  assert.match(helper, /setCurrentTime\(target\)/)
  assert.doesNotMatch(helper, /media\.removeAttribute\('src'\)/)
  assert.doesNotMatch(helper, /media\.src\s*=\s*mediaSrc/)
  assert.match(app, /loadAndPlay\(episode, story, runId\)/)
})

test('support report UI does not show the verbose internal diagnostics disclaimer', () => {
  assert.doesNotMatch(support, /Story and episode IDs, Telegram peer\/message\/document mapping/)
  assert.doesNotMatch(support, /The access-hash value, MTProto session, media ticket and auth tokens/)
})


test('manual episode switches detach outgoing media before state change; next audio waits for resolution', () => {
  const helperStart = app.indexOf('const detachOutgoingMediaForEpisodeSwitch')
  const helperEnd = app.indexOf('const emitPlaybackDiagnostic', helperStart)
  assert.ok(helperStart >= 0 && helperEnd > helperStart, 'episode switch detach helper must exist')
  const helper = app.slice(helperStart, helperEnd)
  assert.match(helper, /outgoing\.pause\(\)/)
  assert.match(helper, /outgoing\.currentTime = 0/)
  assert.match(helper, /outgoing\.removeAttribute\('src'\)/)
  const selectStart = app.indexOf('const selectEpisode =')
  const selectEnd = app.indexOf('const selectNextAudioEpisode =', selectStart)
  const select = app.slice(selectStart, selectEnd)
  assert.ok(select.indexOf('detachOutgoingMediaForEpisodeSwitch({ preserveSource: mediaSessionTransitionRef.current })') < select.indexOf('setCurrentEpisode(episode)'), 'manual selection must detach before changing currentEpisode')
  const nextStart = app.indexOf('const selectNextAudioEpisode =')
  const nextEnd = app.indexOf('const nextEpisode =', nextStart)
  const nextAudio = app.slice(nextStart, nextEnd)
  assert.ok(nextAudio.indexOf('await resolveMediaSource') < nextAudio.indexOf('detachOutgoingMediaForEpisodeSwitch({ preserveSource: true })'), 'next audio must resolve before preserving the outgoing media source')
})


test('Back to Stories always restores the originating catalogue and guards against an empty story shell', () => {
  assert.match(app, /const targetPage = preDetailsPage === 'library' \? 'library' : 'home'/)
  assert.match(app, /replaceAppHistory\(targetPage === 'library' \? 'library' : 'home'\)/)
  assert.match(app, /page === 'story' && !selectedStory/)
})

test('media speed is isolated from Read Aloud TTS speed', () => {
  const start = app.indexOf('const changeSpeed =')
  const end = app.indexOf('const startSleepTimer', start)
  assert.ok(start >= 0 && end > start, 'media speed handler must exist')
  const handler = app.slice(start, end)
  assert.match(handler, /media\.playbackRate = nextSpeed/)
  assert.doesNotMatch(handler, /hj-tts-speed/)
  assert.doesNotMatch(handler, /activePlayerKind === 'readaloud'/)
  assert.doesNotMatch(app, /const onTtsSpeed = \(event\) => \{[\s\S]{0,180}setSpeed\(/)
})

test('stalled media is monitored and recovered without reloading the streaming source', () => {
  assert.match(app, /eventName !== 'stalled' && eventName !== 'waiting'/)
  assert.match(app, /}, 12000\)/)
  assert.doesNotMatch(app, /emitPlaybackDiagnostic\('stalled_timeout'/)
  assert.match(app, /media\.play\?\.\(\)\.catch\?\.\(\(\)\s*=>\s*\{\}\)/)
  assert.doesNotMatch(app.slice(app.indexOf('const handleMediaDiagnostic'), app.indexOf('const getMediaListenerIdentity')), /media\.load\(\)/)
})

test('playback failure classification never labels an online unknown failure as a network outage', () => {
  assert.deepEqual(
    classifyPlaybackFailure({ online: false, mediaErrorCode: 2 }),
    {
      kind: 'browser_offline',
      confidence: 'browser_signal',
      reportable: false,
      message: 'Your device reports that it is offline. Please reconnect to the internet and try again.',
    }
  )
  assert.equal(
    classifyPlaybackFailure({ online: true, mediaErrorCode: 2 }).kind,
    'media_transport_error'
  )
  assert.equal(
    classifyPlaybackFailure({ online: true, mediaErrorCode: 2 }).confidence,
    'browser_media_error'
  )
  assert.equal(
    classifyPlaybackFailure({ online: true, mediaErrorCode: 2, mediaResponseStatus: 503 }).kind,
    'media_delivery_server_error'
  )
  assert.equal(
    classifyPlaybackFailure({ online: false, mediaErrorCode: 2, mediaResponseStatus: 503 }).kind,
    'media_delivery_server_error'
  )
  assert.equal(
    classifyPlaybackFailure({ online: true, mediaErrorCode: 4 }).kind,
    'media_source_error'
  )
  assert.equal(
    classifyPlaybackFailure({ online: true, mediaErrorCode: 0 }).confidence,
    'insufficient_evidence'
  )
})

test('support report whitelists sanitized ticket and media response metadata', () => {
  assert.match(support, /if \(value\.mediaTicket && typeof value\.mediaTicket === 'object'\)/)
  assert.match(support, /value\.mediaTicket && typeof value\.mediaTicket === 'object'/)
  assert.match(support, /status: Number\.isFinite\(Number\(value\.mediaTicket\.status\)\)/)
  assert.match(support, /contentType: safeText\(value\.mediaTicket\.contentType/)
  assert.match(support, /requestId: safeText\(value\.mediaTicket\.requestId/)
  assert.match(support, /Media ticket status \/ content type:/)
  assert.match(support, /Media stream response status:/)
  assert.doesNotMatch(support, /mediaTicket\.url|signedUrl/i)
})
