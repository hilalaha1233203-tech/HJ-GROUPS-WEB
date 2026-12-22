import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../src/AdminPanel.jsx', import.meta.url), 'utf8')

test('security dashboard only treats a persisted completed scan as authoritative', () => {
  assert.match(source, /const latestSecuritySummary = latestSecurityScan\?\.status === 'completed'/)
  assert.match(source, /\(!latestSecurityScan && manualSecurityResult\?\.status === 'completed' \? manualSecurityResult\.summary : null\)/)
  assert.match(source, /latestSecurityScan\.status === 'failed' \? 'Failed'/)
  assert.match(source, /latestSecurityScan\.status === 'running' \? 'Running'/)
  assert.match(source, /latestSecurityScan\.status === 'completed' \? 'Completed'/)
  assert.match(source, /manualSecurityResult\?\.error && !latestSecurityScanCompleted/)
})

test('security dashboard distinguishes running and failed scans in current status and history', () => {
  assert.match(source, /s\.status === 'failed' \? '🔴 FAILED'/)
  assert.match(source, /s\.status === 'running' \? '🔄 RUNNING'/)
  assert.match(source, /s\.status === 'completed' && s\.summary\?\.overall === 'secure' \? '🟢 PASS' : '⚪ UNKNOWN'/)
})
