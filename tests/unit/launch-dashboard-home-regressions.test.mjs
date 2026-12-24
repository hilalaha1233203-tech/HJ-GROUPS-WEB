import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = (path) => readFile(new URL('../../' + path, import.meta.url), 'utf8')

test('home hero excludes zero-episode stories while keeping catalog filtering independent', async () => {
  const app = await read('src/App.jsx')
  assert.match(app, /const featuredStories = searchedStories\.filter\(\s*\(story\) => Array\.isArray\(story\.episodes\) && story\.episodes\.length > 0\s*\)/)
  assert.match(app, /searchedStories\.map\(/)
})

test('security dashboard uses the latest completed scan for current status without closing audit records', async () => {
  const admin = await read('src/AdminPanel.jsx')
  assert.match(admin, /const latestSecurityScan = securityScans\[0\] \|\| null/)
  assert.match(admin, /latestSecuritySummary\?\.overall === 'secure'/)
  assert.match(admin, /Latest completed scan is clean \(0 findings\)/)
  assert.match(admin, /not automatically marked closed/)
  assert.match(admin, /Finding history includes earlier detections/)
})

test('Pages Playwright controller distinguishes status polling from workflow dispatch', async () => {
  const controller = await read('functions/_lib/playwright.js')
  const workflow = await read('.github/workflows/playwright.yml')
  assert.match(controller, /body\?\.action === 'start' \? 'start' : body\?\.action === 'details' \? 'details' : 'status'/)
  assert.match(controller, /inputs: \{ profile: 'safe' \}/)
  assert.match(workflow, /default: safe/)
  assert.match(workflow, /profile.*full/)
  assert.match(controller, /action === 'details'/)
  assert.match(controller, /failureSummary/)
  assert.match(controller, /if \(action === 'start'\)/)
  assert.match(controller, /if \(action === 'start'\)[\s\S]*?method: 'POST'/)
  assert.match(controller, /actions\/workflows\/.*\/runs\?branch=/)
  assert.match(controller, /status: 'not_configured'/)
  assert.ok(controller.includes('logs.match(/(\\d+) passed'), 'test count parsing must match decimal counts in workflow logs')
})
