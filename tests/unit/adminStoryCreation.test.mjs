import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createPublicCatalogFetcher } from '../../src/lib/publicCatalogClient.js'

test('newly created Supabase stories are added to Admin state before catalog refresh', async () => {
  const app = await readFile(new URL('../../src/App.jsx', import.meta.url), 'utf8')
  const addStoryStart = app.indexOf('const addStory = async (story) => {')
  const updateStoryStart = app.indexOf('const updateStory = async (storyId, updates) => {')
  assert.ok(addStoryStart >= 0 && updateStoryStart > addStoryStart)
  const addStory = app.slice(addStoryStart, updateStoryStart)
  assert.match(addStory, /\.from\('stories'\)\s*\.insert\(row\)/)
  assert.match(addStory, /setTelegramStories\(\(current\) =>/)
  assert.match(addStory, /await refreshTelegramContent\(\{ fresh: true \}\)/)
  assert.match(addStory, /createdStoryId = `tg-story-\$\{createdStory\.id\}`/)
})

test('fresh catalog reads bypass the browser cache and edge cache key', async () => {
  const requests = []
  const fetchCatalog = createPublicCatalogFetcher({
    fetchImpl: async (url, init) => {
      requests.push({ url, init })
      return new Response(JSON.stringify({
        ok: true, stories: [], episodes: [], books: [], videoStories: [], videoEpisodes: [],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    },
    now: () => 1764822900000,
    random: () => 0,
  })

  await fetchCatalog()
  await fetchCatalog({ fresh: true })

  assert.equal(requests[0].url, '/api/public-catalog')
  assert.equal(requests[0].init.cache, 'default')
  assert.equal(requests[1].url, '/api/public-catalog?refresh=1764822900000-0')
  assert.equal(requests[1].init.cache, 'no-store')
})
