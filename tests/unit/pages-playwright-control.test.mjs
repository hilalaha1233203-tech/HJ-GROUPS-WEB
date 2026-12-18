import test from 'node:test'
import assert from 'node:assert/strict'
import { handleAdminPlaywright } from '../../functions/_lib/playwright.js'
import { setRuntimeEnv } from '../../functions/_lib/runtime.js'

const supabaseUser = {
  id: 'admin-test-user',
  app_metadata: { role: 'admin' },
}

async function invoke(action, token = '', userId = 'admin-test-user') {
  const originalFetch = globalThis.fetch
  let dispatchCount = 0
  setRuntimeEnv({
    SUPABASE_URL: 'https://supabase.test',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    HJ_GITHUB_ACTIONS_TOKEN: token,
  })
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === 'https://supabase.test/auth/v1/user') {
      return new Response(JSON.stringify({ ...supabaseUser, id: userId }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/actions/workflows/playwright.yml/runs?')) {
      return new Response(JSON.stringify({ workflow_runs: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.includes('/actions/workflows/playwright.yml/dispatches')) {
      dispatchCount += 1
      return new Response(null, { status: 204 })
    }
    throw new Error('Unexpected outbound request: ' + url)
  }

  try {
    const request = new Request('https://pages.test/api/admin/playwright', {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-user-token',
        'content-type': 'application/json',
        'user-agent': 'Mozilla/5.0 HJ test',
      },
      body: JSON.stringify({ action }),
    })
    const response = await handleAdminPlaywright(request)
    return { status: response.status, payload: await response.json(), dispatchCount }
  } finally {
    globalThis.fetch = originalFetch
    setRuntimeEnv({})
  }
}

test('Playwright status returns a non-error not_configured state when the GitHub token is absent', async () => {
  const result = await invoke('status', '', 'admin-status-missing')
  assert.equal(result.status, 200)
  assert.equal(result.payload.status, 'not_configured')
  assert.equal(result.dispatchCount, 0)
})

test('Playwright start reports not_configured without dispatching when the GitHub token is absent', async () => {
  const result = await invoke('start', '', 'admin-start-missing')
  assert.equal(result.status, 503)
  assert.equal(result.payload.status, 'not_configured')
  assert.equal(result.dispatchCount, 0)
})

test('Playwright status reads workflow state without dispatching a run', async () => {
  const result = await invoke('status', 'github-test-token', 'admin-status-configured')
  assert.equal(result.status, 200)
  assert.equal(result.payload.run, null)
  assert.equal(result.dispatchCount, 0)
})

test('Playwright start dispatches only the fixed main workflow', async () => {
  const result = await invoke('start', 'github-test-token', 'admin-start-configured')
  assert.equal(result.status, 200)
  assert.equal(result.payload.status, 'queued')
  assert.equal(result.payload.ref, 'main')
  assert.equal(result.dispatchCount, 1)
})
