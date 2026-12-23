import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/AdminPanel.jsx', import.meta.url), 'utf8')

test('invalid user export responses show Pages-specific guidance without exposing response bodies', () => {
  assert.match(source, /Cloudflare Pages export endpoint returned an invalid XLSX response/)
  assert.doesNotMatch(source, /new TextDecoder\(\)\.decode\(bytes\)/)
  assert.doesNotMatch(source, /Start the local HJ GROUPS backend server/)
})
