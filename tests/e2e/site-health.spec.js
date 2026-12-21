import { test, expect } from '@playwright/test'
import { isCloudflareRumRequest, withoutCloudflareRumNoise } from './healthNoise.js'
import { isTelegramDuplicateImportKey } from '../../src/lib/telegramImportKey.js'
test.beforeEach(async ({ page }) => {
  // E2E fixtures can use synthetic content IDs; keep telemetry writes out of the real Supabase project.
  await page.route('**/rest/v1/user_activity*', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 204, body: '' })
      return
    }
    await route.continue()
  })
})


async function collectHealth(page, action) {
  const consoleErrors = []
  const pageErrors = []
  const failedRequests = []
  const telemetryFailures = []
  const badResponses = []

  const onConsole = (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    consoleErrors.push(text)
  }

  const onPageError = (error) => {
    const text = error?.message || String(error)
    pageErrors.push(text)
  }

  const onRequestFailed = (request) => {
    if (isCloudflareRumRequest(request.url())) {
      telemetryFailures.push(request.url())
      return
    }
    const text = request.method() + ' ' + request.url() + ' :: ' + (request.failure()?.errorText || 'request failed')
    failedRequests.push(text)
  }

  const onResponse = (response) => {
    if (response.status() < 400) return
    const text = response.status() + ' ' + response.request().method() + ' ' + response.url()
    badResponses.push(text)
  }

  page.on('console', onConsole)
  page.on('pageerror', onPageError)
  page.on('requestfailed', onRequestFailed)
  page.on('response', onResponse)

  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible({ timeout: 20_000 })
    await action()
    await page.waitForTimeout(1000)
  } finally {
    page.off('console', onConsole)
    page.off('pageerror', onPageError)
    page.off('requestfailed', onRequestFailed)
    page.off('response', onResponse)
  }

  return {
    consoleErrors: withoutCloudflareRumNoise(consoleErrors, telemetryFailures.length),
    pageErrors,
    failedRequests,
    badResponses,
  }
}

function mergeHealth(items) {
  return {
    consoleErrors: items.flatMap((item) => item.consoleErrors),
    pageErrors: items.flatMap((item) => item.pageErrors),
    failedRequests: items.flatMap((item) => item.failedRequests),
    badResponses: items.flatMap((item) => item.badResponses),
  }
}

