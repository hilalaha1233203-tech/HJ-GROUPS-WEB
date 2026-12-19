import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

test('featured hero artwork opens its story and supports keyboard activation', () => {
  const app = read('src/App.jsx')
  const css = read('src/App.css')
  const start = app.indexOf('className="hero-art"', app.indexOf('View story:'))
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
