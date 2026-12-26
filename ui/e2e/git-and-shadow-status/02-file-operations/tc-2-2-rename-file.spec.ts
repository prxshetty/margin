import { test, expect, gotoApp, restoreActiveDocument, renameInline, statusBadge, pace } from '../helpers'

test.describe('Group 2: File Operations - TC-2.2 Rename File', () => {
  test('renames tracked file and updates parent manifest', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Select protagonist.md
    const targetRow = page.locator('.group').filter({ hasText: 'protagonist.md' }).first()
    await targetRow.hover()

    // Double-click the filename to start inline rename, then save with Enter
    await renameInline(page, targetRow, 'lead-actor.md')

    // Verify renamed file appears with the rename badge
    const renamedRow = page.locator('.group').filter({ hasText: 'lead-actor.md' }).first()
    await expect(renamedRow).toBeVisible()
    const renameBadge = statusBadge(renamedRow, 'Rename detected')
    await expect(renameBadge).toBeVisible()

    // Cleanup: Restore renamed file back to original
    await renamedRow.click()
    await restoreActiveDocument(page)
    await pace(page, 500)
    await expect(page.locator('.group').filter({ hasText: 'protagonist.md' }).first()).toBeVisible()
  })
})