test.describe('HJ GROUPS audio story description health', () => {
  const stories = [
    { id: 9001, title: 'QA Empty Description', genre: 'Fantasy', language: 'Tamil', description: '' },
    { id: 9002, title: 'QA Short Description', genre: 'Fantasy', language: 'Tamil', description: 'A short story description.' },
    { id: 9003, title: 'QA Medium Description', genre: 'Fantasy', language: 'Tamil', description: 'This is a medium story description that is long enough to exercise normal card wrapping without reaching the Read More threshold.' },
    { id: 9004, title: 'QA Long Description', genre: 'Fantasy', language: 'Tamil', description: 'Long description '.repeat(20) },
    { id: 9005, title: 'QA Very Long Description', genre: 'Fantasy', language: 'Tamil', description: 'Very long description '.repeat(60) },
  ]

  async function mockStoryCatalogue(page) {
    await page.route('**/api/public-catalog*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          stories: stories.map((story) => ({
            ...story,
            cover_url: 'https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=800&q=80',
            cover_path: '',
            status: 'available',
          })),
          episodes: [],
          books: [],
          videoStories: [],
          videoEpisodes: [],
        }),
      })
    })
  }

  test('Read More is independent per story and stays compact without mobile overflow', async ({ page }) => {
    const errors = []
    const telemetryFailures = []
    page.on('pageerror', (error) => errors.push(error?.message || String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('requestfailed', (request) => {
      if (isCloudflareRumRequest(request.url())) telemetryFailures.push(request.url())
    })

    await mockStoryCatalogue(page)
    await page.goto('/?qa-description=' + Date.now(), { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible({ timeout: 20_000 })

    for (const story of stories.slice(0, 3)) {
      const card = page.locator('.story-card').filter({ hasText: story.title }).first()
      await expect(card).toBeVisible()
      await expect(card.locator('.story-description-toggle')).toHaveCount(0)
      if (story.description) {
        await expect(card.locator('.story-card-description')).toHaveText(story.description)
      }
    }

    const longCard = page.locator('.story-card').filter({ hasText: stories[3].title }).first()
    const veryLongCard = page.locator('.story-card').filter({ hasText: stories[4].title }).first()
    const longDescription = longCard.locator('.story-card-description')
    const veryLongDescription = veryLongCard.locator('.story-card-description')

    await expect(longCard.getByRole('button', { name: 'Read More' })).toBeVisible()
    await expect(veryLongCard.getByRole('button', { name: 'Read More' })).toBeVisible()
    await expect(longDescription).toHaveText(stories[3].description.slice(0, 180).trimEnd() + '…')
    await expect(veryLongDescription).toHaveText(stories[4].description.slice(0, 180).trimEnd() + '…')

    await longCard.getByRole('button', { name: 'Read More' }).click()
    await expect(longDescription).toHaveText(stories[3].description)
    await expect(longCard.getByRole('button', { name: 'Read Less' })).toBeVisible()
    await expect(veryLongCard.getByRole('button', { name: 'Read More' })).toBeVisible()
    await expect(veryLongDescription).toHaveText(stories[4].description.slice(0, 180).trimEnd() + '…')

    await longCard.getByRole('button', { name: 'Read Less' }).click()
    await expect(longDescription).toHaveText(stories[3].description.slice(0, 180).trimEnd() + '…')

    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    const collapsedHeight = await veryLongCard.boundingBox().then((box) => box?.height || 0)
    await veryLongCard.getByRole('button', { name: 'Read More' }).click()
    await expect(veryLongDescription).toHaveText(stories[4].description)
    await expect(veryLongCard.getByRole('button', { name: 'Read Less' })).toBeVisible()
    const expandedHeight = await veryLongCard.boundingBox().then((box) => box?.height || 0)
    expect(expandedHeight).toBeGreaterThan(collapsedHeight)

    await veryLongCard.getByRole('button', { name: 'Read Less' }).click()
    await expect(veryLongDescription).toHaveText(stories[4].description.slice(0, 180).trimEnd() + '…')
    await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

    expect(withoutCloudflareRumNoise(errors, telemetryFailures.length)).toEqual([])
  })
})

test.describe('HJ GROUPS public website health', () => {
  test('home shell loads', async ({ page }) => {
    const health = await collectHealth(page, async () => {
      await expect(page.locator('body')).toBeVisible()
      await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible()

      const particleCanvas = page.locator('.particle-canvas').first()
      await expect(particleCanvas).toBeVisible()
      const particlePosition = await particleCanvas.evaluate((element) => getComputedStyle(element).position)
      expect(particlePosition).toBe('fixed')

      const logoParticleData = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
        hasCanvas: Boolean(document.querySelector('.particle-canvas')),
        hasTouchSupport: 'ontouchstart' in window || navigator.maxTouchPoints > 0,
      }))
      expect(logoParticleData.hasCanvas).toBe(true)
    })

    await test.info().attach('home-health.json', {
      body: JSON.stringify(health, null, 2),
      contentType: 'application/json',
    })

    if (process.env.STRICT_QA === 'true') {
      expect(health.pageErrors, 'unexpected page errors').toEqual([])
      expect(health.consoleErrors, 'unexpected console errors').toEqual([])
      expect(health.failedRequests, 'failed network requests').toEqual([])
      expect(health.badResponses, 'HTTP 4xx/5xx responses').toEqual([])
    }
  })

  test('featured audio story stays within a controlled first viewport on desktop and mobile', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1200)

  const hero = page.locator('.hero-section').first()
  if (await hero.count()) {
    const desktopViewport = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      height: document.documentElement.clientHeight,
    }))
    const desktopBox = await hero.boundingBox()
    expect(desktopBox?.height || 0).toBeLessThan(desktopViewport.height * 0.82)
    await expect(page.locator('.top-header').first()).toBeVisible()

    const nextSection = page.locator('.stories-section').first()
    if (await nextSection.count() && desktopBox) {
      const nextBox = await nextSection.boundingBox()
      expect(nextBox?.y || 0).toBeLessThan(desktopViewport.height * 1.35)
      expect((nextBox?.y || 0) + (nextBox?.height || 0)).toBeGreaterThan(desktopBox.y)
    }

    for (const [width, height] of [[430, 932], [414, 896], [390, 844], [375, 812], [360, 800]]) {
      await page.setViewportSize({ width, height })
      await page.waitForTimeout(350)

      const mobileViewport = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        height: document.documentElement.clientHeight,
        scrollWidth: document.documentElement.scrollWidth,
      }))
      const mobileHero = page.locator('.hero-section').first()
      const mobileBox = await mobileHero.boundingBox()
      expect(mobileBox?.height || 0).toBeLessThan(mobileViewport.height * 0.78)
      expect(mobileViewport.scrollWidth).toBeLessThanOrEqual(mobileViewport.width)

      const nav = page.locator('.bottom-nav').first()
      await expect(nav).toBeVisible()
      const navBox = await nav.boundingBox()
      expect(navBox?.x || -1).toBeGreaterThanOrEqual(0)
      expect((navBox?.x || 0) + (navBox?.width || 0)).toBeLessThanOrEqual(mobileViewport.width + 1)

      const navButtons = nav.locator('button')
      await expect(navButtons).toHaveCount(7)
      for (let index = 0; index < 7; index += 1) {
        const buttonBox = await navButtons.nth(index).boundingBox()
        expect(buttonBox?.width || 0).toBeGreaterThan(0)
        expect(buttonBox?.x || -1).toBeGreaterThanOrEqual(0)
        expect((buttonBox?.x || 0) + (buttonBox?.width || 0)).toBeLessThanOrEqual(mobileViewport.width + 1)
      }

      const mobileNextSection = page.locator('.stories-section').first()
      if (await mobileNextSection.count()) {
        const nextBox = await mobileNextSection.boundingBox()
        expect(nextBox?.y || 0).toBeLessThan(mobileViewport.height * 1.6)
      }
    }
  }
})

