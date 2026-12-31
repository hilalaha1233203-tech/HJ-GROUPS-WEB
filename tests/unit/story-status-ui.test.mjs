import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../../src/App.jsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../../src/App.css', import.meta.url), 'utf8')

test('audio story cards render a visible status badge', () => {
  assert.match(app, /className="story-status"[\s\S]{0,120}contentStatusLabel\(story\.status\)/)
  assert.match(css, /\.story-status\s*\{[\s\S]*?z-index:\s*3;/)
})

test('story details render the same normalized status beside the title', () => {
  assert.match(app, /className="content-status-badge story-details-status"[\s\S]{0,220}contentStatusLabel\(selectedStory\.status\)/)
  assert.match(css, /\.story-details-status\s*\{[\s\S]*?text-transform:\s*uppercase;/)
})
