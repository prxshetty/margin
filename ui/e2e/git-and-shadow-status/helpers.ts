import { test as base, expect, Locator, Page } from '@playwright/test'
import { tmpdir } from 'os'
import { basename, join } from 'path'
import { rmSync, statSync, readdirSync, chmodSync, existsSync } from 'fs'
import { E2E_API_BASE, E2E_UI_BASE } from '../isolated-env'

// Always the isolated backend — never the user's app on :8000.
const API_BASE = E2E_API_BASE

export function safeRemoveDirSync(dirPath: string) {
  try {
    rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    try {
      const resetPerms = (cur: string) => {
        if (!existsSync(cur)) return
        const stat = statSync(cur)
        if (stat.isDirectory()) {
          for (const entry of readdirSync(cur)) {
            resetPerms(join(cur, entry))
          }
          chmodSync(cur, 0o777)
        } else {
          chmodSync(cur, 0o666)
        }
      }
      resetPerms(dirPath)
      rmSync(dirPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    } catch (err) {
      console.warn(`Cleanup error for test workspace ${dirPath}:`, err)
    }
  }
}

export interface TestWorkspace {
  path: string
  isGit: boolean
}

/**
 * Custom Playwright test fixture that automatically scaffolds a brand-new,
 * isolated workspace in OS temp before each test and completely cleans it up after.
 */
export const test = base.extend<{ testWorkspace: TestWorkspace }>({
  testWorkspace: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, provideWorkspace, testInfo) => {
      const testTitle = testInfo.title.toLowerCase()
      const fileBase = (testInfo.file.split(/[/\\]/).pop() || '').toLowerCase()
      const isShadow =
        testTitle.includes('shadow') ||
        testTitle.includes('finalize') ||
        fileBase.includes('shadow') ||
        fileBase.includes('finalize')

      // 1. Capture full original application settings
      let originalSettings: Record<string, unknown> | null = null
      let actualWsPath: string | null = null
      try {
        const settingsRes = await fetch(`${API_BASE}/api/settings/`, {
          signal: AbortSignal.timeout(10000),
        })
        if (settingsRes.ok) {
          originalSettings = await settingsRes.json()
        }
      } catch {
        /* ignore */
      }

      // 2. Generate unique temp directory path
      const uniqueName = `margin_e2e_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
      const wsPath = join(tmpdir(), uniqueName).replace(/\\/g, '/')

      try {
        // 3. Create fresh workspace via backend API
        const parentDir = tmpdir().replace(/\\/g, '/')
        const createRes = await fetch(`${API_BASE}/api/workspace/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            parent_path: parentDir,
            name: uniqueName,
            init_git: !isShadow,
            set_as_active: true,
          }),
          signal: AbortSignal.timeout(10000),
        })

        if (!createRes.ok) {
          const err = await createRes.text()
          throw new Error(`Failed to create test workspace at ${wsPath}: ${err}`)
        }
        const createData = await createRes.json()
        actualWsPath = createData.path || wsPath

        // 4. Initialize known test default settings for predictable execution
        try {
          await fetch(`${API_BASE}/api/settings/`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              updates: {
                show_additions: true,
                show_deletions: true,
                show_file_action_labels: true,
                theme_family: 'sand',
                theme: 'light',
                text_style: 'system',
                editor_stats: 'words',
                linked_workspace_dir: actualWsPath,
              },
            }),
            signal: AbortSignal.timeout(10000),
          })
        } catch {
          /* ignore */
        }

        // 5. Run test within this isolated workspace
        await provideWorkspace({ path: actualWsPath || wsPath, isGit: !isShadow })
      } finally {
        // 6. Cleanup: Restore full original settings & permanently remove temp directory
        try {
          if (originalSettings) {
            await fetch(`${API_BASE}/api/settings/`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                updates: originalSettings,
              }),
              signal: AbortSignal.timeout(10000),
            }).catch(() => {})
          }

          if (actualWsPath) {
            safeRemoveDirSync(actualWsPath)
          } else {
            safeRemoveDirSync(wsPath)
          }
        } catch (err) {
          console.warn(`Cleanup error for test workspace:`, err)
        }
      }
    },
    { auto: true },
  ],
})

export { expect }

/**
 * Navigates to the isolated app instance's root.
 */
export async function gotoApp(page: Page) {
  try {
    await page.goto('/', { timeout: 15000 })
  } catch {
    await page.goto(E2E_UI_BASE, { timeout: 15000 })
  }
}

/**
 * Paces actions when running headed so actions can be observed comfortably.
 */
export async function pace(page: Page, ms = 600) {
  if (process.env.HEADED || process.argv.includes('--headed')) {
    await page.waitForTimeout(Math.max(ms, 1000))
  } else {
    await page.waitForTimeout(ms)
  }
}

/**
 * Selects a file in the sidebar by name.
 */
export async function selectFileInSidebar(page: Page, fileName: string) {
  const row = page.locator('.group').filter({ hasText: fileName }).first()
  await expect(row).toBeVisible({ timeout: 10000 })
  await row.click()
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 10000 })
  await pace(page, 500)
}

/** Accessible names of the sidebar's file status badges (getStatusIndicator in FileSidebar.tsx). */
export type StatusLabel =
  | 'Deletion detected'
  | 'Unstaged changes'
  | 'Staged changes'
  | 'Staged and unstaged changes'
  | 'Rename detected'

/**
 * A file row's status badge by its exact label; without a label, any status badge.
 * Matches the role attribute because getByRole('img') also finds the row's SVG icons.
 */
export function statusBadge(row: Locator, label?: StatusLabel) {
  return row.locator(label ? `[role="img"][aria-label="${label}"]` : '[role="img"]')
}

/**
 * A folder row in the sidebar by its workspace-relative path.
 */
