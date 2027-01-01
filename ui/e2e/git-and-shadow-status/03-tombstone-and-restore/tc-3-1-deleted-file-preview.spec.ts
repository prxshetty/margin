import { test, expect, gotoApp, restoreActiveDocument, deleteFile, expectFullyStaged, statusBadge, pace } from '../helpers'

test.describe('Group 3: Tombstone & Restore - TC-3.1 Read-Only Deleted File Preview', () => {
  test('displays warning banner and read-only mode for deleted file tombstones', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Delete protagonist.md
    const targetRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await deleteFile(page, targetRow, 'protagonist.md')

    // Click the tombstone file row
    await targetRow.click()
    await pace(page, 500)

    // Verify red warning banner appears above editor
    const banner = page.locator('div').filter({ hasText: /This file was deleted/i }).first()
    await expect(banner).toBeVisible()

    // Git stages the deletion, so the footer offers Unstage. Once unstaged, the file is
    // still a tombstone and Stage is disabled.
    await expectFullyStaged(page)
    const stageBtn = page.locator('[data-testid="stage-action"]')
    await stageBtn.click()
    await expect(stageBtn).toHaveAttribute('data-stage-state', 'stage')
    await expect(stageBtn).toBeDisabled()
    await expect(statusBadge(targetRow, 'Deletion detected')).toBeVisible()
    await expect(banner).toBeVisible()

    // Verify Restore button is enabled
    const restoreBtn = page.locator('[data-testid="restore-action"]')
    await expect(restoreBtn).toBeEnabled()

    // Cleanup: Restore file
    await restoreActiveDocument(page)
  })
})
