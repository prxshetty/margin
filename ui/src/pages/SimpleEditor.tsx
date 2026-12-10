import { useState, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'
import { NovelEditor } from '../components/Editor/NovelEditor'
import { SimpleAssist } from '../components/SimpleAssist'
import { FileSidebar } from '../components/FileSidebar'
import { HoverTooltip } from '../components/HoverTooltip'
import { useEditorStore, type ApiFileItem } from '../stores/editorStore'
import { useSettingsStore } from '../stores/settingsStore'
import { toast } from '../stores/toastStore'
import { SettingsModal } from '../components/SettingsModal'
import { RestoreConfirmModal } from '../components/RestoreConfirmModal'
import type { RestoreMode } from '../lib/restoreOptions'
import { API_BASE } from '../lib/api'
import { refuseWhileAiBusy, savableContent } from '../lib/aiRunGuard'
import { openReviewFor } from '../lib/applyHarnessResult'
import { countReview } from '../lib/diffReview'
import { useReviewStore } from '../stores/reviewStore'
import {
  initWorkspaceStatusSync,
  refreshWorkspaceStatus,
  refreshDiffBase,
  normalizeMarkdownText,
  syncManifestFile,
} from '../lib/workspaceStatus'


const PANEL_MIN_WIDTH = 260
const PANEL_MAX_WIDTH = 600
const PANEL_DEFAULT_WIDTH = 320

function getStoredWidth(key: string, fallback: number): number {
  try {
    const stored = localStorage.getItem(key)
    if (stored) {
      const w = parseInt(stored, 10)
      if (w >= PANEL_MIN_WIDTH && w <= PANEL_MAX_WIDTH) return w
    }
  } catch { /* ignore */ }
  return fallback
}
async function savePromptFile(filePath: string, fileContent: string, markFileClean: (p: string, c?: string) => void): Promise<boolean> {
  try {
    const filename = filePath.replace('prompts/', '')
    const res = await fetch(`${API_BASE}/api/assist/prompts/${encodeURIComponent(filename)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: fileContent }),
      signal: AbortSignal.timeout(10000),
    })
    if (res.ok) {
      markFileClean(filePath, fileContent)
      return true
    }
    return false
  } catch (err) {
    console.error("Failed to save prompt file:", err)
    toast.error("Could not save prompt file — your changes are still in the editor.")
    return false
  }
}

async function saveWorkspaceFile(filePath: string, fileContent: string, markFileClean: (p: string, c?: string) => void): Promise<boolean> {
  try {
    const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(filePath)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: fileContent }),
      signal: AbortSignal.timeout(10000),
    })
    if (res.ok) {
      markFileClean(filePath, fileContent)
      refreshWorkspaceStatus(true)
      return true
    }
    return false
  } catch (err) {
    console.error("Failed to save file:", err)
    toast.error("Could not save file — your changes are still in the editor.")
    return false
  }
}

async function executeSave(
  path: string,
  contentToSave: string,
  markFileClean: (p: string, c?: string) => void
): Promise<boolean> {
  if (path.startsWith('prompts/')) {
    return await savePromptFile(path, contentToSave, markFileClean)
  }
  return await saveWorkspaceFile(path, contentToSave, markFileClean)
}

async function syncOpenedFilesAfterRestore(
  targetPath: string,
  restored: string,
  previousPath?: string
): Promise<void> {
  try {
    const filesRes = await fetch(`${API_BASE}/api/workspace/files`, {
      signal: AbortSignal.timeout(10000),
    })
    if (filesRes.ok) {
      const files: ApiFileItem[] = await filesRes.json()
      const { setOpenedFiles, openedFiles: existingFiles } = useEditorStore.getState()
      const promptEntries = existingFiles.filter((f) => f.path.startsWith('prompts/'))
      const mappedFiles = files.map((f: ApiFileItem) => {
        const existing = existingFiles.find((ef) => ef.path === f.path)
        return {
          name: f.name,
          path: f.path,
          content: f.path === targetPath ? restored : (existing ? existing.content : ''),
          originalContent: f.path === targetPath ? restored : (existing ? existing.originalContent : ''),
          deleted: Boolean(f.deleted),
          tracked: f.tracked !== undefined ? Boolean(f.tracked) : true,
        }
      })
      setOpenedFiles([...mappedFiles, ...promptEntries])
    }
  } catch {
    if (previousPath && previousPath !== targetPath) {
      const { setOpenedFiles, openedFiles: existingFiles } = useEditorStore.getState()
      const targetName = targetPath.split('/').pop() || targetPath
      setOpenedFiles(
        existingFiles.map((f) =>
          f.path === previousPath
            ? { ...f, name: targetName, path: targetPath, content: restored, originalContent: restored, deleted: false, tracked: true }
            : f
        )
      )
    }
  }
}

export default function SimpleEditor() {
  const markFileClean = useEditorStore((s) => s.markFileClean)
  const currentFilePath = useEditorStore((s) => s.currentFilePath)
  const setCurrentFilePath = useEditorStore((s) => s.setCurrentFilePath)
  const content = useEditorStore((s) => s.content)
  const setContent = useEditorStore((s) => s.setContent)
  const diffBaseContent = useEditorStore((s) => s.diffBaseContent)
  const setDiffBaseContent = useEditorStore((s) => s.setDiffBaseContent)
  const hasCommittedVersion = useEditorStore((s) => s.hasCommittedVersion)
  const currentStatus = useEditorStore((s) => s.currentFilePath ? s.fileStatusMap[s.currentFilePath] : undefined)
  const isAiBusy = useEditorStore((s) =>
    Boolean(s.aiRun) || Boolean(s.aiPendingEdit?.harness && s.aiPendingEdit.filePath === s.currentFilePath)
  )
  const isGitWorkspace = useEditorStore((s) => s.isGitWorkspace)
  const openedFiles = useEditorStore((s) => s.openedFiles)
  const { showSettings, setShowSettings, settings } = useSettingsStore()

  const [showRestoreModal, setShowRestoreModal] = useState(false)
  const [isRestoring, setIsRestoring] = useState(false)
  const [isStaging, setIsStaging] = useState(false)
  const [isUnstaging, setIsUnstaging] = useState(false)
  const [diffState, setDiffState] = useState<{ filePath: string; baseContent: string; label: string; source: 'head' | 'index' | null; loading?: boolean } | null>(null)
  const diffMode = useEditorStore((s) => s.diffMode)
  const setDiffMode = useEditorStore((s) => s.setDiffMode)

  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0
  const charCount = content.length

  const normalizedContent = normalizeMarkdownText(content || '')
  const normalizedDiffBase = normalizeMarkdownText(diffBaseContent || '')

  const currentFile = openedFiles.find((f) => f.path === currentFilePath)
  const isDeleted = Boolean(currentFile?.deleted) || currentStatus === 'staged_deleted' || currentStatus === 'unstaged_deleted'
  const normalizedOriginal = normalizeMarkdownText(currentFile?.originalContent || '')
  const isDirty = currentFile && !isDeleted ? normalizedContent !== normalizedOriginal : false

  const isDirtyRef = useRef(false)
  const savePromiseRef = useRef<Promise<boolean> | null>(null)
  const isSavingRef = useRef<boolean>(false)
  const pendingSaveQueueRef = useRef<Map<string, string>>(new Map())
  const activeFilePathRef = useRef<string | null>(null)

  useEffect(() => {
    isDirtyRef.current = isDirty
    activeFilePathRef.current = currentFilePath
  }, [isDirty, currentFilePath])

  useEffect(() => {
    const handlePageHide = () => {
      if (!isDirtyRef.current || !activeFilePathRef.current) return

      const fileContent = savableContent(activeFilePathRef.current)
      if (fileContent === null) return

      const isPrompt = activeFilePathRef.current.startsWith('prompts/')
      let url = `${API_BASE}/api/workspace/files/${encodeURIComponent(activeFilePathRef.current)}`
      if (isPrompt) {
        const filename = activeFilePathRef.current.replace('prompts/', '')
        url = `${API_BASE}/api/assist/prompts/${encodeURIComponent(filename)}`
      }

      fetch(url, {
        method: isPrompt ? 'POST' : 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: fileContent }),
      }).catch(() => {
        // ignore unload network error
      })
    }
    window.addEventListener('pagehide', handlePageHide)
    return () => window.removeEventListener('pagehide', handlePageHide)
  }, [])

  const isStaged =
    currentStatus === 'staged' ||
    currentStatus === 'staged_renamed' ||
    currentStatus === 'staged_modified' ||
    currentStatus === 'staged_renamed_modified' ||
    currentStatus === 'staged_deleted'
  const hasDiffChanges =
    diffBaseContent !== null
      ? normalizedContent !== normalizedDiffBase ||
        currentStatus === 'unstaged_modified' ||
        currentStatus === 'staged_modified' ||
        currentStatus === 'staged_renamed_modified' ||
        isDeleted
      : normalizedContent.length > 0
  const isRenamed =
    currentStatus === 'staged_renamed' ||
    currentStatus === 'staged_renamed_modified'
  const canRestore =
    Boolean(currentFilePath) &&
    !isRestoring &&
    !isAiBusy &&
    (isDeleted ||
      isRenamed ||
      (isStaged && hasCommittedVersion) ||
      (diffBaseContent !== null && normalizedContent !== normalizedDiffBase))

  // Initialize event-driven status sync on focus/visibility change
  useEffect(() => {
    const cleanup = initWorkspaceStatusSync()
    return cleanup
  }, [])

  // Fetch diff base whenever currentFilePath or workspace settings change
  useEffect(() => {
    if (!currentFilePath) {
      setDiffBaseContent(null)
      return
    }
    refreshDiffBase(currentFilePath)
  }, [currentFilePath, settings?.linked_workspace_dir, setDiffBaseContent])

  useEffect(() => {
    if (!settings?.theme) return

    const root = document.documentElement
    const themeMode = settings.theme
    const themeFamily = settings.theme_family || 'sand'
    const textStyle = settings.text_style || 'system'
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      const isDark = themeMode === 'dark' || (themeMode === 'system' && media.matches)
      root.classList.toggle('dark', isDark)
      root.dataset.themeFamily = themeFamily
      root.dataset.textStyle = textStyle
      localStorage.setItem('simple-dark-mode', String(isDark))
      localStorage.setItem('simple-theme-mode', themeMode)
      localStorage.setItem('simple-theme-family', themeFamily)
      localStorage.setItem('simple-text-style', textStyle)
    }

    applyTheme()
    if (themeMode !== 'system') return

    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [settings?.theme, settings?.theme_family, settings?.text_style])
  const [panelOpen, setPanelOpen] = useState(true)
  const [panelWidth, setPanelWidth] = useState(() => getStoredWidth('simple-ai-panel-width', PANEL_DEFAULT_WIDTH))
  const aiDraggingRef = useRef(false)

  const [filesPanelOpen, setFilesPanelOpen] = useState(true)
  const [filesPanelWidth, setFilesPanelWidth] = useState(() => getStoredWidth('simple-files-panel-width', PANEL_DEFAULT_WIDTH))
  const filesDraggingRef = useRef(false)
  const [isResizing, setIsResizing] = useState(false)
  const filesPanelWidthRef = useRef(filesPanelWidth)
  const panelWidthRef = useRef(panelWidth)

  useEffect(() => {
    filesPanelWidthRef.current = filesPanelWidth
  }, [filesPanelWidth])

  useEffect(() => {
    panelWidthRef.current = panelWidth
  }, [panelWidth])

  // Panels dropdown (workspace-select styling) + peek-to-reveal: when the
  // files sidebar is collapsed, the dropdown shows briefly, fades away, and
  // returns while the pointer rests near the editor's left edge.
  const [showPanelsMenu, setShowPanelsMenu] = useState(false)
  const [panelsPos, setPanelsPos] = useState<{ left: number; top: number; minWidth: number } | null>(null)
  const panelsButtonRef = useRef<HTMLButtonElement>(null)
  const panelsMenuRef = useRef<HTMLDivElement>(null)
  const [peekVisible, setPeekVisible] = useState(false)
  const peekTimerRef = useRef<number | null>(null)

  const clearPeekTimer = useCallback(() => {
    if (peekTimerRef.current !== null) {
      window.clearTimeout(peekTimerRef.current)
      peekTimerRef.current = null
    }
  }, [])
  const scheduleHidePeek = useCallback(() => {
    clearPeekTimer()
    peekTimerRef.current = window.setTimeout(() => setPeekVisible(false), 2000)
  }, [clearPeekTimer])
  const showPeek = useCallback(() => {
    clearPeekTimer()
    setPeekVisible(true)
  }, [clearPeekTimer])

  // Adjust during render (codebase pattern): collapsing the files panel
  // peeks the dropdown controls, which then fade after a couple of seconds.
  const [prevFilesOpen, setPrevFilesOpen] = useState(filesPanelOpen)
  if (prevFilesOpen !== filesPanelOpen) {
    setPrevFilesOpen(filesPanelOpen)
    setPeekVisible(!filesPanelOpen)
  }

  useEffect(() => {
    if (filesPanelOpen || !peekVisible) return
    const t = window.setTimeout(() => setPeekVisible(false), 2500)
    return () => window.clearTimeout(t)
  }, [filesPanelOpen, peekVisible])

  useEffect(() => {
    if (!showPanelsMenu) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (panelsButtonRef.current?.contains(target)) return
      if (panelsMenuRef.current?.contains(target)) return
      setShowPanelsMenu(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowPanelsMenu(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [showPanelsMenu])

  const togglePanelsMenu = useCallback(() => {
    setShowPanelsMenu((open) => {
      if (!open && panelsButtonRef.current) {
        const rect = panelsButtonRef.current.getBoundingClientRect()
        setPanelsPos({
          left: Math.min(rect.left, window.innerWidth - 230),
          top: rect.bottom + 6,
          minWidth: Math.max(rect.width, 160),
        })
      }
      return !open
    })
  }, [])

  const editorContainerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = editorContainerRef.current
    if (!el) return

    let timeoutId: number
    const handleScroll = () => {
      el.classList.add('is-scrolling')
      clearTimeout(timeoutId)
      timeoutId = window.setTimeout(() => {
        el.classList.remove('is-scrolling')
      }, 1000)
    }

    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', handleScroll)
      clearTimeout(timeoutId)
    }
  }, [])

  const handleSave = useCallback(
    async (explicitPath?: string, explicitContent?: string): Promise<boolean> => {
      const targetPath = explicitPath || useEditorStore.getState().currentFilePath
      if (!targetPath) return true

      const store = useEditorStore.getState()
      const currentStatus = store.fileStatusMap[targetPath]
      if (currentStatus === 'staged_deleted' || currentStatus === 'unstaged_deleted') {
        return true
      }

      const targetFile = store.openedFiles.find((f) => f.path === targetPath)
      const fileContent =
        explicitContent !== undefined
          ? explicitContent
          : targetPath === store.currentFilePath
          ? savableContent(targetPath)
          : targetFile?.content ?? ''
      // A pending harness review: disk already holds the agent's version.
      if (fileContent === null) return true

      const currentFile = targetFile
      if (!currentFile || currentFile.deleted) {
        return true
      }
      if (!isSavingRef.current && pendingSaveQueueRef.current.size === 0) {
        const normContent = normalizeMarkdownText(fileContent || '')
        const normOriginal = normalizeMarkdownText(currentFile.originalContent || '')
        if (normContent === normOriginal) {
          return true
        }
      }

      pendingSaveQueueRef.current.set(targetPath, fileContent)

      if (isSavingRef.current) {
        if (savePromiseRef.current) {
          return (await savePromiseRef.current) ?? false
        }
        return false
      }

      const drainQueue = async (): Promise<boolean> => {
        isSavingRef.current = true
        let overallSuccess = true
        try {
          while (pendingSaveQueueRef.current.size > 0) {
            const nextEntry = pendingSaveQueueRef.current.entries().next().value
            if (!nextEntry) break
            const [nextPath, nextContent] = nextEntry
            pendingSaveQueueRef.current.delete(nextPath)

            const currentStore = useEditorStore.getState()
            const fileStatus = currentStore.fileStatusMap[nextPath]
            if (fileStatus === 'staged_deleted' || fileStatus === 'unstaged_deleted') {
              continue
            }

            const latestFile = currentStore.openedFiles.find((f) => f.path === nextPath)
            if (!latestFile || latestFile.deleted) {
              continue
            }

            const normContent = normalizeMarkdownText(nextContent || '')
            const normOriginal = normalizeMarkdownText(latestFile.originalContent || '')
            if (normContent === normOriginal) {
              continue
            }

            const success = await executeSave(nextPath, nextContent, markFileClean)
            if (!success) {
              overallSuccess = false
            }
          }
        } finally {
          isSavingRef.current = false
          savePromiseRef.current = null
        }
        return overallSuccess
      }

      const p = drainQueue()
      savePromiseRef.current = p
      return await p
    },
    [markFileClean]
  )

  // Lets code outside the editor (workspace switching in Settings) flush the open file.
  useEffect(() => {
    useEditorStore.getState().setSaveActiveFile(() => handleSave())
    return () => useEditorStore.getState().setSaveActiveFile(null)
  }, [handleSave])

  const handleStageOrSnapshot = async () => {
    if (!currentFilePath) return
    setIsStaging(true)
    try {
      const saveOk = await handleSave()
      if (!saveOk) {
        console.error("Staging aborted because save operation failed.")
        return
      }
      const contentToStage = savableContent(currentFilePath)
      if (contentToStage === null) {
        toast.info('Accept or reject the AI changes before staging this file.')
        return
      }
      const res = await fetch(`${API_BASE}/api/workspace/stage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentFilePath, content: contentToStage }),
        signal: AbortSignal.timeout(10000),
      })
      if (res.ok) {
        const data = await res.json()
        setDiffBaseContent(data.base_content ?? contentToStage)
        if (data.has_committed_version !== undefined) {
          useEditorStore.getState().setHasCommittedVersion(Boolean(data.has_committed_version))
        }
        const curStore = useEditorStore.getState()
        curStore.setOpenedFiles(
          curStore.openedFiles.map((f) => (f.path === currentFilePath ? { ...f, tracked: true } : f))
        )
        markFileClean(currentFilePath, contentToStage)
        refreshWorkspaceStatus(true)
      } else {
        const err = await res.json().catch(() => null)
        toast.error(`Failed to stage/snapshot: ${err?.detail || 'Unknown error'}`)
      }
    } catch (err) {
      console.error('Failed to stage/snapshot file:', err)
      toast.error('Network error while staging/snapshotting file')
    } finally {
      setIsStaging(false)
    }
  }

  const handleRestoreConfirm = async (mode: RestoreMode = 'committed') => {
    if (!currentFilePath) return
    if (refuseWhileAiBusy()) return
    setIsRestoring(true)
    try {
      const res = await fetch(`${API_BASE}/api/workspace/restore-diff-base`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentFilePath, mode }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        toast.error(`Failed to restore: ${err?.detail || 'Unknown error'}`)
        return
      }

      const data = await res.json()
      const restored = data.restored_content ?? ''
      const targetPath = (data.restored_path as string) || currentFilePath
      const isPathChanged = targetPath !== currentFilePath

      const editorInstance = useEditorStore.getState().editor
      if (editorInstance) {
        editorInstance.commands.setContent(restored, { emitUpdate: false })
      }
      if (isDeleted || isPathChanged) {
        await syncOpenedFilesAfterRestore(targetPath, restored, currentFilePath)
      }
      if (isPathChanged) {
        const nextStatusMap = { ...useEditorStore.getState().fileStatusMap }
        if (currentFilePath in nextStatusMap) {
          delete nextStatusMap[currentFilePath]
          useEditorStore.getState().setFileStatusMap(nextStatusMap)
        }
        setCurrentFilePath(targetPath)
      }
      setContent(restored)
      setDiffBaseContent(data.base_content !== undefined ? data.base_content : restored)
      if (data.base_content !== undefined) {
        useEditorStore.getState().setHasCommittedVersion(data.base_content !== null)
      }
      markFileClean(targetPath, restored)
      const folder = targetPath.includes('/') ? targetPath.split('/')[0] : ''
      if (folder) {
        await syncManifestFile(folder)
      }
      setShowRestoreModal(false)
      refreshWorkspaceStatus(true)
    } catch (err) {
      console.error('Failed to restore file:', err)
      toast.error('Network error while restoring file')
    } finally {
      setIsRestoring(false)
    }
  }

  const handleUnstage = useCallback(async () => {
    if (!currentFilePath || refuseWhileAiBusy()) return
    setIsUnstaging(true)
    try {
      const res = await fetch(`${API_BASE}/api/workspace/unstage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: currentFilePath }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        toast.error(`Failed to unstage: ${err?.detail || res.statusText}`)
        return
      }
      await refreshDiffBase(currentFilePath)
      refreshWorkspaceStatus(true)
      toast.success(isGitWorkspace ? 'Unstaged — your edits are unchanged.' : 'Snapshot removed — your edits are unchanged.')
    } catch (err) {
      toast.error(`Network error while unstaging: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsUnstaging(false)
    }
  }, [currentFilePath, isGitWorkspace])

  const handleOpenDiff = useCallback(async (targetPath?: string, sourceOverride?: 'head' | 'index') => {
    // Read fresh state: after a file switch the closure still names the old
    // file, but the store already holds the newly selected one.
    const store = useEditorStore.getState()
    const path = targetPath ?? store.currentFilePath
    if (!path) return
    // Never render one file's baseline against another file's text: drop any
    // stale diff for a different file before the async probe below.
    setDiffState((prev) => (prev && prev.filePath !== path ? null : prev))
    const docContent = path === store.currentFilePath ? store.content : ''
    const pending = store.aiPendingEdit && store.aiPendingEdit.filePath === path
      ? store.aiPendingEdit.previousContent
      : null

    const fetchBase = async (source: 'head' | 'index'): Promise<string | null> => {
      try {
        const res = await fetch(
          `${API_BASE}/api/workspace/diff-base?path=${encodeURIComponent(path)}&source=${source}`,
          { signal: AbortSignal.timeout(8000) }
        )
        if (!res.ok) return null
        const data = await res.json()
        return data.has_base && data.base_content != null ? (data.base_content as string) : null
      } catch {
        return null
      }
    }

    if (pending) {
      setDiffState({ filePath: path, baseContent: pending, label: 'Before AI edit', source: null })
      return
    }

    // Mount the pane for this file immediately (plain text while loading) so
    // switching files in diff mode never flashes back to the editor surface.
    setDiffState({ filePath: path, baseContent: docContent, label: 'Loading…', source: null, loading: true })
    const clearLoading = () =>
      setDiffState((prev) => (prev?.loading && prev.filePath === path ? null : prev))

    let base: string | null
    let source: 'head' | 'index' | null = sourceOverride ?? 'index'
    let label = isGitWorkspace ? (source === 'head' ? 'Git HEAD' : 'Staged baseline') : 'Snapshot baseline'

    if (sourceOverride) {
      base = await fetchBase(sourceOverride)
      if (base === null) {
        toast.info(sourceOverride === 'head'
          ? 'No committed version yet — nothing to compare against HEAD.'
          : 'Nothing staged yet for this file.')
        clearLoading()
        return
      }
    } else {
      base = path === store.currentFilePath ? store.diffBaseContent : null
      // A file switch resets the cached base to null; fetch the index
      // baseline directly instead of trusting the (just-cleared) cache.
      if (base === null) {
        base = await fetchBase('index')
      }
      // After staging, the snapshot base equals the document. Compare with the
      // committed version instead so the user can still see what they changed.
      if (base === null || normalizeMarkdownText(base) === normalizeMarkdownText(docContent)) {
        const headBase = await fetchBase('head')
        if (headBase !== null) {
          base = headBase
          source = 'head'
          label = isGitWorkspace ? 'Git HEAD' : 'Snapshot baseline'
        } else if (base === null || normalizeMarkdownText(base) === normalizeMarkdownText(docContent)) {
          // No committed version either (new file): diff against empty, so a
          // staged new file shows as all additions instead of an empty diff.
          base = ''
          source = null
          label = 'New file'
        }
      }
    }

    if (base === null) {
      toast.info('No baseline yet — stage or snapshot a version first.')
      clearLoading()
      return
    }
    // The file may have switched again while probing; only open for `path`
    // if it is still the open file (or no file switch happened).
    if (useEditorStore.getState().currentFilePath !== path) {
      clearLoading()
      return
    }
    setDiffState({ filePath: path, baseContent: base, label, source })
    // Diff mode IS review mode: decisions are available inline immediately,
    // with any previously persisted decisions for this baseline restored.
    const review = openReviewFor(path, base, docContent, 'manual')
    if (review) {
      useReviewStore.getState().openReview(review)
    }
  }, [isGitWorkspace])

  const handleToggleDiffMode = useCallback(() => {
    if (diffMode) {
      setDiffMode(false)
      setDiffState(null)
    } else {
      setDiffMode(true)
      void handleOpenDiff()
    }
  }, [diffMode, handleOpenDiff, setDiffMode])

  // Esc exits diff mode (the commit popup consumes the first Esc).
  useEffect(() => {
    if (!diffMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if ((e.target as HTMLElement | null)?.closest?.('input[aria-label="Commit message"]')) return
      setDiffMode(false)
      setDiffState(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [diffMode, setDiffMode])

  const activeReviewKey = useReviewStore((s) => s.activeKey)
  const reviewsMap = useReviewStore((s) => s.reviews)
  const activeReviewRaw = activeReviewKey ? reviewsMap[activeReviewKey] : null
  const activeReview = activeReviewRaw && activeReviewRaw.filePath === currentFilePath ? activeReviewRaw : null
  const reviewCounts = diffMode && activeReview ? countReview(activeReview.hunks, activeReview.decisions) : null

  const handleOpenRestore = async () => {
    if (refuseWhileAiBusy()) return
    if (isDirty) {
      await handleSave()
    }
    setShowRestoreModal(true)
  }

  const stageDisabled = !currentFilePath || !hasDiffChanges || isStaging || isDeleted || isAiBusy
  const unstageDisabled = !currentFilePath || !isStaged || isUnstaging || isAiBusy
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        handleSave()
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange)
  }, [handleSave])

  // Drag-to-resize handler for sidebar panels
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (filesDraggingRef.current) {
        const newWidth = Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, e.clientX))
        setFilesPanelWidth(newWidth)
      } else if (aiDraggingRef.current) {
        const newWidth = Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, window.innerWidth - e.clientX))
        setPanelWidth(newWidth)
      }
    }
    const handleMouseUp = () => {
      if (filesDraggingRef.current) {
        filesDraggingRef.current = false
        localStorage.setItem('simple-files-panel-width', String(filesPanelWidthRef.current))
      }
      if (aiDraggingRef.current) {
        aiDraggingRef.current = false
        localStorage.setItem('simple-ai-panel-width', String(panelWidthRef.current))
      }
      setIsResizing(false)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }
  }, [])

  return (
    <div className="h-screen flex bg-[var(--bg-editor)] p-2 overflow-hidden select-none">
      {/* Left Sidebar (FileSidebar) with Slide/Fade Transition */}
      <div
        className="shrink-0 overflow-hidden flex"
        style={{
          width: filesPanelOpen ? filesPanelWidth + 8 : 0,
          opacity: filesPanelOpen ? 1 : 0,
          transform: filesPanelOpen ? 'translateX(0)' : 'translateX(-16px)',
          transition: isResizing ? 'none' : 'width 350ms cubic-bezier(0.16, 1, 0.3, 1), transform 350ms cubic-bezier(0.16, 1, 0.3, 1), opacity 350ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        <div style={{ width: filesPanelWidth }} className="h-full bg-transparent overflow-y-auto min-w-0">
          <FileSidebar
            onSaveCurrentFile={handleSave}
            filesPanelOpen={filesPanelOpen}
            setFilesPanelOpen={setFilesPanelOpen}
            onStage={handleStageOrSnapshot}
            onUnstage={handleUnstage}
            onToggleDiff={handleToggleDiffMode}
            onOpenDiffForFile={(path) => { void handleOpenDiff(path) }}
            onCloseDiffView={() => setDiffState(null)}
            diffMode={diffMode}
            diffBaseSource={diffState?.source ?? null}
            onChangeDiffBase={(src) => { if (diffState) void handleOpenDiff(diffState.filePath, src) }}
            onRestore={handleOpenRestore}
            stageDisabled={stageDisabled}
            unstageDisabled={unstageDisabled}
            restoreDisabled={!canRestore}
            stageLabel={isGitWorkspace ? 'Stage' : 'Snapshot'}
            isStaging={isStaging}
            isUnstaging={isUnstaging}
            isRestoring={isRestoring}
          />
        </div>
        <div
          onMouseDown={(e) => {
            e.preventDefault()
            filesDraggingRef.current = true
            setIsResizing(true)
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          className="w-2 cursor-col-resize flex-shrink-0 relative group transition-all"
        >
          <div className="absolute top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2 w-[4px] h-8 rounded-full bg-[var(--border)] opacity-0 group-hover:opacity-100 group-hover:bg-[var(--text-muted)] transition-all duration-200" />
        </div>
      </div>

      {/* Floating Manuscript Editor Card */}
      <div className="editor-card flex-1 bg-[var(--bg)] border border-[var(--border-subtle)] rounded-[14px] shadow-[0_2px_8px_rgba(0,0,0,0.03),0_16px_48px_rgba(0,0,0,0.06)] flex flex-col overflow-hidden min-w-0 select-text animate-scale-in relative">
        {/* Peek zone: hovering the editor's left edge reveals panel controls
            while the files sidebar is collapsed. */}
        {!filesPanelOpen && (
          <div
            className="absolute left-0 top-0 bottom-0 w-6 z-10"
            onMouseEnter={showPeek}
            onMouseLeave={scheduleHidePeek}
          />
        )}

        {/* Panels dropdown (workspace-select styling): toggles both sidebars. */}
        <div
          className="absolute top-4 left-4 z-20 transition-opacity duration-200"
          style={{
            opacity: filesPanelOpen || peekVisible || showPanelsMenu ? 1 : 0,
            pointerEvents: filesPanelOpen || peekVisible || showPanelsMenu ? 'auto' : 'none',
          }}
          onMouseEnter={showPeek}
          onMouseLeave={scheduleHidePeek}
        >
          <button
            ref={panelsButtonRef}
            onClick={togglePanelsMenu}
            aria-label="Panels"
            aria-expanded={showPanelsMenu}
            data-tip="Show or hide panels"
            className={`flex items-center gap-1.5 px-1.5 py-1 rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60 transition-all cursor-pointer active:scale-[0.98] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${showPanelsMenu ? 'bg-[var(--border-sidebar)]/60 text-[var(--text-heading)]' : ''}`}
          >
            <span className="font-sans font-medium text-[12px]">Panels</span>
            <ChevronDown className={`w-3 h-3 shrink-0 transition-transform duration-150 ${showPanelsMenu ? 'rotate-180' : ''}`} strokeWidth={2} />
          </button>
          {showPanelsMenu && panelsPos && createPortal(
            <div
              ref={panelsMenuRef}
              style={{ left: `${panelsPos.left}px`, top: `${panelsPos.top}px`, minWidth: `${panelsPos.minWidth}px` }}
              className="fixed z-50 w-52 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5"
            >
              <button
                onClick={() => setFilesPanelOpen(!filesPanelOpen)}
                aria-pressed={filesPanelOpen}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
              >
                <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">Files Panel</span>
                {filesPanelOpen && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
              </button>
              <button
                onClick={() => setPanelOpen(!panelOpen)}
                aria-pressed={panelOpen}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
              >
                <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">AI Assist</span>
                {panelOpen && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
              </button>
            </div>,
            document.body
          )}
        </div>

        {/* Deleted File Warning Banner */}
        {isDeleted && (
          <div className="bg-[var(--danger-bg)] border-b border-[var(--danger-muted)] px-6 py-2.5 flex items-center gap-2 text-xs text-[var(--danger)] select-none shrink-0">
            <span className="w-2 h-2 rounded-full bg-[var(--danger)] animate-pulse shrink-0" />
            <span>
              {isGitWorkspace
                ? `This file was deleted in Git (${currentStatus === 'staged_deleted' ? 'staged' : 'unstaged'}). Viewing in read-only mode.`
                : 'This file was deleted. Viewing snapshot in read-only mode.'}
            </span>
          </div>
        )}

        {/* Scrolling Editor area */}
        <div ref={editorContainerRef} className="editor-scroll-container flex-1 p-8 overflow-y-auto min-w-0 relative">
          <NovelEditor showInlinePopup={true} onSave={handleSave} />
        </div>

        {/* Bottom bar keeps only the stats pill; file actions live in the sidebar footer. */}
        {Boolean(currentFilePath) && settings?.editor_stats && settings.editor_stats !== 'none' && (
          <div className="editor-bottom-bar shrink-0 px-4 py-2 flex items-center justify-end gap-4 border-t border-[var(--border-subtle)] bg-[var(--bg)]/90 backdrop-blur-[2px] z-10 select-none">
            <div className="px-2.5 py-1 bg-[var(--bg)]/80 backdrop-blur-[2px] border border-[var(--border-subtle)] rounded-[6px] text-[10px] text-[var(--text-secondary)] font-medium shadow-sm select-none animate-fade-in">
              {settings.editor_stats === 'words' && `${wordCount} words`}
              {settings.editor_stats === 'characters' && `${charCount} characters`}
              {settings.editor_stats === 'both' && `${wordCount} words · ${charCount} chars`}
            </div>
          </div>
        )}

        {/* Review counter: subtle, bottom-left (stats pill owns bottom-right). */}
        {diffMode && reviewCounts && reviewCounts.total > 0 && (
          <div className="absolute bottom-4 left-4 z-10 px-2.5 py-1 bg-[var(--bg)]/80 backdrop-blur-[2px] border border-[var(--border-subtle)] rounded-[6px] text-[10px] text-[var(--text-secondary)] font-medium shadow-sm select-none animate-fade-in">
            {[
              reviewCounts.accepted > 0 ? `${reviewCounts.accepted} accepted` : null,
              reviewCounts.remaining > 0 ? `${reviewCounts.remaining} pending` : null,
              `${reviewCounts.total} changes`,
            ].filter(Boolean).join(' · ')}
          </div>
        )}
      </div>

      {/* Right Sidebar (SimpleAssist) with Slide/Fade Transition */}
      <div
        className="shrink-0 overflow-hidden flex"
        style={{
          width: panelOpen ? panelWidth + 8 : 0,
          opacity: panelOpen ? 1 : 0,
          transform: panelOpen ? 'translateX(0)' : 'translateX(16px)',
          transition: isResizing ? 'none' : 'width 350ms cubic-bezier(0.16, 1, 0.3, 1), transform 350ms cubic-bezier(0.16, 1, 0.3, 1), opacity 350ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
      >
        <div
          onMouseDown={(e) => {
            e.preventDefault()
            aiDraggingRef.current = true
            setIsResizing(true)
            document.body.style.cursor = 'col-resize'
            document.body.style.userSelect = 'none'
          }}
          className="w-2 cursor-col-resize flex-shrink-0 relative group transition-all"
        >
          <div className="absolute top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2 w-[4px] h-8 rounded-full bg-[var(--border)] opacity-0 group-hover:opacity-100 group-hover:bg-[var(--text-muted)] transition-all duration-200" />
        </div>
        <div style={{ width: panelWidth }} className="h-full bg-transparent overflow-y-auto min-w-0">
          <SimpleAssist />
        </div>
      </div>

      {showSettings && (
        <SettingsModal onClose={() => setShowSettings(false)} />
      )}

      {showRestoreModal && currentFilePath && (
        <RestoreConfirmModal
          isOpen={showRestoreModal}
          onClose={() => setShowRestoreModal(false)}
          onConfirm={handleRestoreConfirm}
          fileName={currentFilePath.split('/').pop() || currentFilePath}
          filePath={currentFilePath}
          isGitWorkspace={Boolean(isGitWorkspace)}
          isDeleted={isDeleted}
          isRestoring={isRestoring}
          fileStatus={currentStatus}
          hasCommittedVersion={hasCommittedVersion}
          hasUnstagedChanges={Boolean(
            (diffBaseContent !== null && normalizedContent !== normalizedDiffBase) || isDirty
          )}
        />
      )}

      <HoverTooltip />
    </div>
  )
}
