import test from 'node:test'
import assert from 'node:assert/strict'
import { setRuntimeEnv } from '../../functions/_lib/runtime.js'
import { createUserInboxMessage, handleUserInbox, handleAdminInboxSend } from '../../functions/_lib/inbox.js'

const userId = '11111111-1111-4111-8111-111111111111'
const adminId = '22222222-2222-4222-8222-222222222222'
const originalFetch = globalThis.fetch

function configureRuntime() {
  setRuntimeEnv({ SUPABASE_URL: 'https://unit-test.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test', SUPABASE_SECRET_KEY: 'sb_secret_test' })
}

test('inbox message writer validates recipient and stores only supplied public fields', async () => {
  configureRuntime()
  let request
  globalThis.fetch = async (url, init) => { request = { url: String(url), init }; return new Response(null, { status: 201 }) }
  try {
    const response = await createUserInboxMessage(userId, { title: 'VIP access granted', body: 'Access approved for your support.', metadata: { accessSummary: 'Audio episodes 1101–1110', expiresAt: null, lifetime: true } })
    assert.equal(response.status, 201)
    assert.match(request.url, /\/rest\/v1\/user_inbox_messages$/)
    const saved = JSON.parse(request.init.body)
    assert.equal(saved.user_id, userId)
    assert.equal(saved.title, 'VIP access granted')
    assert.equal(saved.body, 'Access approved for your support.')
    assert.deepEqual(saved.metadata, { accessSummary: 'Audio episodes 1101–1110', expiresAt: null, lifetime: true })
    await assert.rejects(() => createUserInboxMessage('not-a-uuid', { title: 'Invalid recipient' }), /Invalid inbox recipient/)
  } finally { globalThis.fetch = originalFetch }
})

test('authenticated inbox reads are filtered to the signed-in user', async () => {
  configureRuntime()
  let queriedUrl = ''
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url))
    if (parsed.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: userId }), { status: 200 })
    if (init.method === 'HEAD') return new Response(null, { status: 200, headers: { 'Content-Range': '0-0/7' } })
    queriedUrl = parsed.toString()
    return new Response(JSON.stringify([{ id: '33333333-3333-4333-8333-333333333333', title: 'VIP update', body: 'Granted', read_at: null }]), { status: 200 })
  }
  try {
    const response = await handleUserInbox(new Request('https://hj-groups-web.pages.dev/api/inbox', { headers: { Authorization: 'Bearer user-token' } }))
    const payload = await response.json()
    assert.equal(response.status, 200)
    assert.equal(payload.unreadCount, 7)
    assert.match(queriedUrl, new RegExp('user_id=eq\\.' + userId))
  } finally { globalThis.fetch = originalFetch }
})

test('admin inbox announcement excludes anonymous and deleted accounts and uses safe local paths', async () => {
  configureRuntime()
  const inserted = []
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url))
    if (parsed.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: adminId, app_metadata: { role: 'admin' } }), { status: 200 })
    if (parsed.pathname === '/auth/v1/admin/users') return new Response(JSON.stringify({ users: [
      { id: userId },
      { id: '44444444-4444-4444-8444-444444444444', is_anonymous: true },
      { id: '55555555-5555-4555-8555-555555555555', deleted_at: '2026-01-01' },
    ] }), { status: 200 })
    if (parsed.pathname === '/rest/v1/user_inbox_messages' && init.method === 'POST') { inserted.push(...JSON.parse(init.body)); return new Response(null, { status: 201 }) }
    throw new Error('Unexpected request: ' + parsed.pathname)
  }
  try {
    const response = await handleAdminInboxSend(new Request('https://hj-groups-web.pages.dev/api/admin/inbox/send', { method: 'POST', headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Site update', message: 'New features are available.', targetUrl: '//external.example' }) }))
    const payload = await response.json()
    assert.equal(response.status, 200)
    assert.equal(payload.sent, 1)
    assert.equal(payload.targetedUsers, 1)
    assert.equal(inserted[0].user_id, userId)
    assert.equal(inserted[0].metadata.targetUrl, '/')
  } finally { globalThis.fetch = originalFetch }
})


test('partial announcement failure reports the exact delivered count and stops safely', async () => {
  configureRuntime()
  let insertCalls = 0
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url))
    if (parsed.pathname === '/auth/v1/user') return new Response(JSON.stringify({ id: adminId, app_metadata: { role: 'admin' } }), { status: 200 })
    if (parsed.pathname === '/auth/v1/admin/users') return new Response(JSON.stringify({ users: Array.from({ length: 101 }, (_, index) => ({ id: String(index + 1).padStart(8, '0') + '-1111-4111-8111-111111111111' })) }), { status: 200 })
    if (parsed.pathname === '/rest/v1/user_inbox_messages' && init.method === 'POST') {
      insertCalls += 1
      return insertCalls === 1 ? new Response(null, { status: 201 }) : new Response(JSON.stringify({ message: 'temporary failure' }), { status: 500 })
    }
    throw new Error('Unexpected request: ' + parsed.pathname)
  }
  try {
    const response = await handleAdminInboxSend(new Request('https://hj-groups-web.pages.dev/api/admin/inbox/send', { method: 'POST', headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Site update', message: 'Partial delivery test.' }) }))
    const payload = await response.json()
    assert.equal(response.status, 500)
    assert.equal(payload.sent, 100)
    assert.match(payload.error, /partially sent to 100 accounts/)
    assert.match(payload.error, /do not retry immediately/)
    assert.equal(insertCalls, 2)
  } finally { globalThis.fetch = originalFetch }
})
