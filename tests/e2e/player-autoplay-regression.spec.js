import { test, expect } from '@playwright/test'

test.use({
  viewport: { width: 412, height: 915 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  launchOptions: { args: ['--autoplay-policy=user-gesture-required'] },
})

test('mobile player keeps playing a previously failing cold-cache episode', async ({ page }) => {
  let blockedActivityWrites = 0
  await page.route('**/rest/v1/user_activity*', async (route) => {
    if (route.request().method() === 'POST') {
      blockedActivityWrites += 1
      await route.fulfill({ status: 204, body: '' })
      return
    }
    await route.continue()
  })

  await page.addInitScript(() => {
    window.__hjPlaybackDiagnostics = []
    window.addEventListener('hj-playback-diagnostic', (event) => {
      window.__hjPlaybackDiagnostics.push(event.detail)
    })
  })

  const catalogResponse = await page.request.get('/api/public-catalog')
  expect(catalogResponse.ok()).toBe(true)
  const catalog = await catalogResponse.json()
  const episode = (catalog.episodes || []).find((item) => Number(item.telegram_message_id) === 25)
  expect(episode, 'the previously failing free episode must exist in the public catalog').toBeTruthy()
  const story = (catalog.stories || []).find((item) => Number(item.id) === Number(episode.story_id))
  expect(story, 'the source story must exist in the public catalog').toBeTruthy()
  const episodeNumber = Number(episode.number || episode.episode_number)
  expect(episodeNumber).toBe(5)

  await page.goto('/?qa-player-autoplay=' + Date.now(), { waitUntil: 'domcontentloaded' })
  const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
  await expect(storyCard).toBeVisible({ timeout: 20_000 })
  await storyCard.click()

  const rangeSelect = page.locator('.episode-range-select')
  await expect(rangeSelect).toBeVisible({ timeout: 20_000 })
  const matchingRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
    options.map((option) => {
      const bounds = String(option.textContent || '').match(/\d+/g)?.map(Number) || []
      return { value: option.value, bounds }
    }).find(({ bounds }) => bounds.length >= 2 && targetNumber >= bounds[0] && targetNumber <= bounds[1]) || null
  ), episodeNumber)
  expect(matchingRange, 'episode range selector must include episode 5').not.toBeNull()
  await rangeSelect.selectOption(matchingRange.value)

  const episodeButton = page.locator('.details-episodes button').filter({
    hasText: new RegExp('^\\s*0*' + episodeNumber + '(?=\\D|$)'),
  }).first()
  await expect(episodeButton).toBeVisible()

  const mediaResponsePromise = page.waitForResponse(
    (response) => {
      try {
        return response.request().method() === 'GET' && new URL(response.url()).pathname === '/audio/message/25'
      } catch {
        return false
      }
    },
    { timeout: 30_000 },
  )
  await episodeButton.click()
  const mediaResponse = await mediaResponsePromise
  expect(mediaResponse.status()).toBe(206)
  expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/20952828$/)
  expect(mediaResponse.headers()['x-hj-telegram-source']).toBe('mtproto-channel')
  const playbackTraceId = new URL(mediaResponse.url()).searchParams.get('hj_trace_id')
  expect(playbackTraceId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

  const audio = page.locator('audio').first()
  await expect(audio).toHaveAttribute('src', /\/audio\/message\/25/)
  await expect.poll(
    async () => audio.evaluate((element) => element.readyState),
    { timeout: 15_000 },
  ).toBeGreaterThanOrEqual(2)

  try {
    await expect.poll(
      async () => audio.evaluate((element) => element.currentTime),
      { timeout: 20_000 },
      'audio currentTime should advance after the user selects episode 5',
    ).toBeGreaterThan(2.5)
    await page.waitForTimeout(1000)
    const state = await audio.evaluate((element) => ({
      paused: element.paused,
      currentTime: element.currentTime,
      duration: element.duration,
      readyState: element.readyState,
      networkState: element.networkState,
      errorCode: element.error?.code || null,
      buffered: Array.from({ length: element.buffered.length }, (_, index) => ({
        start: element.buffered.start(index),
        end: element.buffered.end(index),
      })),
    }))
    expect(state.paused, JSON.stringify(state)).toBe(false)

    await expect.poll(
      async () => page.evaluate((traceId) => (
        (window.__hjPlaybackDiagnostics || []).some((item) => item?.playbackTraceId === traceId)
      ), playbackTraceId),
      { timeout: 5_000 },
      'the support diagnostics should capture the playback trace ID while streaming',
    ).toBe(true)
    const correlatedDiagnostic = await page.evaluate((traceId) => (
      (window.__hjPlaybackDiagnostics || []).find((item) => item?.playbackTraceId === traceId) || null
    ), playbackTraceId)
    expect(String(correlatedDiagnostic?.storyId || '')).toMatch(new RegExp(String(episode.story_id) + '    expect(Number(correlatedDiagnostic?.episodeId)).toBe(Number(episode.id))
    expect(Number(correlatedDiagnostic?.episodeNumber)).toBe(episodeNumber)
    expect(Number(correlatedDiagnostic?.telegramMessageId)).toBe(25)
    expect(String(correlatedDiagnostic?.sourcePeerId)).toBe('-1004407564857')
  } catch (error) {
    const state = await audio.evaluate((element) => ({
      paused: element.paused,
      currentTime: element.currentTime,
      duration: element.duration,
      readyState: element.readyState,
      networkState: element.networkState,
      errorCode: element.error?.code || null,
      errorMessage: element.error?.message || null,
    }))
    const diagnostics = await page.evaluate(() => window.__hjPlaybackDiagnostics || [])
    throw new Error('Mobile autoplay regression: ' + JSON.stringify({
      state,
      diagnostics: diagnostics.slice(-12),
      blockedActivityWrites,
      cause: error.message,
    }), { cause: error })
  } finally {
    await audio.evaluate((element) => element.pause()).catch(() => {})
  }
})


test('admin-authorized mobile player streams a protected cold-cache episode without pausing', async ({ page }) => {
  test.skip(
    !process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD,
    'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD to verify protected playback.',
  )

  await page.route('**/rest/v1/user_activity*', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 204, body: '' })
      return
    }
    await route.continue()
  })
  await page.addInitScript(() => {
    window.__hjPlaybackDiagnostics = []
    window.addEventListener('hj-playback-diagnostic', (event) => {
      window.__hjPlaybackDiagnostics.push(event.detail)
    })
  })

  const catalogResponse = await page.request.get('/api/public-catalog')
  expect(catalogResponse.ok()).toBe(true)
  const catalog = await catalogResponse.json()
  const episode = (catalog.episodes || []).find((item) => Number(item.telegram_message_id) === 965)
  expect(episode, 'the protected episode must exist in the public catalog').toBeTruthy()
  const story = (catalog.stories || []).find((item) => Number(item.id) === Number(episode.story_id))
  expect(story).toBeTruthy()
  const episodeNumber = Number(episode.number || episode.episode_number)
  expect(episodeNumber).toBe(801)

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const login = page.getByRole('button', { name: /login/i }).first()
  await expect(login).toBeVisible({ timeout: 20_000 })
  await login.click()
  await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /password login/i }).first().click()
  await page.locator('.auth-field input[type="email"]').last().fill(process.env.E2E_ADMIN_EMAIL)
  await page.locator('.auth-field input[type="password"]').last().fill(process.env.E2E_ADMIN_PASSWORD)
  await page.getByRole('button', { name: /^login$/i }).click()
  await expect(page.getByRole('button', { name: /admin/i }).first()).toBeVisible({ timeout: 20_000 })

  const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
  await expect(storyCard).toBeVisible({ timeout: 20_000 })
  await storyCard.click()
  const rangeSelect = page.locator('.episode-range-select')
  await expect(rangeSelect).toBeVisible({ timeout: 20_000 })
  const matchingRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
    options.map((option) => {
      const bounds = String(option.textContent || '').match(/\d+/g)?.map(Number) || []
      return { value: option.value, bounds }
    }).find(({ bounds }) => bounds.length >= 2 && targetNumber >= bounds[0] && targetNumber <= bounds[1]) || null
  ), episodeNumber)
  expect(matchingRange).not.toBeNull()
  await rangeSelect.selectOption(matchingRange.value)

  const episodeButton = page.locator('.details-episodes button').filter({
    hasText: new RegExp('^\\s*0*' + episodeNumber + '(?=\\D|$)'),
  }).first()
  await expect(episodeButton).toBeVisible()
  const mediaResponsePromise = page.waitForResponse(
    (response) => {
      try {
        return response.request().method() === 'GET' && new URL(response.url()).pathname === '/audio/message/965'
      } catch {
        return false
      }
    },
    { timeout: 45_000 },
  )
  await episodeButton.click()
  const mediaResponse = await mediaResponsePromise
  expect(mediaResponse.status()).toBe(206)
  expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/30789665$/)
  expect(mediaResponse.headers()['x-hj-telegram-source']).toBe('mtproto-channel')
  const playbackTraceId = new URL(mediaResponse.url()).searchParams.get('hj_trace_id')
  expect(playbackTraceId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

  const audio = page.locator('audio').first()
  await expect(audio).toHaveAttribute('src', /\/audio\/message\/965/)
  await expect.poll(
    async () => audio.evaluate((element) => element.readyState),
    { timeout: 20_000 },
  ).toBeGreaterThanOrEqual(2)
  await expect.poll(
    async () => audio.evaluate((element) => element.currentTime),
    { timeout: 25_000 },
  ).toBeGreaterThan(2.5)
  await page.waitForTimeout(1000)
  const state = await audio.evaluate((element) => ({
    paused: element.paused,
    currentTime: element.currentTime,
    readyState: element.readyState,
    networkState: element.networkState,
    errorCode: element.error?.code || null,
  }))
  expect(state.paused, JSON.stringify(state)).toBe(false)

  await expect.poll(
    async () => page.evaluate((traceId) => (
      (window.__hjPlaybackDiagnostics || []).some((item) => item?.playbackTraceId === traceId)
    ), playbackTraceId),
    { timeout: 5_000 },
  ).toBe(true)
  const diagnostic = await page.evaluate((traceId) => (
    (window.__hjPlaybackDiagnostics || []).find((item) => item?.playbackTraceId === traceId) || null
  ), playbackTraceId)
  expect(Number(diagnostic?.storyId)).toBe(Number(episode.story_id))
  expect(Number(diagnostic?.episodeId)).toBe(Number(episode.id))
  expect(Number(diagnostic?.episodeNumber)).toBe(episodeNumber)
  expect(Number(diagnostic?.telegramMessageId)).toBe(965)
  expect(String(diagnostic?.sourcePeerId)).toBe('-1004407564857')

  await audio.evaluate((element) => element.pause()).catch(() => {})
})
))
    expect(String(correlatedDiagnostic?.storyTitle || '')).toBe(String(story.title || ''))
    expect(Number(correlatedDiagnostic?.episodeId)).toBe(Number(episode.id))
    expect(Number(correlatedDiagnostic?.episodeNumber)).toBe(episodeNumber)
    expect(Number(correlatedDiagnostic?.telegramMessageId)).toBe(25)
    expect(String(correlatedDiagnostic?.sourcePeerId)).toBe('-1004407564857')
  } catch (error) {
    const state = await audio.evaluate((element) => ({
      paused: element.paused,
      currentTime: element.currentTime,
      duration: element.duration,
      readyState: element.readyState,
      networkState: element.networkState,
      errorCode: element.error?.code || null,
      errorMessage: element.error?.message || null,
    }))
    const diagnostics = await page.evaluate(() => window.__hjPlaybackDiagnostics || [])
    throw new Error('Mobile autoplay regression: ' + JSON.stringify({
      state,
      diagnostics: diagnostics.slice(-12),
      blockedActivityWrites,
      cause: error.message,
    }), { cause: error })
  } finally {
    await audio.evaluate((element) => element.pause()).catch(() => {})
  }
})


