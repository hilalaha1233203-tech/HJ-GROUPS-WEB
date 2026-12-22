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
  assert.match(admin, /initialSelectedId=\{contentStudioEntry\.selectedId\}/)
  assert.match(admin, /key=\{\x60\$\{tab\}:\$\{contentStudioEntry\.category\}:\$\{contentStudioEntry\.createAction\}:\$\{contentStudioEntry\.manageTarget\}:\$\{contentStudioEntry\.selectedId\}\x60\}/)
  assert.match(admin, /openContentStudio\('manage', 'audio', 'story', \x60story:\$\{story\.id\}\x60\)/)
  assert.match(admin, /openContentStudio\('manage', 'books', 'book', \x60book:\$\{book\.id\}\x60\)/)
  assert.match(admin, /openContentStudio\('manage', 'videos', 'video-story', \x60video-story:\$\{video\.id\}\x60\)/)
  assert.match(studio, /initialSelectedId = ''/)
  assert.match(studio, /initialSelectedRow/)
  assert.match(studio, /useState\(initialCategory\)/)
  assert.match(studio, /useState\(initialCreateAction \|\|/)
  assert.match(studio, /useState\(initialManageTargetValue\)/)
})

test('security monitor source allows the current Pages origin', async () => {
  const source = await read('supabase/functions/hj-security-monitor/index.ts')
  assert.match(source, /const productionBase = 'https:\/\/hj-groups-web\.pages\.dev'/)
  assert.match(source, /allowedOrigins = new Set\(\[[^\]]*https:\/\/hj-groups-web\.pages\.dev/)
  const header = source.match(/['"]Access-Control-Allow-Headers['"]\s*:\s*['"]([^'"]+)['"]/i)
  assert.ok(header, 'Access-Control-Allow-Headers must be configured')
  assert.ok(header[1].split(',').some((value) => value.trim().toLowerCase() === 'authorization'))
})
