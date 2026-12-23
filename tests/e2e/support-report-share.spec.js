import { test, expect } from '@playwright/test'

test.describe('HJ GROUPS support report sharing', () => {
  test('opens the native share chooser with the prepared report text', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'share', {
        configurable: true,
        value: async function (payload) {
          window.__hjSharePayload = payload
        },
      })
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Report a problem to HJ GROUPS Support' }).click()
    await page.locator('#hj-support-details').fill('Audio stops after switching to the next episode.')
    await page.getByRole('button', { name: 'Share with Telegram' }).click()

    await expect.poll(() => page.evaluate(() => window.__hjSharePayload?.title)).toBe('HJ GROUPS Support Report')
    await expect.poll(() => page.evaluate(() => window.__hjSharePayload?.text)).toContain('HJ GROUPS — SUPPORT REPORT')
    await expect.poll(() => page.evaluate(() => window.__hjSharePayload?.text)).toContain('Audio stops after switching to the next episode.')
    await expect(page.getByRole('status')).toContainText('review the report and tap Send')
  })

  test('keeps the report open and confirms no send when the user cancels sharing', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'share', {
        configurable: true,
        value: async function () {
          throw new DOMException('Share cancelled by user', 'AbortError')
        },
      })
    })

    await page.goto('/', { waitUntil: 'domcontentloaded' })
    await page.getByRole('button', { name: 'Report a problem to HJ GROUPS Support' }).click()
    await page.getByRole('button', { name: 'Share with Telegram' }).click()

    await expect(page.getByRole('form', { name: 'HJ GROUPS support report' })).toBeVisible()
    await expect(page.getByRole('status')).toContainText('Share cancelled. Your report was not sent.')
  })
})
