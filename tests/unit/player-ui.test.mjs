import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

test('featured hero artwork opens its story and supports keyboard activation', () => {
  const app = read('src/App.jsx')
  const css = read('src/App.css')
  const start = app.lastIndexOf('className="hero-art"')
  const hero = app.slice(start, start + 900)
  assert.match(hero, /role="button"/)
  assert.match(hero, /tabIndex=\{0\}/)
  assert.ok(hero.includes('aria-label=') && hero.includes('featuredStory.title'))
  assert.match(hero, /onClick=\{\(\) => openStoryDetails\(featuredStory\)\}/)
  assert.match(hero, /event\.key === 'Enter' \|\| event\.key === ' '/)
  assert.match(css, /\.hero-art:focus-visible/)
})

test('explicit player minimize collapses the full player without stopping playback', () => {
  const app = read('src/App.jsx')
  const marker = 'aria-label="Minimize player"'
  const index = app.indexOf(marker)
  assert.notEqual(index, -1)
  const control = app.slice(index - 350, index + 250)
  assert.match(control, /className="player-minimize"/)
  assert.match(control, /onClick=\{\(\) => setFullPlayer\(false\)\}/)
  assert.match(control, /title="Minimize player"/)
  assert.doesNotMatch(control, /setCurrentTrack|setCurrentEpisode|stopPlayback|pausePlayback|setPlaying\(false\)/)
})

test('episode playback ignores queued events from detached or replaced media sources', () => {
  const app = read('src/App.jsx')
  assert.match(app, /isCurrentMediaSource\(media, currentMediaSrc, window\.location\.href\)/)
  assert.match(app, /const handleTimeUpdate =\s*\(event\) =>/)
  assert.match(app, /const handleLoadedMetadata =\s*\(event\) =>/)
  assert.match(app, /const handleMediaError = \(event\) =>/)
  assert.match(app, /onError=\{handleMediaError\}/)
})


