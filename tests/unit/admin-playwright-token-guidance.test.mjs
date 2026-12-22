import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/AdminPanel.jsx', import.meta.url), 'utf8')

test('Playwright workflow token guidance points to Cloudflare Pages Production secret', () => {
  assert.match(source, /HJ_GITHUB_ACTIONS_TOKEN<\/code> as a Cloudflare Pages Production secret/)
  assert.doesNotMatch(source, /Voroa\/Node server/)
  assert.match(source, /do not place it in VITE_ variables/)
})

test('user export invalid-response guidance names the Cloudflare Pages Function', () => {
  assert.match(source, /Cloudflare Pages export endpoint returned an invalid XLSX response/)
  assert.doesNotMatch(source, /Start the local HJ GROUPS backend server/)
  assert.doesNotMatch(source, /new TextDecoder\(\)\.decode\(bytes\)/)
})
