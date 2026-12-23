import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL('../../' + path, import.meta.url), 'utf8')

test('Overview and settings shortcuts enter the current Content Studio with the requested action', async () => {
  const admin = await read('src/AdminPanel.jsx')
  const studio = await read('src/AdminContentV2.jsx')

  assert.doesNotMatch(admin, /setAdminTab\\('(stories|books|videos)'\\)/)
  assert.match(admin, /openContentStudio\\('create', 'audio', 'new-story'\\)/)
  assert.match(admin, /openContentStudio\\('create', 'audio', 'add-episode'\\)/)
  assert.match(admin, /openContentStudio\\('create', 'books', 'new-book'\\)/)
  assert.match(admin, /openContentStudio\\('create', 'videos', 'new-video'\\)/)
  assert.match(admin, /initialCreateAction=\\{contentStudioEntry\\.createAction\\}/)
  assert.match(admin, /initialSelectedId=\\{contentStudioEntry\\.selectedId\\}/)
  assert.match(admin, /openContentStudio\\('manage', 'audio', 'story', \\x60story:\\$\\{story\\.id\\}\\x60\\)/)
  assert.match(admin, /openContentStudio\\('manage', 'books', 'book', \\x60book:\\$\\{book\\.id\\}\\x60\\)/)
  assert.match(admin, /openContentStudio\\('manage', 'videos', 'video-story', \\x60video-story:\\$\\{video\\.id\\}\\x60\\)/)
  assert.match(studio, /initialSelectedRow/)
  assert.match(studio, /useState\\(initialCategory\\)/)
  assert.match(studio, /useState\\(initialCreateAction \\|\\|/)
})