test('manual play promise settlements from a replaced episode cannot mutate active playback state', () => {
  const app = read('src/App.jsx')
  const start = app.indexOf('const playMedia =')
  const end = app.indexOf('const togglePlay', start)
  const playMedia = app.slice(start, end)
  assert.match(playMedia, /const playbackSource = currentMediaSrc/)
  assert.match(playMedia, /const playbackEpisode = currentEpisode/)
  assert.match(playMedia, /const isPlaybackRequestCurrent = \(\) =>/)
  assert.match(playMedia, /if \(!isPlaybackRequestCurrent\(\)\) return\s+setIsPlaying\(true\)/)
  assert.match(playMedia, /catch \(error\) \{\s+if \(!isPlaybackRequestCurrent\(\)\) return\s+emitPlaybackDiagnostic\('play_rejected'/)
})

test('top-level tabs and browser Back minimize the player without closing playback', () => {
  const app = read('src/App.jsx')
  const navigationStart = app.indexOf('const navigateTopLevel =')
  const navigation = app.slice(navigationStart, navigationStart + 1400)
  assert.match(navigation, /setFullPlayer\(false\)/)
  assert.doesNotMatch(navigation, /closePlayer\(\)/)

  const historyStart = app.indexOf('const handleAppHistoryBack')
  const history = app.slice(historyStart, historyStart + 2600)
  assert.match(history, /setFullPlayer\(false\)/)
  assert.doesNotMatch(history, /closePlayer\(\)/)
})

test('player session restore waits for the initial catalog and tracks catalog data updates', () => {
  const app = read('src/App.jsx')
  const start = app.indexOf('// Wait for the first catalog request to settle')
  const effect = app.slice(start, start + 2600)
  assert.notEqual(start, -1)
  assert.ok(effect.includes('!catalogLoaded || !stories.length'))
  assert.ok(effect.includes('}, [catalogLoaded, adminStories, telegramStories]'))
})
test('player session restores the selected episode and playhead after refresh without autoplay', () => {
  const app = read('src/App.jsx')
  assert.match(app, /PLAYER_SESSION_STORAGE_KEY = 'hj_player_session_v1'/)
  assert.match(app, /savePlayerSessionSnapshot\(\{ story, episode, position: 0 \}\)/)
  assert.match(app, /savePlayerSessionSnapshot\(\{ story: currentStory, episode, position: 0 \}\)/)
  assert.match(app, /autoplay: false,[\s\S]*restorePosition: snapshot\.position/)
  assert.match(app, /shouldStartMediaAutoplay\(\{ autoplay, userPaused: mediaUserPausedRef\.current \}\)[\s\S]*setIsPlaying\(false\)[\s\S]*return/)
  assert.match(app, /clearPlayerSessionSnapshot\(\)/)
})


test('video player routes media errors through the shared diagnostic and reconnect handler exactly once', () => {
  const app = read('src/App.jsx')
  const start = app.indexOf('className="main-video"')
  assert.notEqual(start, -1)
  const video = app.slice(start, start + 1100)
  assert.equal((video.match(/onError=/g) || []).length, 1)
  assert.match(video, /onError=\{handleMediaError\}/)
})

test('video playback keeps one media element mounted between full and mini player modes', () => {
  const app = read('src/App.jsx')
  const css = read('src/App.css')
  assert.equal((app.match(/ref=\{\s*videoRef\s*\}/g) || []).length, 1)
  assert.ok(app.includes("className={`player-overlay${fullPlayer ? '' : ' player-overlay-hidden'}`}"))
  assert.match(css, /\.player-overlay-hidden\s*\{\s*display:\s*none\s*!important;/)
})

test('Audio Stories and header account navigation preserve the mini player', () => {
  const app = read('src/App.jsx')
  const audioNavStart = app.indexOf('<small>Audio Stories</small>')
  const audioNav = app.slice(audioNavStart - 700, audioNavStart + 100)
  assert.match(audioNav, /setFullPlayer\(false\)/)
  assert.doesNotMatch(audioNav, /closePlayer\(\)/)

  const accountNavStart = app.indexOf("navigateTopLevel('account')")
  assert.notEqual(accountNavStart, -1)
})


test('refresh restores the last public page and its detail selection from tab session', () => {
  const app = read('src/App.jsx')
  assert.match(app, /APP_ROUTE_SESSION_KEY = 'hj_app_route_v1'/)
  assert.match(app, /initialRouteSnapshot\] = useState\(\(\) => readAppRouteSnapshot\(\)\)/)
  assert.match(app, /const \[catalogLoaded, setCatalogLoaded\] = useState\(false\)/)
  assert.match(app, /stories\.find\(\(item\) => String\(item\?\.id\) === String\(snapshot\.storyId\)\)/)
  assert.match(app, /books\.find\(\(item\) => String\(item\?\.id\) === String\(snapshot\.bookId\)\)/)
  assert.match(app, /videoStories\.find\(\(item\) => String\(item\?\.id\) === String\(snapshot\.videoId\)\)/)
  assert.match(app, /scrollY: Math\.max\(0, Number\(window\.scrollY\) \|\| 0\)/)
  assert.match(app, /window\.addEventListener\('pagehide', saveRoute\)/)
  assert.match(app, /setRouteRestoreReady\(true\)/)
  assert.match(app, /window\.scrollTo\(\{ top: y, behavior: 'auto' \}\)/)
})

test('content-sync player patcher preserves the shared video error handler', () => {
  const patcher = read('.github/scripts/fix_player.py')
  const videoPatcher = patcher.slice(
    patcher.indexOf('def normalize_video'),
    patcher.indexOf('# Normalize the hidden audio element independently.'),
  )
  assert.match(videoPatcher, /className="main-video"/)
  assert.match(videoPatcher, /onError=\{handleMediaError\}/)
  assert.match(videoPatcher, /legacy_handler =/)
  assert.ok(videoPatcher.includes("tag = tag.replace(legacy_handler, '')"))
  assert.doesNotMatch(videoPatcher, /if ['\"]Media playback failed:/)
})

test('protected media ticket diagnostics expose only safe response metadata', () => {
  const secureMedia = read('src/lib/secureMedia.js')
  const app = read('src/App.jsx')
  assert.match(secureMedia, /resolveMediaSource\(item, \{ onDiagnostic \} = \{\}\)/)
  assert.match(secureMedia, /getMediaTicketDiagnostics\(response\)/)
  const ticketDiagnostics = read('src/lib/mediaTicketDiagnostics.js')
  assert.match(ticketDiagnostics, /status: Number\(response\?\.status\)/)
  assert.match(ticketDiagnostics, /content-type/)
  assert.match(ticketDiagnostics, /x-hj-request-id/)
  assert.match(ticketDiagnostics, /x-request-id/)
  assert.match(ticketDiagnostics, /cf-ray/)
  assert.match(secureMedia, /onDiagnostic\?\.\(ticketDiagnostic\)/)
  assert.match(app, /mediaTicketDiagnosticRef = useRef\(null\)/)
  assert.match(app, /mediaTicket: mediaTicketDiagnosticRef\.current/)
  assert.match(app, /mediaResponseStatus: mediaResourceTiming\?\.responseStatus/)
  assert.match(app, /onDiagnostic: \(diagnostic\) =>/)
  assert.match(app, /if \(runId === mediaResolveRunRef\.current\)/)
  assert.doesNotMatch(app, /mediaTicketDiagnosticRef\.current\s*=\s*\{[^}]*url/i)
})

import { getMediaResourceDiagnostics } from '../../src/lib/mediaResourceDiagnostics.js'

test('media diagnostics retain the latest correlated error across later range entries', () => {
  const diagnostics = getMediaResourceDiagnostics([
    { entryType: 'resource', responseStatus: 416, transferSize: 180, encodedBodySize: 90, serverTiming: [{ name: 'hj', description: 'failed-request-id' }] },
    { entryType: 'resource', responseStatus: 206, transferSize: 4096, encodedBodySize: 3900, serverTiming: [] },
  ])
  assert.deepEqual(diagnostics, {
    requestId: 'failed-request-id',
    responseStatus: 416,
    transferSize: 180,
    encodedBodySize: 90,
  })
})

test('media diagnostics fall back to the latest resource when no correlation exists', () => {
  const diagnostics = getMediaResourceDiagnostics([
    { entryType: 'resource', responseStatus: 200, transferSize: 1200, encodedBodySize: 1000, serverTiming: [] },
    { entryType: 'resource', responseStatus: 206, transferSize: 700, encodedBodySize: 500, serverTiming: [] },
  ])
  assert.deepEqual(diagnostics, {
    requestId: null,
    responseStatus: 206,
    transferSize: 700,
    encodedBodySize: 500,
  })
  assert.equal(getMediaResourceDiagnostics([]), null)
})