test('admin-authorized mobile player streams a protected cold-cache episode without pausing', async ({ page }) => {
  test.skip(
    !process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD,
    'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD to verify protected playback.',
  )

  await page.route('**/rest/v1/user_activity*', async (route) => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 204, body: '' })
      return
    }
    await route.continue()
  })
  await page.addInitScript(() => {
    window.__hjPlaybackDiagnostics = []
    window.addEventListener('hj-playback-diagnostic', (event) => {
      window.__hjPlaybackDiagnostics.push(event.detail)
    })
  })

  const catalogResponse = await page.request.get('/api/public-catalog')
  expect(catalogResponse.ok()).toBe(true)
  const catalog = await catalogResponse.json()
  const episode = (catalog.episodes || []).find((item) => Number(item.telegram_message_id) === 965)
  expect(episode, 'the protected episode must exist in the public catalog').toBeTruthy()
  const story = (catalog.stories || []).find((item) => Number(item.id) === Number(episode.story_id))
  expect(story).toBeTruthy()
  const episodeNumber = Number(episode.number || episode.episode_number)
  expect(episodeNumber).toBe(801)

  await page.goto('/', { waitUntil: 'domcontentloaded' })
  const login = page.getByRole('button', { name: /login/i }).first()
  await expect(login).toBeVisible({ timeout: 20_000 })
  await login.click()
  await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /password login/i }).first().click()
  await page.locator('.auth-field input[type="email"]').last().fill(process.env.E2E_ADMIN_EMAIL)
  await page.locator('.auth-field input[type="password"]').last().fill(process.env.E2E_ADMIN_PASSWORD)
  await page.getByRole('button', { name: /^login$/i }).click()
  await expect(page.getByRole('button', { name: /admin/i }).first()).toBeVisible({ timeout: 20_000 })

  const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
  await expect(storyCard).toBeVisible({ timeout: 20_000 })
  await storyCard.click()
  const rangeSelect = page.locator('.episode-range-select')
  await expect(rangeSelect).toBeVisible({ timeout: 20_000 })
  const matchingRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
    options.map((option) => {
      const bounds = String(option.textContent || '').match(/\d+/g)?.map(Number) || []
      return { value: option.value, bounds }
    }).find(({ bounds }) => bounds.length >= 2 && targetNumber >= bounds[0] && targetNumber <= bounds[1]) || null
  ), episodeNumber)
  expect(matchingRange).not.toBeNull()
  await rangeSelect.selectOption(matchingRange.value)

  const episodeButton = page.locator('.details-episodes button').filter({
    hasText: new RegExp('^\\s*0*' + episodeNumber + '(?=\\D|$)'),
  }).first()
  await expect(episodeButton).toBeVisible()
  const mediaResponsePromise = page.waitForResponse(
    (response) => {
      try {
        return response.request().method() === 'GET' && new URL(response.url()).pathname === '/audio/message/965'
      } catch {
        return false
      }
    },
    { timeout: 45_000 },
  )
  await episodeButton.click()
  const mediaResponse = await mediaResponsePromise
  expect(mediaResponse.status()).toBe(206)
  expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/30789665$/)
  expect(mediaResponse.headers()['x-hj-telegram-source']).toBe('mtproto-channel')
  const playbackTraceId = new URL(mediaResponse.url()).searchParams.get('hj_trace_id')
  expect(playbackTraceId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

  const audio = page.locator('audio').first()
  await expect(audio).toHaveAttribute('src', /\/audio\/message\/965/)
  await expect.poll(
    async () => audio.evaluate((element) => element.readyState),
    { timeout: 20_000 },
  ).toBeGreaterThanOrEqual(2)
  await expect.poll(
    async () => audio.evaluate((element) => element.currentTime),
    { timeout: 25_000 },
  ).toBeGreaterThan(2.5)
  await page.waitForTimeout(1000)
  const state = await audio.evaluate((element) => ({
    paused: element.paused,
    currentTime: element.currentTime,
    readyState: element.readyState,
    networkState: element.networkState,
    errorCode: element.error?.code || null,
  }))
  expect(state.paused, JSON.stringify(state)).toBe(false)

  await expect.poll(
    async () => page.evaluate((traceId) => (
      (window.__hjPlaybackDiagnostics || []).some((item) => item?.playbackTraceId === traceId)
    ), playbackTraceId),
    { timeout: 5_000 },
  ).toBe(true)
  const diagnostic = await page.evaluate((traceId) => (
    (window.__hjPlaybackDiagnostics || []).find((item) => item?.playbackTraceId === traceId) || null
  ), playbackTraceId)
  expect(Number(diagnostic?.storyId)).toBe(Number(episode.story_id))
  expect(Number(diagnostic?.episodeId)).toBe(Number(episode.id))
  expect(Number(diagnostic?.episodeNumber)).toBe(episodeNumber)
  expect(Number(diagnostic?.telegramMessageId)).toBe(965)
  expect(String(diagnostic?.sourcePeerId)).toBe('-1004407564857')

  await audio.evaluate((element) => element.pause()).catch(() => {})
})
