import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../supabase/functions/hj-security-monitor/index.ts', import.meta.url), 'utf8')

test('security scan fails instead of reporting completion when finding persistence fails', () => {
  const start = source.indexOf("const { error: findingUpsertError } = await db.from('security_findings').upsert({")
  const completion = source.indexOf("const { data: scanRow, error: scanError } = await db.from('security_scans').update(scan)", start)
  assert.ok(start >= 0, 'finding upsert block must exist')
  assert.ok(completion > start, 'scan completion must happen after finding persistence')
  const block = source.slice(start, completion)
  assert.match(block, /if \(findingUpsertError\)/)
  assert.match(block, /throw new Error\('Security finding persistence failed\.'/)
  assert.match(block, /last_scan_id: scanId,/)
})