test('public tabs and modals open without crashing', async ({ page }) => {
    const labels = ['Home', 'Audio Stories', 'Books', 'Videos', 'VIP', 'Library', 'Login']
    const reports = []

    for (const label of labels) {
      const health = await collectHealth(page, async () => {
        const button = page.getByRole('button', { name: new RegExp('^.*' + label + '.*$', 'i') }).first()
        if (await button.count()) {
          await button.click()
          await page.waitForTimeout(700)
        }
        await expect(page.locator('body')).toBeVisible()
      })
      reports.push({ label, ...health })
      await page.keyboard.press('Escape').catch(() => {})
    }

    await test.info().attach('public-tabs-health.json', {
      body: JSON.stringify(reports, null, 2),
      contentType: 'application/json',
    })

    const merged = mergeHealth(reports)
    console.log(JSON.stringify({
      baseURL: process.env.PLAYWRIGHT_BASE_URL || 'https://hj-groups-web.pages.dev',
      scanned: labels,
      ...merged,
    }, null, 2))

    if (process.env.STRICT_QA === 'true') {
      expect(merged.pageErrors, 'unexpected page errors').toEqual([])
      expect(merged.consoleErrors, 'unexpected console errors').toEqual([])
      expect(merged.failedRequests, 'failed network requests').toEqual([])
      expect(merged.badResponses, 'HTTP 4xx/5xx responses').toEqual([])
    }
  })
})


