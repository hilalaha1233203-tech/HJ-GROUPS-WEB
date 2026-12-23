import { test, expect } from '@playwright/test'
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


test.use({
  viewport: { width: 412, height: 915 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 2,
  launchOptions: { args: ['--autoplay-policy=user-gesture-required'] },
})


async function expectMediaReadyWithDiagnostics(page, audio, label, timeout = 20_000) {
  try {
    await expect.poll(
      async () => audio.evaluate((element) => element.readyState),
      { timeout },
    ).toBeGreaterThanOrEqual(2)
  } catch (error) {
    const state = await audio.evaluate((element) => ({
      paused: element.paused,
      currentTime: element.currentTime,
      duration: Number.isFinite(element.duration) ? element.duration : null,
      readyState: element.readyState,
      networkState: element.networkState,
      errorCode: element.error?.code ?? null,
      errorMessage: String(element.error?.message || '').slice(0, 160),
      currentPath: (() => { try { return new URL(element.currentSrc || element.src, location.href).pathname } catch { return '' } })(),
      buffered: Array.from({ length: Math.min(element.buffered.length, 4) }, (_, index) => ({
        start: Number(element.buffered.start(index).toFixed(2)),
        end: Number(element.buffered.end(index).toFixed(2)),
      })),
    })).catch(() => null)
    const diagnostics = await page.evaluate(() => (window.__hjPlaybackDiagnostics || []).slice(-20).map((item) => ({
      event: item?.event ?? null,
      at: item?.at ?? null,
      playbackTraceId: item?.playbackTraceId ?? null,
      requestId: item?.requestId ?? null,
      episodeId: item?.episodeId ?? null,
      episodeNumber: item?.episodeNumber ?? null,
      telegramMessageId: item?.telegramMessageId ?? null,
      sourcePeerId: item?.sourcePeerId ?? null,
      readyState: item?.readyState ?? null,
      networkState: item?.networkState ?? null,
      mediaErrorCode: item?.mediaErrorCode ?? null,
      mediaErrorMessage: String(item?.mediaErrorMessage || '').slice(0, 160),
      currentTime: item?.currentTime ?? null,
      buffered: item?.buffered ?? [],
      online: item?.online ?? null,
      visibility: item?.visibility ?? null,
    }))).catch(() => [])
    throw new Error(label + ': media did not reach HAVE_CURRENT_DATA: ' + JSON.stringify({ state, diagnostics }), { cause: error })
  }
}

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
      const bounds = (String(option.textContent || '').match(/[0-9]+/g) || []).map(Number)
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
  let mediaResponse
  try {
    mediaResponse = await mediaResponsePromise
  } catch (error) {
    const browserState = await page.evaluate(() => {
      const audio = document.querySelector('audio')
      return {
        url: location.pathname,
        audioPresent: Boolean(audio),
        audioSrc: audio ? (audio.currentSrc || audio.src || '').split('?')[0] : null,
        paused: audio ? audio.paused : null,
        readyState: audio ? audio.readyState : null,
        networkState: audio ? audio.networkState : null,
        errorCode: audio && audio.error ? audio.error.code : null,
        playerVisible: Boolean(document.querySelector('.audio-player, .full-player, [class*="player"]')),
        adminNavVisible: Boolean(document.querySelector('.bottom-nav.admin-bottom-nav')),
      }
    })
    throw new Error('Protected playback did not issue the expected Worker request: ' + JSON.stringify({
      browserState,
      diagnostics: (window.__hjPlaybackDiagnostics || []).slice(-12),
      cause: error.message,
    }), { cause: error })
  }
  expect(mediaResponse.status()).toBe(206)
  expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/20952828$/)
  expect(mediaResponse.headers()['x-hj-telegram-source']).toBe('mtproto-channel')
  const playbackTraceId = new URL(mediaResponse.url()).searchParams.get('hj_trace_id')
  expect(playbackTraceId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

  const audio = page.locator('audio').first()
  await expect(audio).toHaveAttribute('src', /\/audio\/message\/25/)
  await expectMediaReadyWithDiagnostics(page, audio, 'Free episode readiness', 15_000)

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
      errorCode: (element.error && element.error.code) || null,
      buffered: Array.from({ length: element.buffered.length }, (_, index) => ({
        start: element.buffered.start(index),
        end: element.buffered.end(index),
      })),
    }))
    expect(state.paused, JSON.stringify(state)).toBe(false)

    const speedPicker = page.locator('.player-options select').first()
    await expect(speedPicker).toBeVisible()
    await speedPicker.selectOption('1.5')
    await expect.poll(() => audio.evaluate((element) => element.playbackRate)).toBe(1.5)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('hj-tts-speed', { detail: 0.75 })))
    await expect(speedPicker).toHaveValue('1.5')
    await expect.poll(() => audio.evaluate((element) => element.playbackRate)).toBe(1.5)

    await expect.poll(
      async () => page.evaluate((traceId) => (
        (window.__hjPlaybackDiagnostics || []).some((item) => (item && item.playbackTraceId) === traceId)
      ), playbackTraceId),
      { timeout: 5_000 },
      'the support diagnostics should capture the playback trace ID while streaming',
    ).toBe(true)
    const correlatedDiagnostic = await page.evaluate((traceId) => (
      (window.__hjPlaybackDiagnostics || []).find((item) => (item && item.playbackTraceId) === traceId) || null
    ), playbackTraceId)
    expect(String((correlatedDiagnostic && correlatedDiagnostic.storyId) || '').endsWith(String(episode.story_id))).toBe(true)
    expect(String((correlatedDiagnostic && correlatedDiagnostic.storyTitle) || '')).toBe(String(story.title || ''))
    expect(Number((correlatedDiagnostic && correlatedDiagnostic.episodeId))).toBe(Number(episode.id))
    expect(Number((correlatedDiagnostic && correlatedDiagnostic.episodeNumber))).toBe(episodeNumber)
    expect(Number((correlatedDiagnostic && correlatedDiagnostic.telegramMessageId))).toBe(25)
    expect(String((correlatedDiagnostic && correlatedDiagnostic.sourcePeerId))).toBe('-1004407564857')
  } catch (error) {
    const state = await audio.evaluate((element) => ({
      paused: element.paused,
      currentTime: element.currentTime,
      duration: element.duration,
      readyState: element.readyState,
      networkState: element.networkState,
      errorCode: (element.error && element.error.code) || null,
      errorMessage: (element.error && element.error.message) || null,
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
  // The protected flow includes auth, ticket issuance and a cold Telegram stream.
  // Keep enough time for the 45s request diagnostic to report before Playwright closes the page.
  test.setTimeout(150_000)
  const playbackProbe = { dialogs: [], pageErrors: [], consoleErrors: [], requests: [], responses: [] }
  page.on('dialog', async (dialog) => {
    playbackProbe.dialogs.push({ type: dialog.type(), message: String(dialog.message()).slice(0, 240) })
    await dialog.dismiss().catch(() => {})
  })
  page.on('pageerror', (error) => playbackProbe.pageErrors.push(String((error && error.message) || error).slice(0, 300)))
  page.on('console', (message) => {
    if (message.type() === 'error') playbackProbe.consoleErrors.push(String(message.text()).slice(0, 300))
  })
  page.on('request', (request) => {
    try {
      const url = new URL(request.url())
      if (['/audio/', '/video/', '/media-ticket/', '/api/'].some((prefix) => url.pathname.startsWith(prefix))) playbackProbe.requests.push({ method: request.method(), path: url.pathname })
    } catch {}
  })
  page.on('response', (response) => {
    try {
      const url = new URL(response.url())
      if (['/audio/', '/video/', '/media-ticket/', '/api/'].some((prefix) => url.pathname.startsWith(prefix))) playbackProbe.responses.push({ status: response.status(), path: url.pathname })
    } catch {}
  })
  const adminCredentialsPresent = Boolean(process.env.E2E_ADMIN_EMAIL && process.env.E2E_ADMIN_PASSWORD)
  console.log('[protected-e2e] admin_credentials_present=' + adminCredentialsPresent)
  test.skip(
    !adminCredentialsPresent,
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
  const adminNavigation = page.locator('.bottom-nav.admin-bottom-nav')
  const hasVerifiedAdminRole = await adminNavigation.isVisible().catch(() => false)
    || await adminNavigation.waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false)
  console.log('[protected-e2e] verified_admin_role=' + hasVerifiedAdminRole)
  test.skip(
    !hasVerifiedAdminRole,
    'E2E_ADMIN_EMAIL is not a verified HJ admin (app_metadata.role=admin); protected playback is not exercised.',
  )

  const storyCard = page.locator('.story-card').filter({ hasText: story.title }).first()
  await expect(storyCard).toBeVisible({ timeout: 20_000 })
  await storyCard.click()
  const rangeSelect = page.locator('.episode-range-select')
  await expect(rangeSelect).toBeVisible({ timeout: 20_000 })
  const matchingRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
    options.map((option) => {
      const bounds = (String(option.textContent || '').match(/[0-9]+/g) || []).map(Number)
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
  let mediaResponse
  try {
    mediaResponse = await mediaResponsePromise
  } catch (error) {
    const browserState = await page.evaluate(() => {
      const audio = document.querySelector('audio')
      return {
        url: location.pathname,
        audioPresent: Boolean(audio),
        audioSrc: audio ? (audio.currentSrc || audio.src || '').split('?')[0] : null,
        paused: audio ? audio.paused : null,
        readyState: audio ? audio.readyState : null,
        networkState: audio ? audio.networkState : null,
        errorCode: audio && audio.error ? audio.error.code : null,
        playerVisible: Boolean(document.querySelector('.audio-player, .full-player, [class*="player"]')),
      }
    })
    const diagnostics = await page.evaluate(() => (window.__hjPlaybackDiagnostics || []).slice(-12))
    throw new Error('Protected playback did not issue the expected Worker request: ' + JSON.stringify({
      browserState,
      diagnostics,
      playbackProbe,
      cause: error.message,
    }), { cause: error })
  }
  expect(mediaResponse.status()).toBe(206)
  expect(mediaResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  expect(mediaResponse.headers()['content-range'] || '').toMatch(/^bytes \d+-\d+\/30789665$/)
  expect(mediaResponse.headers()['x-hj-telegram-source']).toBe('mtproto-channel')
  const playbackTraceId = new URL(mediaResponse.url()).searchParams.get('hj_trace_id')
  expect(playbackTraceId).toMatch(/^[A-Za-z0-9_-]{16,64}$/)

  const audio = page.locator('audio').first()
  await expect(audio).toHaveAttribute('src', /\/audio\/message\/965/)
  await expectMediaReadyWithDiagnostics(page, audio, 'Protected episode 801 readiness', 20_000)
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
    errorCode: (element.error && element.error.code) || null,
  }))
  expect(state.paused, JSON.stringify(state)).toBe(false)

  // Reproduce the reported 30-second handoff before choosing episode 820.
  await audio.evaluate((element) => { element.currentTime = 30 })
  await expect.poll(
    async () => audio.evaluate((element) => element.currentTime),
    { timeout: 10_000 },
    'episode 801 must reach the 30-second handoff position',
  ).toBeGreaterThanOrEqual(30)

  await expect.poll(
    async () => page.evaluate((traceId) => (
      (window.__hjPlaybackDiagnostics || []).some((item) => (item && item.playbackTraceId) === traceId)
    ), playbackTraceId),
    { timeout: 5_000 },
  ).toBe(true)
  const diagnostic = await page.evaluate((traceId) => (
    (window.__hjPlaybackDiagnostics || []).find((item) => (item && item.playbackTraceId) === traceId) || null
  ), playbackTraceId)
  console.log('[protected-e2e] diagnostic_identity=' + JSON.stringify({
    event: diagnostic?.event || null,
    storyId: diagnostic?.storyId ?? null,
    episodeId: diagnostic?.episodeId ?? null,
    episodeNumber: diagnostic?.episodeNumber ?? null,
    telegramMessageId: diagnostic?.telegramMessageId ?? null,
    sourcePeerId: diagnostic?.sourcePeerId ?? null,
  }))
  const diagnosticStoryId = String((diagnostic && diagnostic.storyId) || '').replace(/^tg-story-/, '')
  expect(Number(diagnosticStoryId), JSON.stringify(diagnostic)).toBe(Number(episode.story_id))
  expect(Number((diagnostic && diagnostic.episodeId))).toBe(Number(episode.id))
  expect(Number((diagnostic && diagnostic.episodeNumber))).toBe(episodeNumber)
  expect(Number((diagnostic && diagnostic.telegramMessageId))).toBe(965)
  expect(String((diagnostic && diagnostic.sourcePeerId))).toBe('-1004407564857')

  // Regression: after episode 801 has advanced, selecting episode 820 must
  // start the new source at its own beginning rather than inheriting 801's playhead.
  const nextEpisode = (catalog.episodes || []).find((item) =>
    Number(item.story_id) === Number(story.id) &&
    Number(item.number || item.episode_number) === 820
  )
  expect(nextEpisode, 'episode 820 must exist in the same story for the switch regression').toBeTruthy()
  const nextNumber = Number(nextEpisode.number || nextEpisode.episode_number)
  const nextMessageId = Number(nextEpisode.telegram_message_id)
  expect(nextMessageId, 'episode 820 must have a Telegram message mapping').toBeGreaterThan(0)
  const nextRange = await rangeSelect.locator('option').evaluateAll((options, targetNumber) => (
    options.map((option) => {
      const bounds = (String(option.textContent || '').match(/[0-9]+/g) || []).map(Number)
      return { value: option.value, bounds }
    }).find(({ bounds }) => bounds.length >= 2 && targetNumber >= bounds[0] && targetNumber <= bounds[1]) || null
  ), nextNumber)
  expect(nextRange).not.toBeNull()
  await rangeSelect.selectOption(nextRange.value)
  const nextButton = page.locator('.details-episodes button').filter({
    hasText: new RegExp('^\\s*0*' + nextNumber + '(?=\\D|$)'),
  }).first()
  await expect(nextButton).toBeVisible()
  // Minimize the expanded player overlay so it cannot intercept the episode-list tap.
  const minimizePlayer = page.getByRole('button', { name: /minimize player/i })
  if (await minimizePlayer.isVisible().catch(() => false)) await minimizePlayer.click()
  const nextResponsePromise = page.waitForResponse((response) => {
    try {
      return response.request().method() === 'GET' && new URL(response.url()).pathname === '/audio/message/' + nextMessageId
    } catch {
      return false
    }
  }, { timeout: 45_000 })
  await nextButton.click()
  const nextResponse = await nextResponsePromise
  expect(nextResponse.status()).toBe(206)
  expect(nextResponse.headers()['content-type'] || '').toMatch(/^audio\//i)
  await expect(audio).toHaveAttribute('src', new RegExp('/audio/message/' + nextMessageId))
  await expectMediaReadyWithDiagnostics(page, audio, 'Protected next episode readiness', 20_000)
  await expect.poll(
    async () => audio.evaluate((element) => element.currentTime),
    { timeout: 5_000 },
    'episode 820 must begin near zero after switching from episode 801',
  ).toBeLessThan(3)
  await expect.poll(
    async () => audio.evaluate((element) => element.currentTime),
    { timeout: 15_000 },
    'episode 820 playback must advance after the switch',
  ).toBeGreaterThan(2.5)

  await audio.evaluate((element) => element.pause()).catch(() => {})
})
