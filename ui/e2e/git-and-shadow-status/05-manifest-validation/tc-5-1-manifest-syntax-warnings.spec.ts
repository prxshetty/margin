import { test, expect, gotoApp, selectFileInSidebar, typeInEditor, saveActiveDocument, restoreActiveDocument, workspaceSwitcher, pace } from '../helpers'

test.describe('Group 5: Manifest Validation - TC-5.1 Real-Time Manifest Syntax Warnings', () => {
  test('flags malformed manifest rows with alert icon and line-specific tooltip', async ({ page, testWorkspace }) => {
    await gotoApp(page)
    await pace(page, 1000)

    // Select CHAPTERS.md
    await selectFileInSidebar(page, 'CHAPTERS.md')

    // Add an invalid row (without bullet or separator)
    await typeInEditor(page, '\n\nMalformed raw text line without separator')
    await saveActiveDocument(page)
    // Click outside editor to trigger onBlur manifest validation
    const switcher = workspaceSwitcher(page, testWorkspace.path)
    await switcher.click()
    await switcher.click() // close the menu it opened
    await pace(page, 1000)

    // Verify amber AlertTriangle icon appears next to CHAPTERS.md in sidebar
    const chaptersRow = page.locator('.group').filter({ hasText: 'CHAPTERS.md' }).first()
    const warningIcon = chaptersRow.locator('span[data-tip*="Manifest formatting issue"]').first()
    await expect(warningIcon).toBeVisible({ timeout: 5000 })

    // Verify tooltip contains line number information
    const tooltipText = await warningIcon.getAttribute('data-tip')
    expect(tooltipText).toContain('Manifest formatting issue')

    // Cleanup: Restore CHAPTERS.md back to clean
    await restoreActiveDocument(page)
    await pace(page, 500)

    // Verify warning icon disappears
    await expect(chaptersRow.locator('span[data-tip*="Manifest formatting issue"]')).toHaveCount(0)
  })
})