test.describe('HJ GROUPS authentication UI health', () => {
  test('login and signup expose both password and email OTP methods', async ({ page }) => {
    const health = await collectHealth(page, async () => {
      const login = page.getByRole('button', { name: /login/i }).first()
      await expect(login).toBeVisible()
      await login.click()

      await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
      await expect(page.getByText('Email OTP Login', { exact: true })).toBeVisible()
      await expect(page.getByText('Phone OTP Login', { exact: true })).toBeVisible()
      await expect(page.getByText('Google Backup Login', { exact: true })).toBeVisible()

      await page.getByRole('button', { name: /sign up/i }).last().click()
      await expect(page.getByText('Password Sign Up', { exact: true })).toBeVisible()
      await expect(page.getByText('Email OTP Sign Up', { exact: true })).toBeVisible()

      await page.locator('.auth-switch button').filter({ hasText: /^Login$/i }).click()
      await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: /password login/i }).first().click()
      await expect(page.getByRole('button', { name: /Forgot Password/i })).toBeVisible()
    })

    const merged = mergeHealth([health])
    if (process.env.STRICT_QA === 'true') {
      expect(merged.pageErrors, 'unexpected page errors').toEqual([])
      expect(merged.consoleErrors, 'unexpected console errors').toEqual([])
      expect(merged.failedRequests, 'failed network requests').toEqual([])
      expect(merged.badResponses, 'HTTP 4xx/5xx responses').toEqual([])
    }
  })
})


