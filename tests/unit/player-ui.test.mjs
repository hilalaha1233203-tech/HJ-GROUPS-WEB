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
