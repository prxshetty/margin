import { test, expect, gotoApp, createFileInFolder, deleteFile, folderRow, submitCreateDialog, pace } from '../helpers'

test.describe('Group 2: File Operations - TC-2.1 Create File & Section Folder', () => {
  test('creates new file via the folder actions menu and new section folder via the header menu', async ({ page }) => {
    await gotoApp(page)
    await pace(page, 1000)

    const uniqueId = Date.now().toString().slice(-4)
    const newFileName = `char-${uniqueId}.md`

    // 1. Create a file from the characters/ actions menu
    await createFileInFolder(page, 'characters', newFileName)

    // 2. Verify new file appears in sidebar and is selected
    const createdRow = page.locator('.group').filter({ hasText: newFileName }).first()
    await expect(createdRow).toBeVisible()

    // 3. Create new Section Folder via the header's New file or folder menu
    await page.getByRole('button', { name: 'New file or folder', exact: true }).click()
    await page.getByRole('button', { name: 'New folder', exact: true }).click()
    const newFolderName = `locs${uniqueId}`
    await submitCreateDialog(page, 'folder', newFolderName)

    // Verify new folder appears in sidebar
    const createdFolder = folderRow(page, newFolderName)
    await expect(createdFolder).toBeVisible()

    // Cleanup: Delete the created test file
    await deleteFile(page, createdRow, newFileName)
  })
})