test.describe('HJ GROUPS password recovery UI health', () => {
  test('password visibility toggle works on desktop and mobile', async ({ page }) => {
    const errors = []
    const telemetryFailures = []
    page.on('pageerror', (error) => errors.push(error?.message || String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('requestfailed', (request) => {
      if (isCloudflareRumRequest(request.url())) telemetryFailures.push(request.url())
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: /login/i }).first().click()
    await page.getByRole('button', { name: /password login/i }).first().click()

    const loginPassword = page.locator('.auth-field .password-input input').first()
    const showLoginPassword = page.getByRole('button', { name: 'Show password' }).first()
    await expect(loginPassword).toHaveAttribute('type', 'password')
    await showLoginPassword.click()
    await expect(loginPassword).toHaveAttribute('type', 'text')
    await expect(page.getByRole('button', { name: 'Hide password' }).first()).toBeVisible()
    await page.getByRole('button', { name: 'Hide password' }).first().click()
    await expect(loginPassword).toHaveAttribute('type', 'password')

    await page.getByRole('button', { name: /sign up/i }).last().click()
    await page.getByRole('button', { name: /password sign up/i }).first().click()
    const signupPassword = page.locator('.auth-field .password-input input').first()
    await expect(signupPassword).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Show password' }).first().click()
    await expect(signupPassword).toHaveAttribute('type', 'text')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: 'Hide password' }).first().click()
    await expect(signupPassword).toHaveAttribute('type', 'password')
    await page.getByRole('button', { name: 'Show password' }).first().click()
    await expect(signupPassword).toHaveAttribute('type', 'text')

    expect(withoutCloudflareRumNoise(errors, telemetryFailures.length)).toEqual([])
  })

  test('dedicated reset route handles invalid or expired links without opening the normal site shell', async ({ page }) => {
    const errors = []
    const telemetryFailures = []
    page.on('pageerror', (error) => errors.push(error?.message || String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    page.on('requestfailed', (request) => {
      if (isCloudflareRumRequest(request.url())) telemetryFailures.push(request.url())
    })

    await page.goto(
      '/reset-password?error=access_denied&error_code=otp_expired&error_description=Token%20has%20expired',
      { waitUntil: 'domcontentloaded' }
    )

    await expect(page.getByRole('heading', { name: 'Reset Your Password' })).toBeVisible()
    await expect(page.getByText(/expired or was already used/i)).toBeVisible()
    await expect(page.getByRole('textbox', { name: /email address/i })).toBeVisible()
    await expect(page.getByRole('button', { name: /Request New Reset Email/i })).toBeVisible()
    await expect(page.getByText('Audio Stories', { exact: true })).toHaveCount(0)

    expect(withoutCloudflareRumNoise(errors, telemetryFailures.length)).toEqual([])
  })
})


test.describe('HJ GROUPS TTS health', () => {
  test('Read Aloud falls back immediately to the installed device voice when no cloud provider is configured', async ({ page }) => {
    await page.addInitScript(() => {
      const state = { calls: 0, text: '' }
      Object.defineProperty(window, '__hjNativeTtsTestState', { value: state, configurable: true })
      const nativeSynthesis = {
        speak(utterance) {
          state.calls += 1
          state.text = String(utterance?.text || '')
          queueMicrotask(() => utterance?.onstart?.(new Event('start')))
        },
        cancel() {},
        pause() {},
        resume() {},
        getVoices() { return [{ name: 'Tamil', lang: 'ta-IN' }, { name: 'English India', lang: 'en-IN' }] },
      }
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: nativeSynthesis })
      window.SpeechSynthesisUtterance = class {
        constructor(text) {
          this.text = text
          this.rate = 1
          this.pitch = 1
          this.volume = 1
        }
      }
      const originalFetch = window.fetch.bind(window)
      window.fetch = async (input, init) => {
        if (String(input).endsWith('/health')) {
          return new Response(JSON.stringify({ ok: true, ttsConfigured: false }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return originalFetch(input, init)
      }
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect.poll(() => page.evaluate(() => Boolean(window.__hjEdgeTtsSpeechBridge))).toBe(true)
    await page.evaluate(() => window.speechSynthesis.speak(new SpeechSynthesisUtterance('வணக்கம் HJ GROUPS')))
    await expect.poll(() => page.evaluate(() => window.__hjNativeTtsTestState.calls)).toBe(1)
    expect(await page.evaluate(() => window.__hjNativeTtsTestState.text)).toBe('வணக்கம் HJ GROUPS')
  })

  test('production TTS endpoint returns playable audio', async ({ request }) => {
    test.skip(
      process.env.STRICT_TTS_QA !== 'true',
      'Set STRICT_TTS_QA=true to run the live TTS audio smoke test.'
    )

    test.setTimeout(90_000)

    const baseURL = process.env.PLAYWRIGHT_BASE_URL || 'https://hj-groups-web.pages.dev'

    const healthResponse = await request.get(baseURL + '/health')
    expect(healthResponse.status()).toBe(200)
    const health = await healthResponse.json()
    expect(health?.ttsProviders?.edge?.configured).toBe(true)

    const response = await request.post(baseURL + '/api/tts', {
      data: {
        text: 'வணக்கம் HJ GROUPS.',
        language_code: 'ta-IN',
        provider: 'auto',
        speaker: 'ratan',
        pace: 0.92,
        temperature: 0.35,
      },
      timeout: 80_000,
    })

    const status = response.status()
    const errorBody = status === 200 ? '' : await response.text()
    expect(status, errorBody).toBe(200)
    const contentType = String(response.headers()['content-type'] || '')
    expect(contentType).toMatch(/^audio\/mpeg(?:;|$)/i)

    const provider = String(response.headers()['x-tts-provider'] || '')
    expect(['sarvam', 'edge']).toContain(provider)

    const audio = await response.body()
    expect(audio.byteLength).toBeGreaterThan(1000)
  })
})

test.describe('HJ GROUPS Telegram streaming health', () => {
  test('Latest Episodes renders the 10 newest uploaded episodes globally in upload order', async ({ page }) => {
    const episodeResponsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.url().includes('/api/public-catalog')
    )

    await page.goto('/?qa-latest=' + Date.now(), { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Latest Episodes', { exact: true })).toBeVisible({ timeout: 20_000 })

    const response = await episodeResponsePromise
    expect(response.ok()).toBe(true)

    const payload = await response.json()
    expect(payload?.ok).toBe(true)
    const rows = payload.episodes
    expect(Array.isArray(rows)).toBe(true)

    const validRows = rows.filter((row) => !isTelegramDuplicateImportKey({
      storyId: row?.story_id,
      messageId: row?.telegram_message_id,
      sourcePeerId: row?.telegram_source_peer_id,
      importKey: row?.telegram_import_key,
    }))

    const expected = validRows
      .slice()
      .sort((a, b) => {
        const aTime = Date.parse(a?.created_at || '')
        const bTime = Date.parse(b?.created_at || '')
        if (Number.isFinite(aTime) && Number.isFinite(bTime) && bTime !== aTime) return bTime - aTime
        if (Number.isFinite(aTime) !== Number.isFinite(bTime)) return Number.isFinite(bTime) ? -1 : 1
        return (Number(b?.id) || 0) - (Number(a?.id) || 0)
      })
      .slice(0, 10)

    const latestTitles = page.locator('.latest-list .latest-item h3')
    await expect.poll(
      async () => latestTitles.count(),
      { timeout: 10_000 }
    ).toBe(Math.min(10, expected.length))
    const renderedTitles = await latestTitles.allTextContents()
    expect(renderedTitles).toEqual(expected.map((row) => row.title))
  })

  test('streaming server health and CORS preflight', async ({ request }) => {
    test.skip(
      process.env.E2E_PREVIEW_CORS_EXPECTED === 'false',
      'Preview-to-Worker CORS is pending the separately reviewed Worker PR #19 deployment.'
    )
    const streamingURL = String(
      process.env.PLAYWRIGHT_STREAMING_URL || 'https://hj-telegram-streaming.hilalaha1233203.workers.dev'
    ).trim().replace(/\/+$/, '')

    const health = await request.get(streamingURL + '/health')
    expect(health.status()).toBe(200)

    const preflight = await request.fetch(streamingURL + '/telegram/messages', {
      method: 'OPTIONS',
      headers: {
        Origin: process.env.PLAYWRIGHT_BASE_URL || 'https://hj-groups-web.pages.dev',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization',
      },
      maxRedirects: 0,
    })

    expect(
      preflight.status(),
      'OPTIONS must not redirect; browser CORS preflight rejects redirects'
    ).toBe(204)

    expect(
      preflight.headers()['access-control-allow-origin'],
      'streaming server must allow the website origin'
    ).toBe(process.env.PLAYWRIGHT_BASE_URL || 'https://hj-groups-web.pages.dev')
  })

  test('public preview audio episode accepts browser range playback without 416 or 5xx', async ({ page }) => {
    const catalogResponse = await page.request.get('/api/public-catalog')
    expect(catalogResponse.ok()).toBe(true)
    const catalog = await catalogResponse.json()
    const storiesById = new Map((catalog.stories || []).map((story) => [Number(story.id), story]))
    const candidates = (catalog.episodes || [])
      .filter((episode) => {
        const rawAccess = String(episode.access_type || 'free').toLowerCase()
        let accessTypes
        try {
          const parsed = JSON.parse(rawAccess)
          accessTypes = Array.isArray(parsed) ? parsed.map((value) => String(value).toLowerCase()) : [String(parsed).toLowerCase()]
        } catch {
          accessTypes = rawAccess.split(/[+,\s]+/)
        }
        return (
          episode.available !== false &&
          Number(episode.telegram_message_id) > 0 &&
          /^-100\d+$/.test(String(episode.telegram_source_peer_id || '')) &&
          accessTypes.includes('free') &&
          !accessTypes.some((value) => ['premium', 'vip', 'ads'].includes(value)) &&
          storiesById.has(Number(episode.story_id))
        )
      })
      .sort((a, b) => {
        const aNumber = Number(a.number || a.episode_number) || Number.MAX_SAFE_INTEGER
        const bNumber = Number(b.number || b.episode_number) || Number.MAX_SAFE_INTEGER
        return aNumber - bNumber
      })

    test.skip(
      candidates.length === 0,
      'No channel-pinned audio episode is imported yet; MTProto scan and selected import are prerequisites for live playback verification.'
    )

    const selected = candidates[0]
    const story = storiesById.get(Number(selected.story_id))
    const episodeNumber = Number(selected.number || selected.episode_number)
    expect(episodeNumber).toBeGreaterThan(0)

    await page.goto('/?qa-media=' + Date.now(), { waitUntil: 'domcontentloaded' })
    const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
    await expect(storyCard).toBeVisible({ timeout: 20_000 })
    await storyCard.click()

    const rangeSelect = page.locator('.episode-range-select')
    await expect(rangeSelect).toBeVisible({ timeout: 20_000 })
    const matchingRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
      options.map((option) => {
        const bounds = String(option.textContent || '').match(/\d+/g)?.map(Number) || []
        return { value: option.value, bounds }
      }).find(({ bounds }) => (
        bounds.length >= 2 && targetNumber >= bounds[0] && targetNumber <= bounds[1]
      )) || null
    ), episodeNumber)
    expect(matchingRange, 'episode range selector must expose the selected episode').not.toBeNull()
    await rangeSelect.selectOption(matchingRange.value)

    const episodeButton = page.locator('.details-episodes button').filter({
      hasText: new RegExp('^\\s*0*' + episodeNumber + '(?=\\D|$)'),
    }).first()
    await expect(episodeButton).toBeVisible()

    await page.route(/\/audio\/message\//i, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 300))
      await route.continue()
    })

    const mediaResponsePromise = page.waitForResponse(
      (response) => /\/audio\/message\//i.test(response.url()),
      { timeout: 30_000 }
    )
    await episodeButton.click()

    const mediaResponse = await mediaResponsePromise
    expect([200, 206]).toContain(
      mediaResponse.status(),
      'A channel-pinned Telegram audio source must return a successful media response.'
    )
    expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)

    if (mediaResponse.status() === 206) {
      expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/\d+$/)
    }

    const audio = page.locator('audio').first()
    await expect(audio).toHaveAttribute('src', /\/audio\/message\//i)
    await expect.poll(
      async () => audio.evaluate((element) => element.readyState),
      { timeout: 10_000 }
    ).toBeGreaterThan(0)
  })

  test('Back to Stories restores the populated catalogue instead of an empty detail shell', async ({ page }) => {
    const story = { id: 9901, title: 'QA Story Back Navigation', genre: 'Fantasy', language: 'Tamil', description: 'Navigation regression story.' }
    await page.route('**/api/public-catalog*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          stories: [{ ...story, cover_url: '', cover_path: '', status: 'available' }],
          episodes: [],
          books: [],
          videoStories: [],
          videoEpisodes: [],
        }),
      })
    })
    await page.goto('/?qa-story-back=' + Date.now(), { waitUntil: 'domcontentloaded' })
    const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
    await expect(storyCard).toBeVisible({ timeout: 20_000 })
    await storyCard.click()
    await expect(page.locator('.story-details-page')).toBeVisible()
    await page.getByRole('button', { name: /Back to Stories/i }).click()
    await expect(page.locator('.story-details-page')).toHaveCount(0)
    await expect(page.locator('.story-card').filter({ hasText: story.title }).first()).toBeVisible()
    await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible()
  })

  test('mobile episode range selector and Load More stay visible and functional', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/?qa-range=' + Date.now(), { waitUntil: 'domcontentloaded' })

    const storyCard = page.locator('.story-card').first()
    await expect(storyCard).toBeVisible({ timeout: 20_000 })
    await storyCard.click()

    const rangeSelect = page.locator('select[aria-label="Episode ranges"]').first()
    await expect(rangeSelect).toBeVisible({ timeout: 20_000 })

    const selectStyles = await rangeSelect.evaluate((element) => {
      const styles = getComputedStyle(element)
      return {
        color: styles.color,
        backgroundColor: styles.backgroundColor,
      }
    })
    expect(selectStyles.color).toBe('rgb(255, 255, 255)')
    expect(selectStyles.backgroundColor).toBe('rgb(20, 20, 43)')

    const viewport = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }))
    expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width)

    const caption = page.locator('.episode-range-caption')
    await expect(caption).toContainText('Showing episodes 1-50')

    const moreButton = page.getByRole('button', { name: /Load More Episodes/i })
    if (await moreButton.count()) {
      await expect(moreButton).toBeVisible()
      await moreButton.click()
      await expect(caption).toContainText('Showing episodes 51-100')
      await expect(page.locator('.details-episodes button').first()).toContainText('51')
    }
  })
})
