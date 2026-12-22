import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const source = await readFile(new URL('../../supabase/functions/hj-security-monitor/index.ts', import.meta.url), 'utf8')

test('security scan fails instead of reporting completion when finding persistence fails', () => {
  const start = source.indexOf("const { error: findingUpsertError } = await db.from('security_findings').upsert({")
  const end = source.indexOf("\n  }\n\n  return { scanId: scanRow.id", start)
  assert.ok(start >= 0 && end > start, 'finding upsert block must exist')
  const block = source.slice(start, end)
  assert.match(block, /if \(findingUpsertError\)/)
  assert.match(block, /throw new Error\('Security finding persistence failed\.'/)
})
