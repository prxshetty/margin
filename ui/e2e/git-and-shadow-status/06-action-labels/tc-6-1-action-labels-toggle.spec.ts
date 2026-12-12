import { test, expect, gotoApp, selectFileInSidebar, pace } from '../helpers'

test.describe('Group 6: Appearance Settings - TC-6.1 Action Labels Toggle', () => {
  test('toggles text labels on Stage/Snapshot and Restore toolbar buttons', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Select chapter-1.md so bottom toolbar is visible
    await selectFileInSidebar(page, 'chapter-1.md')

    // Open Settings Modal -> Appearance
    const settingsBtn = page.locator('button[title*="Settings"]').first()
    await settingsBtn.click()
    await pace(page, 500)

    const appearanceTab = page.getByRole('button', { name: /Appearance/i })
    await appearanceTab.click()
    await pace(page, 500)

    // Find "Show text labels on file management buttons" checkbox
    const labelCheckbox = page.locator('input[type="checkbox"]').filter({ has: page.locator('..', { hasText: /Show text labels on file management buttons/i }) }).first()
    const isChecked = await labelCheckbox.isChecked()

    // Toggle checkbox to ON if it was OFF
    if (!isChecked) {
      await labelCheckbox.click()
      await pace(page, 300)
    }

    // Close Settings Modal
    await page.keyboard.press('Escape')
    await pace(page, 500)

    // Verify text labels are visible in the sidebar Current file footer buttons
    const stageOrSnapshotBtn = page.locator('[data-testid="stage-action"]')
    await expect(stageOrSnapshotBtn).toBeVisible()
    await expect(stageOrSnapshotBtn).toContainText(/Stage|Snapshot/i)
    const restoreBtn = page.locator('[data-testid="restore-action"]')
    await expect(restoreBtn).toBeVisible()
    await expect(restoreBtn).toContainText(/Restore/i)
  })
})