export function folderRow(page: Page, folderPath: string) {
  return page.locator(`[data-folderpath="${folderPath}"]`)
}

/**
 * The sidebar's workspace switcher button, which is labelled with the active workspace's name.
 * Scoped to the app root: the open menu (rendered in document.body) lists the same name.
 */
export function workspaceSwitcher(page: Page, workspacePath: string) {
  return page.locator('#root').getByRole('button', { name: basename(workspacePath), exact: true })
}

/**
 * Opens a file or folder row's actions menu and picks an item.
 */
export async function chooseRowAction(page: Page, row: Locator, action: string) {
  await expect(row).toBeVisible({ timeout: 10000 })
  await row.hover()
  await row.getByRole('button', { name: /^Actions for / }).click()
  await page.getByRole('button', { name: action, exact: true }).click()
}

/**
 * Fills in the New file / New folder dialog and submits it.
 */
export async function submitCreateDialog(page: Page, kind: 'file' | 'folder', name: string) {
  const modal = page.locator('div.fixed').filter({ has: page.getByRole('heading', { name: `New ${kind}`, exact: true }) })
  await expect(modal).toBeVisible({ timeout: 5000 })
  await modal.getByRole('textbox').fill(name)
  await modal.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(modal).toHaveCount(0, { timeout: 10000 })
  await pace(page, 1000)
}

/**
 * Creates a file through a folder row's actions menu.
 */
export async function createFileInFolder(page: Page, folderPath: string, fileName: string) {
  await chooseRowAction(page, folderRow(page, folderPath), 'New file')
  await submitCreateDialog(page, 'file', fileName)
}

/**
 * Deletes a file through its row's actions menu and confirms the dialog.
 */
export async function deleteFile(page: Page, row: Locator, fileName: string) {
  await chooseRowAction(page, row, 'Delete')
  const modal = page.locator('div.fixed').filter({ hasText: `Delete ${fileName}?` })
  await expect(modal).toBeVisible({ timeout: 5000 })
  await modal.getByRole('button', { name: 'Delete', exact: true }).click()
  // The dialog stays open when the delete request fails.
  await expect(modal).toHaveCount(0, { timeout: 10000 })
  await pace(page, 1000)
}

/**
 * Types text into the ProseMirror TipTap editor canvas.
 */
export async function typeInEditor(page: Page, textToType: string) {
  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toBeVisible({ timeout: 10000 })
  await editor.click()

  await page.keyboard.type(textToType)
  await pace(page, 600)
}

/**
 * Saves active document (Ctrl+S / Cmd+S).
 */
export async function saveActiveDocument(page: Page) {
  await page.keyboard.press('ControlOrMeta+S')
  await pace(page, 600)
}

/**
 * Asserts the footer offers Stage/Snapshot for the open file. The same button turns into
 * an enabled Unstage once everything is staged, so being enabled is not enough.
 */
export async function expectCanStage(page: Page) {
  const btn = page.locator('[data-testid="stage-action"]')
  await expect(btn).toHaveAttribute('data-stage-state', 'stage', { timeout: 10000 })
  await expect(btn).toBeEnabled({ timeout: 10000 })
}

/**
 * Asserts a staged file has nothing further to stage: the footer offers Unstage instead of Stage.
 */
export async function expectFullyStaged(page: Page) {
  const btn = page.locator('[data-testid="stage-action"]')
  await expect(btn).toHaveAttribute('data-stage-state', 'unstage', { timeout: 10000 })
  await expect(btn).toHaveAccessibleName('Unstage', { timeout: 10000 })
}

/**
 * Clicks the Stage or Snapshot button in the sidebar's Current file footer.
 */
export async function clickStageOrSnapshot(page: Page) {
  await expectCanStage(page)
  await page.locator('[data-testid="stage-action"]').click()
  await pace(page, 1000)
}

/**
 * Renames a file or folder row through the inline editor (double-click the name).
 */
export async function renameInline(page: Page, row: ReturnType<Page['locator']>, newName: string) {
  await row.locator('span.truncate').first().dblclick()
  const input = page.locator('[data-testid="inline-rename-input"]')
  await expect(input).toBeVisible({ timeout: 5000 })
  await input.fill(newName)
  await input.press('Enter')
  await pace(page, 1000)
}

/**
 * Clicks the Restore button in the sidebar's Current file footer and confirms the modal.
 */
export async function restoreActiveDocument(
  page: Page,
  mode?: 'worktree_only' | 'staged_and_unstage' | 'committed'
) {
  const restoreBtn = page.locator('[data-testid="restore-action"]')
  await expect(restoreBtn).toBeEnabled({ timeout: 10000 })
  await restoreBtn.click()
  await pace(page, 500)

  if (mode) {
    const radio = page.locator(`input[value="${mode}"]`)
    if (await radio.count() > 0 && await radio.isEnabled()) {
      await radio.click()
      await pace(page, 300)
    }
  }

  // Confirm in modal
  const confirmBtn = page.getByRole('button', { name: /Restore File|Confirm Restore/i }).first()
  await expect(confirmBtn).toBeVisible({ timeout: 5000 })
  await confirmBtn.click()
  await pace(page, 1000)
}

/**
 * Clears all content from the editor canvas.
 */
export async function clearEditor(page: Page) {
  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toBeVisible({ timeout: 10000 })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  await pace(page, 500)
}

/**
 * Sets editor content by selecting all, clearing, and typing the new text.
 */
export async function setEditorContent(page: Page, text: string) {
  const editor = page.locator('.ProseMirror').first()
  await expect(editor).toBeVisible({ timeout: 10000 })
  await editor.click()
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Backspace')
  if (text) {
    await page.keyboard.type(text)
  }
  await pace(page, 500)
}
