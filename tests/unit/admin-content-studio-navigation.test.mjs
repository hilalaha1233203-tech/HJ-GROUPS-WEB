import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL('../../' + path, import.meta.url), 'utf8')

test('Overview and settings content shortcuts route into the current Content Studio tabs', async () => {
  const admin = await read('src/AdminPanel.jsx')
  const studio = await read('src/AdminContentV2.jsx')

  assert.doesNotMatch(admin, /setAdminTab\('(?:stories|books|videos)'\)/)
  assert.match(admin, /openContentStudio\('create', 'audio', 'new-story'\)/)
  assert.match(admin, /openContentStudio\('create', 'audio', 'add-episode'\)/)
  assert.match(admin, /openContentStudio\('create', 'books', 'new-book'\)/)
  assert.match(admin, /openContentStudio\('create', 'videos', 'new-video'\)/)
  assert.match(admin, /initialCreateAction=\{contentStudioEntry\.createAction\}/)
  assert.match(studio, /useState\(initialCategory\)/)
  assert.match(studio, /useState\(initialCreateAction \|\|/)
  assert.match(studio, /useState\(initialManageTarget \|\|/)
})

test('manual security scan CORS allows the Supabase Authorization header', async () => {
  const source = await read('supabase/functions/hj-security-monitor/index.ts')
  const header = source.match(/['"]Access-Control-Allow-Headers['"]\s*:\s*['"]([^'"]+)['"]/i)
  assert.ok(header, 'Access-Control-Allow-Headers must be configured')
  assert.ok(header[1].split(',').some((value) => value.trim().toLowerCase() === 'authorization'))
})
