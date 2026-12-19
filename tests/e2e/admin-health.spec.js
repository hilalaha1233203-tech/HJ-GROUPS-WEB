import { test, expect } from '@playwright/test'
import { isCloudflareRumRequest, withoutCloudflareRumNoise } from './healthNoise.js'

test.describe('HJ GROUPS admin health', () => {
  test('admin dashboard and tabs open without page/console/network errors', async ({ page }) => {
    test.skip(
      !process.env.E2E_ADMIN_EMAIL || !process.env.E2E_ADMIN_PASSWORD,
      'Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD GitHub Actions secrets to enable admin QA.'
    )

    const consoleErrors = []
    const pageErrors = []
    const failedRequests = []
    const badResponses = []
    const telemetryFailures = []

    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => pageErrors.push(error?.message || String(error)))
    page.on('requestfailed', (request) => {
      if (isCloudflareRumRequest(request.url())) {
        telemetryFailures.push(request.url())
        return
      }
      failedRequests.push(
        request.method() + ' ' + request.url() + ' :: ' + (request.failure()?.errorText || 'request failed')
      )
    })
    page.on('response', (response) => {
      if (response.status() >= 400) {
        badResponses.push(
          response.status() + ' ' + response.request().method() + ' ' + response.url()
        )
      }
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await expect(page.getByText('Audio Stories', { exact: true }).first()).toBeVisible({ timeout: 20_000 })
    const featuredHero = page.locator('.hero-section').first()
    await expect(featuredHero).toBeVisible()
    const featuredDots = featuredHero.locator('.hero-carousel-dots button')
    const featuredDotCount = await featuredDots.count()
    if (featuredDotCount > 1) {
      const initialFeaturedTitle = await featuredHero.locator('h1').innerText()
      await page.waitForTimeout(5_600)
      const nextFeaturedTitle = await featuredHero.locator('h1').innerText()
      expect(nextFeaturedTitle).not.toBe(initialFeaturedTitle)
    }
    const audioLanguageButton = page.getByRole('button', { name: /Audio Language: All/i }).first()
    await expect(audioLanguageButton).toBeVisible()
    await audioLanguageButton.click()
    await expect(page.getByRole('option', { name: 'Tamil' }).first()).toBeVisible()
    await page.getByRole('option', { name: 'Tamil' }).first().click()
    await expect(page.getByRole('button', { name: /Audio Language: Tamil/i }).first()).toBeVisible()
    await page.getByRole('button', { name: /Audio Language: Tamil/i }).first().click()
    await page.getByRole('option', { name: 'All' }).first().click()

    const login = page.getByRole('button', { name: /login/i }).first()
    await expect(login).toBeVisible({ timeout: 20_000 })
    await login.click()

    await expect(page.getByText('Password Login', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /password login/i }).first().click()

    const emailInput = page.locator('.auth-field input[type="email"]').last()
    const passwordInput = page.locator('.auth-field input[type="password"]').last()
    await expect(emailInput).toBeVisible()
    await expect(passwordInput).toBeVisible()
    await emailInput.fill(process.env.E2E_ADMIN_EMAIL)
    await passwordInput.fill(process.env.E2E_ADMIN_PASSWORD)
    await page.getByRole('button', { name: /^login$/i }).click()

    await page.waitForTimeout(1800)

    const adminButton = page.getByRole('button', { name: /admin/i }).first()
    await expect(adminButton).toBeVisible()
    await adminButton.click()

    await expect(page.getByText('HJ GROUPS CONTENT STUDIO', { exact: true })).toBeVisible()

    const adminOverlay = page.locator('.admin-overlay')
    await expect(adminOverlay).toBeVisible()

    const adminUrlBeforeMobileQA = page.url()
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileAdminMetrics = await page.evaluate(() => {
      const panel = document.querySelector('.admin-panel')
      const rect = panel?.getBoundingClientRect()
      const viewportWidth = document.documentElement.clientWidth
      return {
        viewportWidth,
        scrollWidth: document.documentElement.scrollWidth,
        panelLeft: rect?.left ?? 0,
        panelRight: rect?.right ?? 0,
        panelWidth: rect?.width ?? 0,
        statCardWidths: Array.from(document.querySelectorAll('.admin-stat-card')).map((card) => card.getBoundingClientRect().width),
      }
    })
    expect(mobileAdminMetrics.scrollWidth).toBeLessThanOrEqual(mobileAdminMetrics.viewportWidth)
    expect(mobileAdminMetrics.panelLeft).toBeGreaterThanOrEqual(0)
    expect(mobileAdminMetrics.panelRight).toBeLessThanOrEqual(mobileAdminMetrics.viewportWidth + 1)
    expect(mobileAdminMetrics.panelWidth).toBeGreaterThan(0)
    expect(mobileAdminMetrics.statCardWidths.every((width) => width <= mobileAdminMetrics.viewportWidth)).toBe(true)

    // Android/browser Back must close the admin overlay and remain inside the SPA.
    await page.evaluate(() => window.history.back()).catch(() => {})
    await expect(page.locator('.admin-overlay')).toHaveCount(0)
    await expect(page.locator('.app')).toBeVisible({ timeout: 10_000 })
    expect(page.url()).toBe(adminUrlBeforeMobileQA)

    // Re-open the admin panel before continuing the existing admin regression suite.
    await page.getByRole('button', { name: /admin/i }).first().click()
    await expect(page.locator('.admin-overlay')).toBeVisible()
    await page.setViewportSize({ width: 1280, height: 900 })

    const tabs = ['Overview', 'Create', 'Manage', 'Analytics', 'Security', 'Management & Settings']
    for (const tab of tabs) {
      const button = adminOverlay.getByRole('button', { name: new RegExp(tab, 'i') }).first()
      await expect(button).toBeVisible()
      await button.click()
      await page.waitForTimeout(500)
      await expect(page.locator('body')).toBeVisible()
    }

    await adminOverlay.getByRole('button', { name: /Management & Settings/i }).first().click()
    await expect(page.getByText(/Give VIP Access to a User/i)).toBeVisible()
    await expect(page.getByLabel('VIP user')).toBeVisible()
    await expect(page.getByRole('button', { name: /Grant VIP Access/i })).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    const vipMobileMetrics = await page.evaluate(() => {
      const card = document.querySelector('.admin-vip-access-card')
      const rect = card?.getBoundingClientRect()
      return {
        viewport: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        left: rect?.left ?? 0,
        right: rect?.right ?? 0,
        width: rect?.width ?? 0,
      }
    })
    expect(vipMobileMetrics.scrollWidth).toBeLessThanOrEqual(vipMobileMetrics.viewport)
    expect(vipMobileMetrics.left).toBeGreaterThanOrEqual(0)
    expect(vipMobileMetrics.right).toBeLessThanOrEqual(vipMobileMetrics.viewport + 1)
    expect(vipMobileMetrics.width).toBeGreaterThan(0)
    await page.setViewportSize({ width: 1280, height: 900 })

    await adminOverlay.getByRole('button', { name: /Security/i }).first().click()
    await expect(page.getByText(/Security & Health Dashboard/i)).toBeVisible()
    await expect(page.getByRole('button', { name: /Run Security Check/i })).toBeVisible()
    await expect(page.getByRole('button', { name: /Run Playwright Check/i })).toBeVisible()
    await expect(page.getByText(/Browser \/ Playwright Verification/i)).toBeVisible()
    await page.setViewportSize({ width: 390, height: 844 })
    const securityMobileMetrics = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      browserWidth: document.querySelector('.admin-security-browser')?.getBoundingClientRect().width || 0,
    }))
    expect(securityMobileMetrics.scrollWidth).toBeLessThanOrEqual(securityMobileMetrics.width)
    expect(securityMobileMetrics.browserWidth).toBeLessThanOrEqual(securityMobileMetrics.width)
    await page.setViewportSize({ width: 1280, height: 900 })

    await adminOverlay.getByRole('button', { name: /Manage/i }).first().click()
    const bulkSection = page.locator('.bulk-telegram-section').first()
    await expect(bulkSection).toBeVisible()
    for (const width of [320, 360, 375, 390, 412, 430]) {
      await page.setViewportSize({ width, height: 844 })
      await expect(bulkSection).toBeVisible()
      const bulkMetrics = await bulkSection.evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return {
          left: rect.left,
          right: rect.right,
          width: rect.width,
          viewport: document.documentElement.clientWidth,
          scrollWidth: element.scrollWidth,
        }
      })
      expect(bulkMetrics.left).toBeGreaterThanOrEqual(0)
      expect(bulkMetrics.right).toBeLessThanOrEqual(bulkMetrics.viewport + 1)
      expect(bulkMetrics.width).toBeGreaterThan(0)
      expect(bulkMetrics.scrollWidth).toBeLessThanOrEqual(bulkMetrics.viewport + 1)
      await expect(page.getByRole('button', { name: /Scan Telegram Messages/i })).toBeVisible()
    }

    if (process.env.E2E_SECURITY_TRIGGER_PLAYWRIGHT === 'true') {
      await adminOverlay.getByRole('button', { name: /Security/i }).first().click()
      await expect(page.getByRole('button', { name: /Run Playwright Check/i })).toBeVisible()
      await page.getByRole('button', { name: /Run Playwright Check/i }).click()
      await expect(page.getByText(/Queued|Running|Passed|Failed/i).first()).toBeVisible({ timeout: 30_000 })
    }

    await page.setViewportSize({ width: 1280, height: 900 })

    await adminOverlay.getByRole('button', { name: /Manage/i }).first().click()
    await expect(page.getByText(/Bulk Telegram Import/i)).toBeVisible()
    await expect(adminOverlay.getByLabel('Audio story status')).toBeVisible()
    await expect(adminOverlay.getByLabel('Audio story genres')).toBeVisible()
    const genrePicker = adminOverlay.locator('.genre-multi-select').first()
    const genreCheckboxes = genrePicker.locator('input[type="checkbox"]')
    expect(await genreCheckboxes.count()).toBe(17)
    for (const index of [1, 2, 3, 4]) {
      await genreCheckboxes.nth(index).check()
    }
    await expect(genreCheckboxes).toHaveCount(17)
    await expect(genrePicker.getByText('5/5 selected', { exact: true })).toBeVisible()
    await expect(genreCheckboxes.nth(5)).toBeDisabled()
    const audioStorySection = page.locator('section.admin-section').filter({ hasText: /Add New Audio Story|Edit Audio Story/i }).first()
    const audioStoryForm = audioStorySection.locator('form.admin-form').first()
    await expect(audioStoryForm.locator('select').nth(0)).toBeVisible()
    await expect(audioStoryForm.locator('label').nth(0)).toBeVisible()
    await expect(audioStoryForm.locator('label').nth(1)).toBeVisible()
    await expect(audioStoryForm.locator('select').nth(1)).toBeVisible()
    await expect(page.getByRole('button', { name: /Scan Telegram Messages/i })).toBeVisible()
    const telegramStorySelect = page.locator('.bulk-telegram-section').first().locator('select').first()
    const storyOptionCount = await telegramStorySelect.locator('option').count()
    expect(storyOptionCount).toBeGreaterThan(1)
    await telegramStorySelect.selectOption({ index: 1 })
    await expect(telegramStorySelect).not.toHaveValue('')
    const scanButton = page.getByRole('button', { name: /Scan Telegram Messages/i })
    await expect(scanButton).toBeEnabled()
    // Live Telegram reads are reserved for the final authorized MTProto stage.
    // The default browser suite verifies the control without initiating a channel scan.
    if (process.env.E2E_TELEGRAM_SCAN === 'true') {
      const telegramMessagesResponsePromise = page.waitForResponse(
        (response) => response.request().method() === 'GET' && response.url().includes('/telegram/messages'),
        { timeout: 60_000 }
      )
      await scanButton.click()
      const telegramMessagesResponse = await telegramMessagesResponsePromise
      const telegramMessagesPayload = await telegramMessagesResponse.json().catch(() => null)
      console.log('LIVE_TELEGRAM_MESSAGES_STATUS', JSON.stringify({
        status: telegramMessagesResponse.status(),
        url: telegramMessagesResponse.url(),
        count: Array.isArray(telegramMessagesPayload) ? telegramMessagesPayload.length : null,
      }))
      expect(
        telegramMessagesResponse.status(),
        'Telegram messages request failed: ' + JSON.stringify(telegramMessagesPayload)
      ).toBe(200)
      expect(Array.isArray(telegramMessagesPayload)).toBe(true)
      await expect(page.getByText('Access Types', { exact: true }).first()).toBeVisible()
    }
    const audioVip = page.locator('input[name="bulk-audio-default-access_vip"]').first()
    await expect(audioVip).toBeVisible()
    await audioVip.check()
    await expect(audioVip).toBeChecked()

    await adminOverlay.getByRole('button', { name: /Books/i }).first().click()
    await expect(page.getByText(/Bulk Telegram Book Import/i)).toBeVisible()
    await expect(adminOverlay.getByLabel('Book status')).toBeVisible()
    const bookForm = page.locator('section.admin-section').filter({ hasText: /Add New Book|Edit Book/i }).first().locator('form.admin-form').first()
    await expect(bookForm.locator('label').nth(0)).toBeVisible()
    await expect(bookForm.locator('label').nth(1)).toBeVisible()
    await expect(bookForm.locator('select').nth(1)).toBeVisible()
    await expect(bookForm.locator('select').nth(2)).toBeVisible()
    await expect(page.getByRole('button', { name: /Scan Telegram Books/i })).toBeVisible()
    const bookAds = page.locator('input[name="bulk-book-default-access_ads"]').first()
    await expect(bookAds).toBeVisible()
    await bookAds.check()
    await expect(bookAds).toBeChecked()

    await adminOverlay.getByRole('button', { name: /Videos/i }).first().click()
    await expect(page.getByText(/Bulk Telegram Video Import/i)).toBeVisible()
    await expect(adminOverlay.getByLabel('Video story status')).toBeVisible()
    const videoForm = page.locator('section.admin-section').filter({ hasText: /Add New Video Story|Edit Video Story/i }).first().locator('form.admin-form').first()
    await expect(videoForm.locator('label').nth(0)).toBeVisible()
    await expect(videoForm.locator('label').nth(1)).toBeVisible()
    await expect(videoForm.locator('select').nth(0)).toBeVisible()
    await expect(videoForm.locator('select').nth(1)).toBeVisible()
    await expect(page.getByRole('button', { name: /Scan Telegram Videos/i })).toBeVisible()
    const videoPremium = page.locator('input[name="bulk-video-default-access_premium"]').first()
    await expect(videoPremium).toBeVisible()
    await videoPremium.check()
    await expect(videoPremium).toBeChecked()

    await adminOverlay.getByRole('button', { name: /Analytics/i }).first().click()
    const analyticsSection = page.locator('.admin-episode-analytics').first()
    await expect(analyticsSection).toBeVisible()

    const storyPicker = analyticsSection.getByRole('button', { name: /Search and select a story for analytics/i })
    await expect(storyPicker).toBeVisible()
    await expect(
      analyticsSection.getByRole('button', { name: /Search and select an episode for analytics/i })
    ).toHaveCount(0)

    await storyPicker.click()
    const storySearch = analyticsSection.getByRole('searchbox', { name: /Search stories/i })
    await expect(storySearch).toBeVisible()
    await storySearch.fill('2500')
    const storyResult = analyticsSection.locator('.admin-episode-picker-results button').first()
    await expect(storyResult).toBeVisible()
    await expect(storyResult).toContainText('2500')
    await storyResult.click()

    const episodePicker = analyticsSection.getByRole('button', { name: /Search and select an episode for analytics/i })
    await expect(episodePicker).toBeVisible()
    await episodePicker.click()

    const episodeSearch = analyticsSection.getByRole('searchbox', { name: /Search episodes/i })
    await expect(episodeSearch).toBeVisible()

    const episodePickerPanel = analyticsSection.locator('.admin-episode-picker-panel').filter({ has: episodeSearch }).last()
    const blankEpisodeResults = episodePickerPanel.locator('.admin-episode-picker-results button')
    await expect(blankEpisodeResults.first()).toBeVisible()
    const firstEpisodeResult = blankEpisodeResults.first()
    const firstEpisodeText = await firstEpisodeResult.innerText()
    const firstEpisodeNumber = firstEpisodeText.match(/Episode\s+(\d+)/i)?.[1]
    expect(firstEpisodeNumber).toBeTruthy()

    await episodeSearch.fill(String(firstEpisodeNumber))
    await expect(blankEpisodeResults.filter({ hasText: new RegExp('Episode\\s+' + firstEpisodeNumber + '\\b', 'i') }).first()).toBeVisible()

    const normalizedEpisodeCode = 'EP' + String(firstEpisodeNumber).padStart(3, '0')
    await episodeSearch.fill(normalizedEpisodeCode)
    await expect(blankEpisodeResults.filter({ hasText: new RegExp('Episode\\s+' + firstEpisodeNumber + '\\b', 'i') }).first()).toBeVisible()

    await episodeSearch.fill('2500 ' + normalizedEpisodeCode)
    await expect(blankEpisodeResults.filter({ hasText: new RegExp('Episode\\s+' + firstEpisodeNumber + '\\b', 'i') }).first()).toBeVisible()

    await blankEpisodeResults.filter({ hasText: new RegExp('Episode\\s+' + firstEpisodeNumber + '\\b', 'i') }).first().click()
    await expect(episodePicker).toContainText(new RegExp('Episode\\s+' + firstEpisodeNumber + '\\b', 'i'))

    const batchSize = analyticsSection.getByRole('combobox', { name: /Analytics batch size/i })
    await expect(batchSize).toBeVisible()
    await batchSize.selectOption('10')
    await analyticsSection.getByRole('button', { name: /OK — Show Batch/i }).click()
    await expect(analyticsSection.locator('table tbody tr')).toHaveCount(10)
    await expect(analyticsSection.locator('.admin-analytics-batch-summary').getByText('Total Plays', { exact: true })).toBeVisible()
    await expect(analyticsSection.locator('thead').first()).toContainText('Shortener Completions')
    await expect(analyticsSection.locator('thead').first()).toContainText('Actual Ad Unlocks')
    await expect(analyticsSection.locator('thead').first()).toContainText('Actual Shortener Unlocks')

    await episodePicker.click()
    await expect(episodeSearch).toBeVisible()
    await blankEpisodeResults.filter({ hasText: 'Episode 14' }).first().click()
    await batchSize.selectOption('100')
    await analyticsSection.getByRole('button', { name: /OK — Show Batch/i }).click()
    await expect(analyticsSection.locator('table tbody tr')).toHaveCount(100)

    const episodeClear = analyticsSection.getByRole('button', { name: /^Clear$/i }).last()
    await episodeClear.click()
    await expect(episodePicker).toHaveText(/Select Episode/i)

    const storyClear = analyticsSection.getByRole('button', { name: /^Clear$/i }).first()
    await storyClear.click()
    await expect(storyPicker).toHaveText(/Select Story/i)
    await expect(
      analyticsSection.getByRole('button', { name: /Search and select an episode for analytics/i })
    ).toHaveCount(0)

    const userActivitySection = page.locator('.admin-section').filter({ hasText: 'User Activity' }).first()
    await expect(userActivitySection.getByText('Rewarded Ad Unlocks', { exact: true })).toBeVisible()
    await expect(userActivitySection.getByText('Shortener Unlocks', { exact: true }).first()).toBeVisible()
    await expect(userActivitySection.getByText('Total Unlocks', { exact: true }).first()).toBeVisible()
    const visitorSessionsSection = page.locator('.admin-section').filter({ hasText: 'Visitor Sessions' }).first()
    await expect(visitorSessionsSection).toBeVisible()
    await expect(visitorSessionsSection.getByText('Known Account', { exact: true })).toBeVisible()
    await expect(visitorSessionsSection.getByText(/never signs in cannot be identified/i)).toBeVisible()


    await page.setViewportSize({ width: 390, height: 844 })
    await expect(analyticsSection).toBeVisible()
    const mobileAnalyticsViewport = await page.evaluate(() => ({
      width: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
    }))
    expect(mobileAnalyticsViewport.scrollWidth).toBeLessThanOrEqual(mobileAnalyticsViewport.width)

    const managementSettingsButton = adminOverlay.getByRole('button', { name: /Management & Settings/i }).first()
    await managementSettingsButton.click()
    await expect(managementSettingsButton).toHaveClass(/active/)
    await expect(page.getByText('Management & Settings', { exact: true })).toBeVisible()

    await expect(adminOverlay.getByText('AroLinks: Configured', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByText('Earn4Link: Configured', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByText(/Health check:/i)).toHaveCount(0)
    await expect(page.getByText('CONTENT MANAGEMENT', { exact: true })).toBeVisible()
    await expect(page.getByText('ADS PROVIDER', { exact: true })).toBeVisible()
    await expect(page.getByText('PAYMENTS', { exact: true })).toBeVisible()
    await expect(page.getByText('WEBSITE SETTINGS', { exact: true })).toBeVisible()
    await expect(page.getByText('CONTENT ACCESS', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByText('Audio Access Types', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByText('Video Access Types', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByText('Book Access Types', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByLabel('Free audio episodes')).toBeVisible()
    await expect(adminOverlay.getByLabel('Free video episodes')).toBeVisible()
    await expect(adminOverlay.getByLabel('Free book pages')).toBeVisible()
    await expect(adminOverlay.getByText('Enable shortener routing', { exact: true })).toBeVisible()
    await expect(adminOverlay.getByLabel('Primary shortener')).toBeVisible()
    await expect(adminOverlay.getByLabel('Fallback shortener')).toBeVisible()

    await expect(adminOverlay.getByText('Ads Unlock Episode Rules', { exact: true })).toBeVisible()
    const rulesSection = adminOverlay.locator('.admin-ad-unlock-rules').first()
    await expect(rulesSection).toBeVisible()
    const ruleRows = rulesSection.locator('.admin-ad-unlock-rule-row:not(.header)')
    await expect(ruleRows).toHaveCount(3)
    const firstRuleInputs = ruleRows.nth(0).locator('input')
    const secondRuleInputs = ruleRows.nth(1).locator('input')
    const thirdRuleInputs = ruleRows.nth(2).locator('input')
    const configuredRuleValues = await Promise.all(
      [firstRuleInputs, secondRuleInputs, thirdRuleInputs].map(async (inputs) => ({
        start: await inputs.nth(0).inputValue(),
        end: await inputs.nth(1).inputValue(),
        count: await inputs.nth(2).inputValue(),
      }))
    )

    expect(configuredRuleValues.length).toBe(3)
    expect(Number(configuredRuleValues[0].start)).toBe(1)

    for (const rule of configuredRuleValues) {
      expect(Number.isInteger(Number(rule.start))).toBe(true)
      expect(Number(rule.start)).toBeGreaterThanOrEqual(1)
      expect(Number.isInteger(Number(rule.count))).toBe(true)
      expect(Number(rule.count)).toBeGreaterThanOrEqual(1)

      if (rule.end !== '') {
        expect(Number.isInteger(Number(rule.end))).toBe(true)
        expect(Number(rule.end)).toBeGreaterThanOrEqual(Number(rule.start))
      }
    }

    expect(Number(configuredRuleValues[1].start)).toBe(Number(configuredRuleValues[0].end) + 1)
    expect(Number(configuredRuleValues[2].start)).toBe(
      configuredRuleValues[1].end === ''
        ? Number(configuredRuleValues[1].start) + 1
        : Number(configuredRuleValues[1].end) + 1
    )
    await expect(rulesSection.getByText(/Rule matching uses the actual episode number/i)).toBeVisible()

    const settingsSave = adminOverlay.getByRole('button', { name: /Save All Settings/i })
    await expect(settingsSave).toBeVisible()

    const siteNameInput = adminOverlay.locator('.admin-settings-card').filter({ hasText: 'WEBSITE SETTINGS' }).locator('input').first()
    await siteNameInput.fill('HJ GROUPS')
    await settingsSave.click()
    const settingsSavedToast = page.getByTestId('admin-toast')
    await expect(settingsSavedToast).toBeVisible({ timeout: 15_000 })
    await expect(settingsSavedToast).toHaveRole('status')
    await expect(settingsSavedToast).toContainText('Management settings saved')
    await expect(settingsSavedToast).toHaveCSS('position', 'fixed')
    await expect(page.locator('body > [data-testid="admin-toast"]')).toHaveCount(1)
    await expect(adminOverlay.getByText('Changes are not saved yet.', { exact: true })).toHaveCount(0)
    await expect(adminOverlay.getByText('Cloud save + local fallback enabled.', { exact: true })).toBeVisible()
    await settingsSavedToast.getByRole('button', { name: 'Dismiss notification' }).click()
    await expect(page.getByTestId('admin-toast')).toHaveCount(0)

    const adminClose = adminOverlay.getByRole('button', { name: /close|×|✕/i }).first()
    if (await adminClose.count()) await adminClose.click().catch(() => {})

    const accountButton = page.locator('.bottom-nav button').filter({ hasText: /^Account$/i }).first()
    if (await accountButton.count()) {
      await accountButton.click()
      await expect(page.getByRole('button', { name: /Settings/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Settings/i }).first().click()
      await expect(page.getByText('Personalize & Protect Your Account', { exact: true })).toBeVisible()
      await expect(page.getByText('RECOVERY & SECURITY', { exact: true })).toBeVisible()
      await expect(page.getByText('AUDIO PLAYER', { exact: true })).toBeVisible()
      await expect(page.getByText('VIDEO PLAYER', { exact: true })).toBeVisible()
      await expect(page.getByText('TTS & READ ALOUD', { exact: true })).toBeVisible()
      await expect(page.getByText('BOOK READER', { exact: true })).toBeVisible()
      await expect(page.getByText('DEVICE & DATA', { exact: true })).toBeVisible()
      await expect(page.getByText('Data Saver', { exact: true })).toBeVisible()
      await expect(page.getByText('Recovery status', { exact: true })).toBeVisible()
      await expect(page.getByText('Backup Google account', { exact: true })).toBeVisible()
      await expect(page.getByText('Recovery mobile', { exact: true })).toBeVisible()
      await expect(page.getByText('SLEEP TIMER & ACCESSIBILITY', { exact: true })).toBeVisible()
      await expect(page.getByText('Recommended recovery setup:', { exact: false })).toBeVisible()
    }

    const booksNav = page.locator('.bottom-nav button').filter({ hasText: /^Books$/i }).first()
    if (await booksNav.count()) {
      await booksNav.click()
      await page.waitForTimeout(600)

      const bookLanguageButton = page.getByRole('button', { name: /Book Language: All/i }).first()
      await expect(bookLanguageButton).toBeVisible()
      await bookLanguageButton.click()
      await expect(page.getByRole('option', { name: 'Tamil' }).first()).toBeVisible()
      await page.getByRole('option', { name: 'Tamil' }).first().click()
      await expect(page.getByRole('button', { name: /Book Language: Tamil/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Book Language: Tamil/i }).first().click()
      await page.getByRole('option', { name: 'All' }).first().click()

      const firstBookCard = page.locator('.media-catalog-card').first()
      if (await firstBookCard.count()) {
        await firstBookCard.click()
        await expect(page.getByRole('button', { name: /Read Aloud/i }).first()).toBeVisible()
        await expect(page.getByRole('button', { name: /\\bRead\\b/i }).first()).toBeVisible()

        await page.getByRole('button', { name: /Read Aloud/i }).first().click()
        await page.waitForTimeout(900)

        const readerOverlay = page.locator('.reader-overlay').first()
        await expect(readerOverlay).toBeVisible()

        const readAloudButton = readerOverlay.getByRole('button', { name: /Read Aloud/i }).first()
        await expect(readAloudButton).toBeVisible()

        const zoomButtons = readerOverlay.locator('.reader-zoom button')
        await expect(zoomButtons.first()).toBeVisible()
        await expect(zoomButtons.last()).toBeVisible()

        const paperButton = readerOverlay.getByRole('button', { name: /^Paper$/i }).first()
        if (await paperButton.count()) await expect(paperButton).toBeVisible()

        await page.keyboard.press('Escape').catch(() => {})
      }
    }

    const videosNav = page.locator('.bottom-nav button').filter({ hasText: /^Videos$/i }).first()
    if (await videosNav.count()) {
      await videosNav.click()
      await page.waitForTimeout(600)

      const videoLanguageButton = page.getByRole('button', { name: /Video Language: All/i }).first()
      await expect(videoLanguageButton).toBeVisible()
      await videoLanguageButton.click()
      await expect(page.getByRole('option', { name: 'Tamil' }).first()).toBeVisible()
      await page.getByRole('option', { name: 'Tamil' }).first().click()
      await expect(page.getByRole('button', { name: /Video Language: Tamil/i }).first()).toBeVisible()
      await page.getByRole('button', { name: /Video Language: Tamil/i }).first().click()
      await page.getByRole('option', { name: 'All' }).first().click()
    }

    await test.info().attach('admin-health.json', {
      body: JSON.stringify(
        { consoleErrors, pageErrors, failedRequests, badResponses },
        null,
        2
      ),
      contentType: 'application/json',
    })

    expect(pageErrors, 'unexpected page errors').toEqual([])
    console.log('ADMIN_BAD_RESPONSES', JSON.stringify(badResponses))
    expect(withoutCloudflareRumNoise(consoleErrors, telemetryFailures.length), 'unexpected console errors: ' + JSON.stringify(badResponses)).toEqual([])
    expect(failedRequests, 'failed network requests').toEqual([])
    expect(badResponses, 'HTTP 4xx/5xx responses').toEqual([])
  })
})
