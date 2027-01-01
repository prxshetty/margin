import { test, expect, gotoApp, restoreActiveDocument, deleteFile, statusBadge, pace } from '../helpers'

test.describe('Group 3: Tombstone & Restore - TC-3.2 Restore Deleted File', () => {
  test('restoring a deleted file clears the warning banner and resets status to clean', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Delete protagonist.md
    const targetRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await deleteFile(page, targetRow, 'protagonist.md')

    // Select deleted tombstone
    await targetRow.click()
    await pace(page, 400)

    // Click Restore and confirm
    await restoreActiveDocument(page)
    await pace(page, 500)

    // Verify warning banner is gone
    const banner = page.locator('div').filter({ hasText: /This file was deleted/i })
    await expect(banner).toHaveCount(0)

    // Verify deletion badge is removed from row
    const restoredRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await expect(restoredRow).toBeVisible()
    await expect(statusBadge(restoredRow, 'Deletion detected')).toHaveCount(0)
  })
})
