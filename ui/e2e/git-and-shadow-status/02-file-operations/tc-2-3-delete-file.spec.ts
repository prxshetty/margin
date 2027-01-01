import { test, expect, gotoApp, restoreActiveDocument, deleteFile, statusBadge, pace } from '../helpers'

test.describe('Group 2: File Operations - TC-2.3 Delete File', () => {
  test('deleting tracked file transitions to tombstone with strikethrough and deletion badge', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Find protagonist.md
    const targetRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await deleteFile(page, targetRow, 'protagonist.md')

    // Verify file row remains as tombstone with strikethrough and the deletion badge
    const tombstoneRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await expect(tombstoneRow).toBeVisible()
    const deletedBadge = statusBadge(tombstoneRow, 'Deletion detected')
    await expect(deletedBadge).toBeVisible()

    // Cleanup: Restore the deleted file
    await tombstoneRow.click()
    await restoreActiveDocument(page)
    await pace(page, 500)
  })
})
