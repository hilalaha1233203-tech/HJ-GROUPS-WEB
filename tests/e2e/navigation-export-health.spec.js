import { test, expect } from '@playwright/test'

test.describe('HJ GROUPS navigation and export regression', () => {
  test('public and admin navigation remain usable without triggering media or data mutations', async ({ page }) => {
    test.skip(
      !process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD,
      'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD GitHub Actions secrets to enable authenticated QA.'
    )

    const consoleErrors = []
    const badResponses = []
    await page.route('https://cloudflareinsights.com/**', (route) => route.fulfill({
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': 'https://phase5-e2e-regression-202612.hj-groups-web.pages.dev',
        'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': '*',
      },
    }))
    await page.route('**/api/public-catalog*', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, stories: [], episodes: [], books: [], videoStories: [], videoEpisodes: [] }) }))
    await page.route('**/rest/v1/user_activity*', (route) => route.fulfill({ status: 201, headers: { 'content-type': 'application/json' }, body: '' }))
    const pageErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => pageErrors.push(error?.message || String(error)))
    page.on('response', (response) => {
      if (response.status() >= 400) {
        badResponses.push({
          status: response.status(),
          method: response.request().method(),
          url: response.url(),
        })
      }
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible({ timeout: 20_000 })

    // Read-only public navigation. Do not start audio/video playback or open a book reader.
    const firstStory = page.locator('.story-card').first()
    if (await firstStory.count()) {
      await firstStory.click()
      await expect(page.locator('.story-details-page').first()).toBeVisible()
      await expect(page.getByRole('button', { name: /Back to Stories/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Back to Stories/i }).first().click()
      await expect(page.locator('.story-details-page')).toHaveCount(0)
    }

    await page.getByRole('button', { name: /Books/i }).last().click()
    const firstBook = page.locator('.media-catalog-card').first()
    if (await firstBook.count()) {
      await firstBook.click()
      await expect(page.locator('.story-details-page').first()).toBeVisible()
      await expect(page.getByRole('button', { name: /Back to Books/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Back to Books/i }).first().click()
      await expect(page.getByRole('button', { name: /Book Language: All/i }).first()).toBeVisible()
    }

    await page.getByRole('button', { name: /Videos/i }).last().click()
    const firstVideo = page.locator('.media-catalog-card').first()
    if (await firstVideo.count()) {
      await firstVideo.click()
      await expect(page.locator('.story-details-page').first()).toBeVisible()
      await expect(page.getByRole('button', { name: /Back to Videos/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Back to Videos/i }).first().click()
      await expect(page.getByRole('button', { name: /Video Language: All/i }).first()).toBeVisible()
    }

    // Authenticate before opening account/admin-only sections.
    const login = page.getByRole('button', { name: /login/i }).first()
    await login.click()
    await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /password login/i }).first().click()
    await page.locator('.auth-field input[type="email"]').last().fill(process.env.E2E_ADMIN_EMAIL)
    await page.locator('.auth-field input[type="password"]').last().fill(process.env.E2E_ADMIN_PASSWORD)
    await page.getByRole('button', { name: /^login$/i }).click()
    await expect(page.getByRole('button', { name: /Admin/i }).first()).toBeVisible({ timeout: 20_000 })

    // Account settings are inspected only; no profile/settings values are changed.
    await page.getByRole('button', { name: /Account/i }).last().click()
    await expect(page.getByRole('button', { name: /Settings/i }).first()).toBeVisible()
    await page.getByRole('button', { name: /Settings/i }).first().click()
    await expect(page.getByText('Personalize & Protect Your Account', { exact: true })).toBeVisible()
    await expect(page.getByText('RECOVERY & SECURITY', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /Back/i }).first().click()
    await expect(page.getByText(/Administrator email is protected here/i)).toBeVisible()

    // Admin Analytics is opened read-only. The export button is checked for UI
    // presence only; it is not clicked because the Pages service-role binding
    // is an outstanding owner-approved Production configuration dependency.
    await page.getByRole('button', { name: /Admin/i }).first().click()
    const adminOverlay = page.locator('.admin-overlay')
    await expect(adminOverlay).toBeVisible()
    await adminOverlay.getByRole('button', { name: /Analytics/i }).first().click()
    await expect(adminOverlay.locator('.admin-episode-analytics')).toBeVisible()
    await expect(adminOverlay.getByRole('button', { name: /Download User Data/i })).toBeVisible()

    await page.setViewportSize({ width: 390, height: 844 })
    const mobileMetrics = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }))
    expect(mobileMetrics.scrollWidth).toBeLessThanOrEqual(mobileMetrics.width)

    expect(pageErrors, 'unexpected page errors').toEqual([])
    expect(badResponses, 'unexpected HTTP 4xx/5xx responses').toEqual([])
    expect(consoleErrors, 'unexpected console errors; failed HTTP responses: ' + JSON.stringify(badResponses)).toEqual([])
  })

  test('admin user export rejects unauthenticated requests', async ({ request }) => {
    const response = await request.get('/api/admin/user-export.xlsx?range=7d')
    expect(response.status()).toBe(401)
  })
})
