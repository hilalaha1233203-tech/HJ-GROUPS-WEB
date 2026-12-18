import { test, expect } from '@playwright/test'

test.describe('HJ GROUPS admin health', () => {
  test('current admin navigation and content workflows render without mutations', async ({ page }) => {
    test.skip(
      !process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD,
      'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD GitHub Actions secrets to enable admin QA.'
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

    const login = page.getByRole('button', { name: /login/i }).first()
    await expect(login).toBeVisible({ timeout: 20_000 })
    await login.click()
    await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /password login/i }).first().click()

    const emailInput = page.locator('.auth-field input[type="email"]').last()
    const passwordInput = page.locator('.auth-field input[type="password"]').last()
    await emailInput.fill(process.env.E2E_ADMIN_EMAIL)
    await passwordInput.fill(process.env.E2E_ADMIN_PASSWORD)
    await page.getByRole('button', { name: /^login$/i }).click()

    const adminButton = page.getByRole('button', { name: /admin/i }).first()
    await expect(adminButton).toBeVisible({ timeout: 20_000 })
    await adminButton.click()

    const adminOverlay = page.locator('.admin-overlay')
    await expect(adminOverlay).toBeVisible()
    await expect(adminOverlay.getByText('HJ GROUPS CONTENT STUDIO', { exact: true })).toBeVisible()

    // Check the current six-tab navigation. No delete, save, export or live scan
    // action is invoked by this smoke test.
    const tabs = ['Overview', 'Create', 'Manage', 'Analytics', 'Security', 'Management & Settings']
    for (const tab of tabs) {
      const button = adminOverlay.getByRole('button', { name: new RegExp(tab, 'i') }).first()
      await expect(button).toBeVisible()
      await button.click()
      await expect(adminOverlay).toBeVisible()
    }

    // The current Create workflow replaces the obsolete Audio Stories / Books /
    // Videos top-level tabs with category and action cards.
    await adminOverlay.locator('.admin-tabs button').filter({ hasText: /Create/ }).click()
    const createCategories = adminOverlay.locator('.admin-v2-category-grid button')
    await expect(createCategories).toHaveCount(3)
    await expect(createCategories.filter({ hasText: 'Audio' })).toBeVisible()
    await expect(createCategories.filter({ hasText: 'Books' })).toBeVisible()
    await expect(createCategories.filter({ hasText: 'Videos' })).toBeVisible()

    await createCategories.filter({ hasText: 'Audio' }).click()
    const createActions = adminOverlay.locator('.admin-v2-action-grid button')
    await expect(createActions.filter({ hasText: 'New Story' })).toBeVisible()
    await expect(createActions.filter({ hasText: 'Add Episode' })).toBeVisible()
    await expect(createActions.filter({ hasText: 'Bulk Telegram Import' })).toBeVisible()

    // Verify the import UI is present, but do not initiate a live Telegram scan.
    await createActions.filter({ hasText: 'Bulk Telegram Import' }).click()
    await expect(adminOverlay.getByRole('button', { name: /Scan Telegram/ })).toBeVisible()

    await createCategories.filter({ hasText: 'Books' }).click()
    await expect(adminOverlay.locator('.admin-v2-action-grid button').filter({ hasText: 'New Book' })).toBeVisible()

    await createCategories.filter({ hasText: 'Videos' }).click()
    await expect(adminOverlay.locator('.admin-v2-action-grid button').filter({ hasText: 'New Video Story' })).toBeVisible()

    // Manage is also inspected read-only; destructive actions are not clicked.
    await adminOverlay.locator('.admin-tabs button').filter({ hasText: /^.*Manage$/ }).click()
    const manageCategories = adminOverlay.locator('.admin-v2-category-grid button')
    await expect(manageCategories).toHaveCount(3)
    const manageActionButtons = [
      adminOverlay.getByRole('button', { name: 'Edit', exact: true }),
      adminOverlay.getByRole('button', { name: 'Delete', exact: true }),
      adminOverlay.getByRole('button', { name: /Bulk Edit$/ }),
      adminOverlay.getByRole('button', { name: /Bulk Delete$/ }),
    ]
    for (const button of manageActionButtons) await expect(button).toBeVisible()

    await adminOverlay.getByRole('button', { name: /Analytics/i }).first().click()
    await expect(adminOverlay.locator('.admin-episode-analytics')).toBeVisible()

    await adminOverlay.getByRole('button', { name: /Security/i }).first().click()
    await expect(adminOverlay.getByText(/Security & Health Dashboard/i)).toBeVisible()

    await adminOverlay.getByRole('button', { name: /Management & Settings/i }).first().click()
    await expect(adminOverlay.getByText(/Give VIP Access to a User/i)).toBeVisible()
    await expect(adminOverlay.getByLabel('VIP user')).toBeVisible()
    await expect(adminOverlay.getByRole('button', { name: /Grant VIP Access/i })).toBeVisible()

    // Responsive smoke check without saving settings or changing account data.
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileMetrics = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      panel: (() => { const rect = document.querySelector('.admin-panel')?.getBoundingClientRect(); return rect ? { left: rect.left, right: rect.right } : null })(),
    }))
    expect(mobileMetrics.scrollWidth).toBeLessThanOrEqual(mobileMetrics.viewport)
    expect(mobileMetrics.panel).toBeTruthy()
    expect(mobileMetrics.panel.left).toBeGreaterThanOrEqual(0)
    expect(mobileMetrics.panel.right).toBeLessThanOrEqual(mobileMetrics.viewport + 1)

    await test.info().attach('admin-health.json', {
      body: JSON.stringify({ consoleErrors, pageErrors, badResponses }, null, 2),
      contentType: 'application/json',
    })
    expect(pageErrors, 'unexpected page errors').toEqual([])
    expect(badResponses, 'unexpected HTTP 4xx/5xx responses').toEqual([])
    expect(consoleErrors, 'unexpected browser console errors').toEqual([])
  })
})
