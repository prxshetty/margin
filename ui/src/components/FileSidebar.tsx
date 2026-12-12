import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import {
  FileText,
  Loader,
  Check,
  ChevronDown,
  FileDiff,
  FilePlus,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Trash2,
  Plus,
  AlertTriangle,
  ArrowUp,
  GitCommitHorizontal,
  RotateCcw,
  Search,
  Undo2,
  X,
} from 'lucide-react'
import { useEditorStore, type FileEntry, type ApiFileItem, type FileStatus } from '../stores/editorStore'
import { useSettingsStore } from '../stores/settingsStore'
import { PanelsControl } from './PanelsControl'
import { toast } from '../stores/toastStore'
import { API_BASE } from '../lib/api'
import { refuseWhileAiBusy } from '../lib/aiRunGuard'
import { countReview, diffHunks } from '../lib/diffReview'
import { prepareWorkspaceSwitch, detachOpenFile } from '../lib/workspaceSwitch'
import { refreshWorkspaceStatus, refreshDiffBase, normalizeMarkdownText, syncManifestFile } from '../lib/workspaceStatus'
import { formatManifestTooltip, isManifestPath } from '../lib/manifestValidator'
import { DeleteConfirmModal } from './DeleteConfirmModal'
import { CreateFileModal } from './CreateFileModal'

interface FolderNode {
  type: 'folder'
  name: string
  path: string
  children: TreeNode[]
}

interface FileNode {
  type: 'file'
  name: string
  path: string
  file: FileEntry
}

type TreeNode = FolderNode | FileNode

interface WorkspaceSearchFile {
  name: string
  path: string
  match_type: 'name' | 'content' | 'both'
  snippet: string | null
  line: number | null
  match_count: number
}

interface WorkspaceSearchFolder {
  name: string
  path: string
}

interface WorkspaceSearchResponse {
  query: string
  folders: WorkspaceSearchFolder[]
  files: WorkspaceSearchFile[]
}

const TREE_BASE_PADDING = 6
const TREE_GUIDE_OFFSET = 7
const TREE_GUIDE_LINE = 'bg-[var(--text-muted)]/70'
const TREE_HOVER_GAP = 2

const CHANGED_STATUSES: ReadonlySet<string> = new Set([
  'unstaged_modified',
  'staged',
  'staged_modified',
  'staged_renamed',
  'staged_renamed_modified',
  'staged_deleted',
  'unstaged_deleted',
])

function buildTree(files: FileEntry[]): TreeNode[] {
  const rootNodes: TreeNode[] = []

  const getOrCreateFolder = (nodes: TreeNode[], name: string, path: string): FolderNode => {
    let folder = nodes.find((n) => n.type === 'folder' && n.name === name) as FolderNode
    if (!folder) {
      folder = {
        type: 'folder',
        name,
        path,
        children: [],
      }
      nodes.push(folder)
    }
    return folder
  }

  files.forEach((file) => {
    if (file.path.startsWith('prompts/') || file.path.startsWith('.')) {
      return
    }

    const parts = file.path.split('/')
    if (parts.length === 1) {
      return // see rootFiles, we render separately outside the tree.
    }

    let currentLevel = rootNodes
    let currentPath = ''

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]
      currentPath = currentPath ? `${currentPath}/${part}` : part

      const folder = getOrCreateFolder(currentLevel, part, currentPath)
      currentLevel = folder.children
    }

    const fileName = parts[parts.length - 1]
    currentLevel.push({
      type: 'file',
      name: fileName,
      path: file.path,
      file,
    })
  })

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === 'folder' ? -1 : 1
      }
      return a.name.localeCompare(b.name)
    })
    nodes.forEach((node) => {
      if (node.type === 'folder') {
        sortNodes(node.children)
      }
    })
  }

  sortNodes(rootNodes)
  return rootNodes
}

function FileIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path d="M3 2.5A1.5 1.5 0 0 1 4.5 1h5.086a1 1 0 0 1 .707.293l2.914 2.914A1 1 0 0 1 13.5 5v8A1.5 1.5 0 0 1 12 14.5H4.5A1.5 1.5 0 0 1 3 13V2.5Z" fill="currentColor" fillOpacity=".15" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
      <path d="M9.5 1v3a1 1 0 0 0 1 1h3" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  )
}

function FolderClosedIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-6l-2-2H5a2 2 0 0 0-2 2Z" />
    </svg>
  )
}

function FolderOpenIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" d="m3.882 18.043l4.041-5.623a4 4 0 0 1 3.249-1.665h8.752M3.882 18.043a3.65 3.65 0 0 0 2.777 1.277h8.343a4 4 0 0 0 3.405-1.9l2.918-4.734a1.287 1.287 0 0 0-1.115-1.931h-.286M3.882 18.043A3.65 3.65 0 0 1 3 15.661V7.424A2.744 2.744 0 0 1 5.744 4.68h2.653c.607 0 1.189.24 1.618.67l.911.91a1.83 1.83 0 0 0 1.294.537l4.044-.001a3.66 3.66 0 0 1 3.66 3.66v.299" />
    </svg>
  )
}

// Tree guides: one straight vertical spine per level, running through every
// child down to the content bottom edge of the last child. Segments abut
// exactly (no overlaps) so the translucent line never double-draws.
function TreeGuides({ depth, guides, isLast }: { depth: number; guides: boolean[]; isLast: boolean }) {
  if (depth === 0) return null
  const spineX = (depth - 1) * 12 + TREE_BASE_PADDING + TREE_GUIDE_OFFSET
  return (
    <>
      {guides.slice(0, depth - 1).map((on, i) =>
        on ? (
          <span key={i} aria-hidden="true" className={`absolute top-0 bottom-0 w-px ${TREE_GUIDE_LINE}`} style={{ left: `${i * 12 + TREE_BASE_PADDING + TREE_GUIDE_OFFSET}px` }} />
        ) : null
      )}
      <span aria-hidden="true" className={`absolute top-0 w-px ${TREE_GUIDE_LINE} ${isLast ? 'bottom-2' : 'bottom-0'}`} style={{ left: `${spineX}px` }} />
    </>
  )
}

// Uniform context-menu item: icon + label, optional danger + tooltip.
function CtxItem({ icon, label, title, danger, onClick }: {
  icon: React.ReactNode
  label: string
  title?: string
  danger?: boolean
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={`w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] transition-colors cursor-pointer ${danger ? 'text-[var(--danger)] hover:bg-[var(--danger-bg)]' : 'text-[var(--text)] hover:bg-[var(--border-sidebar)]/40'}`}
    >
      <span className={`shrink-0 flex items-center ${danger ? '' : 'text-[var(--text-secondary)]'}`}>{icon}</span>
      <span className="font-sans font-medium truncate flex-1 text-left">{label}</span>
    </button>
  )
}

// Status indicators pair a distinct shape with a tooltip and an accessible
// label, so no status is communicated by color alone. Kept pure so the status
// semantics can be unit-tested without rendering the tree.
export type StatusIndicator = {
  shape: 'dot' | 'ring' | 'ring-dot' | 'diamond' | 'square'
  label: string
  short: string
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper kept beside the row that uses it
export function getStatusIndicator(status: FileStatus | string | undefined, isDeleted: boolean): StatusIndicator | null {
  if (isDeleted || status === 'staged_deleted' || status === 'unstaged_deleted') {
    return { shape: 'square', label: 'Deletion detected', short: 'Deleted' }
  }
  switch (status) {
    case 'unstaged_modified':
      return { shape: 'dot', label: 'Unstaged changes', short: 'Modified' }
    case 'staged':
      return { shape: 'ring', label: 'Staged changes', short: 'Staged' }
    case 'staged_modified':
      return { shape: 'ring-dot', label: 'Staged and unstaged changes', short: 'Staged + modified' }
    case 'staged_renamed':
    case 'staged_renamed_modified':
      return { shape: 'diamond', label: 'Rename detected', short: 'Renamed' }
    default:
      return null
  }
}

function StatusIndicatorBadge({ indicator }: { indicator: StatusIndicator }) {
  return (
    <span
      role="img"
      aria-label={indicator.label}
      data-tip={indicator.label}
      data-status-short={indicator.short}
      className="flex items-center justify-center w-3.5 h-3.5 shrink-0"
    >
      {indicator.shape === 'dot' && (
        <span aria-hidden="true" className="w-[7px] h-[7px] rounded-full bg-[var(--accent-brown)]" />
      )}
      {indicator.shape === 'ring' && (
        <span aria-hidden="true" className="w-[8px] h-[8px] rounded-full border-[1.5px] border-[var(--accent-green)]" />
      )}
      {indicator.shape === 'ring-dot' && (
        <span aria-hidden="true" className="relative w-[9px] h-[9px] rounded-full border-[1.5px] border-[var(--accent-green)]">
          <span className="absolute inset-[1.5px] rounded-full bg-[var(--accent-brown)]" />
        </span>
      )}
      {indicator.shape === 'diamond' && (
        <span aria-hidden="true" className="w-[7px] h-[7px] rounded-[1px] rotate-45 border-[1.5px] border-[var(--text-secondary)]" />
      )}
      {indicator.shape === 'square' && (
        <span aria-hidden="true" className="w-[8px] h-[8px] rounded-[1px] border-[1.5px] border-[var(--danger)]" />
      )}
    </span>
  )
}

type InlineRenameTarget = {
  path: string
  name: string
  kind: 'file' | 'folder'
}

type InlineRenameProps = {
  target: InlineRenameTarget | null
  value: string
  onChange: (value: string) => void
  onCommit: () => void
  onCancel: () => void
  onBlurCancel: () => void
  isRenaming: boolean
}

function InlineRenameInput({ rename, label }: { rename: InlineRenameProps; label: string }) {
  return (
    <input
      data-testid="inline-rename-input"
      autoFocus
      value={rename.value}
      disabled={rename.isRenaming}
      aria-label={label}
      title="Enter to save · Escape to cancel"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => rename.onChange(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          rename.onCommit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          rename.onCancel()
        }
      }}
      onBlur={rename.onBlurCancel}
      className="min-w-0 flex-1 h-5 px-1 rounded-[4px] bg-[var(--bg-input)] border border-[var(--accent-brown)] text-[11px] text-[var(--text-heading)] outline-none focus:ring-1 focus:ring-[var(--assist-focus-ring)] disabled:opacity-60"
    />
  )
}

async function syncAfterFileDelete(
  path: string,
  isActive: boolean,
  removeFile: (p: string) => void,
  setContent: (c: string) => void,
  setCurrentFilePath: (p: string | null) => void,
  setDiffBaseContent: (d: string | null) => void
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
          content: existing ? existing.content : '',
          originalContent: existing ? existing.originalContent : '',
          deleted: Boolean(f.deleted),
          tracked: f.tracked !== undefined ? Boolean(f.tracked) : true,
        }
      })
      setOpenedFiles([...mappedFiles, ...promptEntries])
      const remaining = files.find((f: ApiFileItem) => f.path === path)
      if (!remaining) {
        removeFile(path)
        const statusMap = { ...useEditorStore.getState().fileStatusMap }
        if (path in statusMap) {
          delete statusMap[path]
          useEditorStore.getState().setFileStatusMap(statusMap)
        }
        if (isActive) {
          setContent('')
          setCurrentFilePath(null)
          setDiffBaseContent(null)
        }
      }
      return
    }
  } catch {
    // fallback below
  }
  removeFile(path)
  if (isActive) {
    setContent('')
    setCurrentFilePath(null)
    setDiffBaseContent(null)
  }
}

export function FileSidebar({
  onSaveCurrentFile,
  filesPanelOpen,
  setFilesPanelOpen,
  aiPanelOpen,
  setAiPanelOpen,
  onStage,
  onUnstage,
  onStageAll,
  onToggleDiff,
  onOpenDiffForFile,
  onCloseDiffView,
  diffMode = false,
  diffBaseSource = null,
  diffBaseRef = null,
  onChangeDiffBase,
  onRestore,
  stageDisabled = true,
  unstageDisabled = true,
  restoreDisabled = true,
  stageLabel = 'Stage',
  isStaging = false,
  isUnstaging = false,
  isRestoring = false,
}: {
  onSaveCurrentFile?: () => Promise<boolean | void>
  filesPanelOpen?: boolean
  setFilesPanelOpen?: (open: boolean) => void
  aiPanelOpen?: boolean
  setAiPanelOpen?: (open: boolean) => void
  onStage?: () => void | Promise<void>
  onUnstage?: () => void | Promise<void>
  onStageAll?: () => void | Promise<void>
  onToggleDiff?: () => void | Promise<void>
  /** Called after a file is selected while diff mode is on. */
  onOpenDiffForFile?: (path: string) => void
  /** Called after a file is selected while diff mode is off (dismiss stale diff). */
  onCloseDiffView?: () => void
  diffMode?: boolean
  diffBaseSource?: 'head' | 'index' | 'branch' | null
  diffBaseRef?: string | null
  onChangeDiffBase?: (source: 'head' | 'index' | 'branch', ref?: string) => void
  onRestore?: () => void | Promise<void>
  stageDisabled?: boolean
  unstageDisabled?: boolean
  restoreDisabled?: boolean
  stageLabel?: string
  isStaging?: boolean
  isUnstaging?: boolean
  isRestoring?: boolean
}) {
  const workspaceDir = useEditorStore((s) => s.workspaceDir)
  const setWorkspaceDir = useEditorStore((s) => s.setWorkspaceDir)
  const openedFiles = useEditorStore((s) => s.openedFiles)
  const addFile = useEditorStore((s) => s.addFile)
  const setContent = useEditorStore((s) => s.setContent)
  const clearFiles = useEditorStore((s) => s.clearFiles)
  const isGitWorkspace = useEditorStore((s) => s.isGitWorkspace)
  const fileStatusMap = useEditorStore((s) => s.fileStatusMap)

  const { settings, setShowSettings, setSettingsTab, updateSettings } = useSettingsStore()

  const [loading, setLoading] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchResults, setSearchResults] = useState<WorkspaceSearchResponse | null>(null)
  const searchSeqRef = useRef(0)
  const linkedWorkspaceDir = settings?.linked_workspace_dir ?? null
  const [previousLinkedWorkspaceDir, setPreviousLinkedWorkspaceDir] = useState(linkedWorkspaceDir)
  if (previousLinkedWorkspaceDir !== linkedWorkspaceDir) {
    setPreviousLinkedWorkspaceDir(linkedWorkspaceDir)
    setLoading(true)
    setSearchQuery('')
    setSearchResults(null)
    setSearchLoading(false)
  }
  const containerRef = useRef<HTMLDivElement>(null)
  const initialLoadDone = useRef(false)

  const [showCreateMenu, setShowCreateMenu] = useState(false)
  const [showBaselineMenu, setShowBaselineMenu] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [showStageMenu, setShowStageMenu] = useState(false)
  const stageMenuRef = useRef<HTMLDivElement>(null)
  const createMenuRef = useRef<HTMLDivElement>(null)

  const [showSwitcher, setShowSwitcher] = useState(false)
  const [switcherPos, setSwitcherPos] = useState<{ left: number; top: number; minWidth: number } | null>(null)
  const switcherRef = useRef<HTMLDivElement>(null)
  const switcherMenuRef = useRef<HTMLDivElement>(null)

  const toggleSwitcher = useCallback(() => {
    setShowSwitcher((open) => {
      if (!open && switcherRef.current) {
        const rect = switcherRef.current.getBoundingClientRect()
        setSwitcherPos({
          left: Math.min(rect.left, window.innerWidth - 230),
          top: rect.bottom + 6,
          minWidth: Math.max(rect.width, 160),
        })
      }
      return !open
    })
  }, [])

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; folder: string | null; file: string | null } | null>(null)
  const ctxMenuRef = useRef<HTMLDivElement>(null)

  const [fileToDelete, setFileToDelete] = useState<string | null>(null)
  const [folderToDelete, setFolderToDelete] = useState<string | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const isCurrentFileDiffModified = useEditorStore((s) =>
    Boolean(
      fileToDelete &&
      s.currentFilePath === fileToDelete &&
      s.diffBaseContent !== null &&
      normalizeMarkdownText(s.content || '') !== normalizeMarkdownText(s.diffBaseContent || '')
    )
  )

  const [inlineRename, setInlineRename] = useState<InlineRenameTarget | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [isRenaming, setIsRenaming] = useState(false)
  const renameSelectionRef = useRef<{ from: number; to: number } | null>(null)
  const renameSettledRef = useRef(false)

  // null = modal closed; string = target folder path ('' for workspace root)
  const [createTargetFolder, setCreateTargetFolder] = useState<string | null>(null)
  const [isNewFolderModalOpen, setIsNewFolderModalOpen] = useState(false)
  const [isCreatingFolder, setIsCreatingFolder] = useState(false)
  const [isCreatingFile, setIsCreatingFile] = useState(false)

  const setCurrentFilePath = useEditorStore((s) => s.setCurrentFilePath)
  const updateFileContent = useEditorStore((s) => s.updateFileContent)
  const removeFile = useEditorStore((s) => s.removeFile)
  const setDiffBaseContent = useEditorStore((s) => s.setDiffBaseContent)
  const currentFilePath = useEditorStore((s) => s.currentFilePath)


  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set()
  )

  const toggleFolder = useCallback((path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(path)) {
        next.delete(path)
      } else {
        next.add(path)
      }
      return next
    })
  }, [])

  const hasAutoExpanded = useRef(false)

  // Auto-expand top-level folders once on initial load
  useEffect(() => {
    if (openedFiles.length === 0 || hasAutoExpanded.current) return
    hasAutoExpanded.current = true
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      openedFiles.forEach((file) => {
        const parts = file.path.split('/')
        if (parts.length > 1) {
          const topLevel = parts[0]
          if (topLevel !== 'prompts' && !topLevel.startsWith('.')) {
            next.add(topLevel)
          }
        }
      })
      return next
    })
  }, [openedFiles])

  // Diff mode narrows the tree to files that differ from their baseline.
  const sidebarFiles = useMemo(() => {
    if (!diffMode) return openedFiles
    return openedFiles.filter((f) => CHANGED_STATUSES.has(fileStatusMap[f.path] ?? ''))
  }, [diffMode, openedFiles, fileStatusMap])
  // Per-file +N/−M for diff-mode rows, computed against the same baseline
  // the diff pane defaults to (staged, falling back to HEAD when equal).
  const [diffCounts, setDiffCounts] = useState<Record<string, { added: number; removed: number }>>({})
  useEffect(() => {
    if (!diffMode) return
    let active = true
    const paths = openedFiles
      .filter((f) => CHANGED_STATUSES.has(fileStatusMap[f.path] ?? ''))
      .map((f) => f.path)
    const fetchCounts = async (p: string) => {
      try {
        const fileRes = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(p)}`, {
          signal: AbortSignal.timeout(8000),
        })
        if (!fileRes.ok) return null
        const { content } = await fileRes.json()
        const getBase = async (src: 'index' | 'head'): Promise<string | null> => {
          const r = await fetch(
            `${API_BASE}/api/workspace/diff-base?path=${encodeURIComponent(p)}&source=${src}`,
            { signal: AbortSignal.timeout(8000) }
          )
          if (!r.ok) return null
          const d = await r.json()
          return d.has_base && d.base_content != null ? (d.base_content as string) : null
        }
        let base = await getBase('index')
        const indexEqualsContent = base !== null
          && normalizeMarkdownText(base) === normalizeMarkdownText(content ?? '')
        if (base === null || indexEqualsContent) {
          const headBase = await getBase('head')
          if (headBase !== null) {
            base = headBase
          } else {
            // No committed version (new file): count against empty so a
            // staged new file reads as all additions, not +0 −0.
            base = ''
          }
        }
        if (typeof content !== 'string') return null
        const c = countReview(diffHunks(base, content), {})
        return { added: c.added, removed: c.removed }
      } catch {
        return null
      }
    }
    void (async () => {
      const entries = await Promise.all(
        paths.map(async (p) => [p, await fetchCounts(p)] as const)
      )
      if (!active) return
      setDiffCounts(() => {
        const next: Record<string, { added: number; removed: number }> = {}
        for (const [p, c] of entries) if (c) next[p] = c
        return next
      })
    })()
    return () => { active = false }
  }, [diffMode, openedFiles, fileStatusMap])

  const treeNodes = useMemo(() => {
    return buildTree(sidebarFiles)
  }, [sidebarFiles])

  // Workspace search: debounced backend scan over folder names, file paths,
  // and markdown content. The sequence guard drops stale responses.
  useEffect(() => {
    const q = searchQuery.trim()
    const seq = ++searchSeqRef.current
    if (!q) return
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/workspace/search?q=${encodeURIComponent(q)}`, {
          signal: AbortSignal.timeout(10000),
        })
        if (!res.ok) throw new Error()
        const data = (await res.json()) as WorkspaceSearchResponse
        if (searchSeqRef.current === seq) setSearchResults(data)
      } catch {
        if (searchSeqRef.current === seq) setSearchResults({ query: q, folders: [], files: [] })
      } finally {
        if (searchSeqRef.current === seq) setSearchLoading(false)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [searchQuery, linkedWorkspaceDir])

  // Branch list for the diff-baseline pill (local + remote-tracking).
  useEffect(() => {
    if (!diffMode || !isGitWorkspace) return
    let active = true
    fetch(`${API_BASE}/api/workspace/branches`, { signal: AbortSignal.timeout(8000) })
      .then((res) => (res.ok ? res.json() : { branches: [] }))
      .then((data) => {
        if (active) setBranches(Array.isArray(data.branches) ? data.branches : [])
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [diffMode, isGitWorkspace])

  // Close dropdowns on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (createMenuRef.current && !createMenuRef.current.contains(e.target as Node)) {
        setShowCreateMenu(false)
      }
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        if (!switcherMenuRef.current || !switcherMenuRef.current.contains(e.target as Node)) {
          setShowSwitcher(false)
        }
      }
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null)
      }
      if (stageMenuRef.current && !stageMenuRef.current.contains(e.target as Node)) {
        setShowStageMenu(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCreateMenu(false)
        setShowSwitcher(false)
        setCtxMenu(null)
        setShowStageMenu(false)
      }
    }
    // Portaled menus are position snapshots — dismiss on scroll/resize.
    const handleViewportChange = () => {
      setShowCreateMenu(false)
      setShowSwitcher(false)
      setCtxMenu(null)
    }
    if (showCreateMenu || showSwitcher || ctxMenu || showStageMenu) {
      document.addEventListener('mousedown', handleClickOutside)
      document.addEventListener('keydown', handleKeyDown)
      document.addEventListener('scroll', handleViewportChange, true)
      window.addEventListener('resize', handleViewportChange)
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('scroll', handleViewportChange, true)
      window.removeEventListener('resize', handleViewportChange)
    }
  }, [showCreateMenu, showSwitcher, ctxMenu, showStageMenu])

  // Auto-fetch from backend whenever linked workspace directory changes
  useEffect(() => {
    let active = true
    clearFiles()
    initialLoadDone.current = true
    hasAutoExpanded.current = false

    const fetchWorkspaceFiles = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/workspace/files`, {
          signal: AbortSignal.timeout(10000),
        })
        if (!res.ok) throw new Error()
        const files: ApiFileItem[] = await res.json()
        if (!active) return
        setWorkspaceDir(settings?.linked_workspace_dir ? 'custom' : 'sample')
        for (const file of files) {
          addFile({
            name: file.name,
            path: file.path,
            content: '',
            originalContent: '',
            deleted: Boolean(file.deleted),
            tracked: file.tracked !== undefined ? Boolean(file.tracked) : true,
          })
        }
        refreshWorkspaceStatus(true)
      } catch {
        // skip
      }
    }

    fetchWorkspaceFiles()
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [settings?.linked_workspace_dir, clearFiles, addFile, setWorkspaceDir])

  const handleFileClick = useCallback(async (path: string) => {
    const store = useEditorStore.getState()
    // Clicking the open file is not a switch: keep its text and any AI preview.
    if (path === store.currentFilePath) return
    if (refuseWhileAiBusy()) return
    if (store.aiPendingEdit && store.currentFilePath) {
      store.editor?.commands.clearAiHighlight()
      // Put back the pre-AI text only if the preview belongs to this file; a preview
      // from another file would otherwise be saved into this one.
      if (store.aiPendingEdit.filePath === store.currentFilePath) {
        store.setContent(store.aiPendingEdit.previousContent)
      }
      store.setAiPendingEdit(null)
    }

    // Read fresh state: the preview revert above replaced `content`.
    const live = useEditorStore.getState()
    if (onSaveCurrentFile && live.currentFilePath) {
      const activeFile = live.openedFiles.find((f) => f.path === live.currentFilePath)
      const currentStatus = live.fileStatusMap[live.currentFilePath]
      const isDeleted = activeFile?.deleted || currentStatus === 'staged_deleted' || currentStatus === 'unstaged_deleted'
      if (activeFile && !isDeleted) {
        const normContent = normalizeMarkdownText(live.content || '')
        const normOriginal = normalizeMarkdownText(activeFile.originalContent || '')
        if (normContent !== normOriginal && (await onSaveCurrentFile()) === false) {
          // Switching now would leave the unsaved text only in a background cache.
          toast.error(`Could not save "${activeFile.name}". Staying on it so your edits are not lost.`)
          return
        }
      }
    }
    const updatedStore = useEditorStore.getState()
    const { currentFilePath, content } = updatedStore
    if (currentFilePath) {
      updateFileContent(currentFilePath, content)
    }
    
    let file = useEditorStore.getState().openedFiles.find((f) => f.path === path)
    if (file) {
      const isManifest = isManifestPath(path)
      // Lazy load content if it hasn't been fetched yet, or always re-fetch if it's a manifest file
      if ((!file.content && !file.originalContent) || isManifest) {
        try {
          const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(path)}`, {
            signal: AbortSignal.timeout(10000),
          })
          if (res.ok) {
            const data = await res.json()
            useEditorStore.getState().loadFileContent(path, data.content)
            file = { ...file, content: data.content, originalContent: data.content }
          }
        } catch (err) {
          console.error("Failed to fetch file content", err)
          toast.error(`Could not open "${path}" — showing last known content.`)
        }
      }

      useEditorStore.setState({
        content: file.content || '',
        currentFilePath: path,
        diffBaseContent: null,
        hasCommittedVersion: false,
        aiPendingEdit: null,
      })
      refreshWorkspaceStatus(true)
    }
  }, [updateFileContent, onSaveCurrentFile])

  // In diff mode a click both opens the file and shows its diff; otherwise a
  // normal selection dismisses any open diff view.
  const handleSelectFile = useCallback(async (path: string) => {
    await handleFileClick(path)
    if (diffMode) onOpenDiffForFile?.(path)
    else onCloseDiffView?.()
  }, [handleFileClick, diffMode, onOpenDiffForFile, onCloseDiffView])

  const handleCreateFile = useCallback((folder: string) => {
    setCreateTargetFolder(folder)
  }, [])

  const handleConfirmCreateFile = useCallback(async (rawName: string) => {
    if (refuseWhileAiBusy()) return
    const folder = createTargetFolder
    if (folder === null) return
    const trimmed = rawName.trim()
    if (!trimmed) return

    if (onSaveCurrentFile) {
      await onSaveCurrentFile()
    }

    setIsCreatingFile(true)
    try {
      const res = await fetch(`${API_BASE}/api/workspace/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, name: trimmed, content: '' }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to create file: ${err.detail || res.statusText}`)
        return
      }
      const data = await res.json()
      addFile({
        name: data.name,
        path: data.path,
        content: data.content,
        originalContent: data.content,
        tracked: false,
      })
      setContent(data.content)
      setCurrentFilePath(data.path)
      refreshWorkspaceStatus(true)
      setCreateTargetFolder(null)
    } catch (err) {
      toast.error(`Failed to create file: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsCreatingFile(false)
    }
  }, [createTargetFolder, addFile, setContent, setCurrentFilePath, onSaveCurrentFile])

  const [createFolderParent, setCreateFolderParent] = useState<string | null>(null)

  const handleCreateFolder = useCallback((parent?: string | null) => {
    setCreateFolderParent(parent || null)
    setIsNewFolderModalOpen(true)
  }, [])

  const handleConfirmCreateFolder = useCallback(async (rawName: string) => {
    const slug = rawName.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')
    if (!slug) return
    const folder = createFolderParent ? `${createFolderParent}/${slug}` : slug
    setIsCreatingFolder(true)
    const defaultManifestName = `${slug.toUpperCase()}.md`
    try {
      const res = await fetch(`${API_BASE}/api/workspace/files`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, name: defaultManifestName, content: '' }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to create folder: ${err.detail || res.statusText}`)
        return
      }
      const data = await res.json()
      addFile({ name: data.name, path: data.path, content: data.content, originalContent: data.content })
      refreshWorkspaceStatus(true)
      setIsNewFolderModalOpen(false)
      setCreateFolderParent(null)
    } catch (err) {
      toast.error(`Failed to create folder: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsCreatingFolder(false)
    }
  }, [addFile, createFolderParent])


  const handleDeleteFile = useCallback((path: string) => {
    setFileToDelete(path)
  }, [])

  const handleConfirmDelete = useCallback(async () => {
    if (refuseWhileAiBusy()) return
    if (!fileToDelete) return
    const path = fileToDelete
    const isActive = currentFilePath === path
    setIsDeleting(true)

    try {
      const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(path)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to delete file: ${err.detail || res.statusText}`)
        return
      }
      await syncAfterFileDelete(path, isActive, removeFile, setContent, setCurrentFilePath, setDiffBaseContent)
      const folder = path.includes('/') ? path.split('/')[0] : ''
      if (folder) {
        await syncManifestFile(folder)
      }
      refreshWorkspaceStatus(true)
      setFileToDelete(null)
    } catch (err) {
      toast.error(`Failed to delete file: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsDeleting(false)
    }
  }, [fileToDelete, currentFilePath, removeFile, setContent, setCurrentFilePath, setDiffBaseContent])

  // Inline rename must not cost the writer their place in the manuscript:
  // capture the current caret before the input takes focus, then put it back.
  const captureEditorSelection = useCallback(() => {
    const store = useEditorStore.getState()
    const selection = store.editor?.state.selection
    if (selection) {
      renameSelectionRef.current = { from: selection.from, to: selection.to }
    } else if (store.selectionRange) {
      renameSelectionRef.current = { ...store.selectionRange }
    } else if (store.anchorPosition) {
      renameSelectionRef.current = { from: store.anchorPosition, to: store.anchorPosition }
    } else {
      renameSelectionRef.current = null
    }
  }, [])

  const restoreEditorSelection = useCallback((focusEditor: boolean) => {
    const range = renameSelectionRef.current
    if (!range) return
    const editor = useEditorStore.getState().editor
    if (!editor || editor.isDestroyed) return
    const max = editor.state.doc.content.size
    const from = Math.max(0, Math.min(range.from, max))
    const to = Math.max(from, Math.min(range.to, max))
    if (focusEditor) {
      editor.chain().focus().setTextSelection({ from, to }).run()
    } else {
      editor.commands.setTextSelection({ from, to })
    }
  }, [])

  const startInlineRename = useCallback((target: InlineRenameTarget) => {
    if (refuseWhileAiBusy()) return
    captureEditorSelection()
    renameSettledRef.current = false
    setRenameValue(target.name)
    setInlineRename(target)
  }, [captureEditorSelection])

  const cancelInlineRename = useCallback((focusEditor = true) => {
    if (renameSettledRef.current) return
    renameSettledRef.current = true
    setInlineRename(null)
    setRenameValue('')
    // A blur means the user moved on; restore the caret without stealing focus.
    restoreEditorSelection(focusEditor)
  }, [restoreEditorSelection])

  const handleRenameFile = useCallback((path: string) => {
    const entry = useEditorStore.getState().openedFiles.find((f) => f.path === path)
    startInlineRename({ path, name: entry?.name ?? path.split('/').pop() ?? path, kind: 'file' })
  }, [startInlineRename])

  const handleRenameFolder = useCallback((folder: string) => {
    startInlineRename({ path: folder, name: folder.split('/').pop() ?? folder, kind: 'folder' })
  }, [startInlineRename])

  const handleConfirmRename = useCallback(async (newName: string, path: string): Promise<boolean> => {
    if (refuseWhileAiBusy()) return false

    if (useEditorStore.getState().currentFilePath === path && onSaveCurrentFile) {
      await onSaveCurrentFile()
    }

    setIsRenaming(true)

    try {
      const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(path)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newName }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to rename: ${err.detail || res.statusText}`)
        return false
      }
      const data = await res.json()
      const store = useEditorStore.getState()
      const existing = store.openedFiles.find((f) => f.path === path)
      if (existing) {
        store.setOpenedFiles(
          store.openedFiles.map((f) =>
            f.path === path
              ? {
                  ...f,
                  name: data.name,
                  path: data.path,
                  tracked: data.tracked !== undefined ? Boolean(data.tracked) : f.tracked,
                }
              : f
          )
        )
        const nextStatusMap = { ...store.fileStatusMap }
        if (path in nextStatusMap) {
          delete nextStatusMap[path]
          store.setFileStatusMap(nextStatusMap)
        }
        if (store.currentFilePath === path) {
          setCurrentFilePath(data.path)
        }
      }
      const folder = path.includes('/') ? path.split('/')[0] : ''
      if (folder) {
        await syncManifestFile(folder)
      }
      refreshWorkspaceStatus(true)
      return true
    } catch (err) {
      toast.error(`Failed to rename: ${err instanceof Error ? err.message : 'Unknown error'}`)
      return false
    } finally {
      setIsRenaming(false)
    }
  }, [setCurrentFilePath, onSaveCurrentFile])

  const handleConfirmFolderRename = useCallback(async (folder: string, trimmed: string): Promise<boolean> => {
    if (refuseWhileAiBusy()) return false

    try {
      const res = await fetch(`${API_BASE}/api/workspace/folders/${encodeURIComponent(folder)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmed })
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to rename: ${err.detail || res.statusText}`)
        return false
      }
      const data = await res.json()
      const newPrefix: string = data.path
      const store = useEditorStore.getState()
      const affected = store.openedFiles.filter(
        (f) => f.path === folder || f.path.startsWith(`${folder}/`)
      )
      for (const f of affected) {
        removeFile(f.path)
        addFile({ ...f, path: `${newPrefix}${f.path.slice(folder.length)}` })
      }
      if (store.currentFilePath && (
        store.currentFilePath === folder ||
        store.currentFilePath.startsWith(`${folder}/`)
      )) {
        setCurrentFilePath(`${newPrefix}${store.currentFilePath.slice(folder.length)}`)
      }
      setExpandedFolders((prev) => {
        const next = new Set(prev)
        if (next.has(folder)) {
          next.delete(folder)
          next.add(newPrefix)
        }
        return next
      })
      return true
    } catch (err) {
      toast.error(`Failed to rename: ${err instanceof Error ? err.message : 'Unknown error'}`)
      return false
    }
  }, [removeFile, addFile, setCurrentFilePath])

  const commitInlineRename = useCallback(async () => {
    if (!inlineRename || renameSettledRef.current) return
    const target = inlineRename
    const trimmed = renameValue.trim()
    if (!trimmed || trimmed === target.name) {
      cancelInlineRename()
      return
    }
    renameSettledRef.current = true
    const ok = target.kind === 'file'
      ? await handleConfirmRename(trimmed, target.path)
      : await handleConfirmFolderRename(target.path, trimmed)
    setInlineRename(null)
    setRenameValue('')
    restoreEditorSelection(true)
    renameSelectionRef.current = null
    if (!ok) renameSettledRef.current = false
  }, [inlineRename, renameValue, cancelInlineRename, handleConfirmRename, handleConfirmFolderRename, restoreEditorSelection])

  const inlineRenameProps: InlineRenameProps = {
    target: inlineRename,
    value: renameValue,
    onChange: setRenameValue,
    onCommit: () => { void commitInlineRename() },
    onCancel: () => cancelInlineRename(),
    onBlurCancel: () => cancelInlineRename(false),
    isRenaming,
  }

  const handleDeleteFolder = useCallback((folder: string) => {
    if (refuseWhileAiBusy()) return
    setFolderToDelete(folder)
  }, [])

  const handleConfirmDeleteFolder = useCallback(async () => {
    if (refuseWhileAiBusy()) return
    if (!folderToDelete) return
    const folder = folderToDelete
    const store = useEditorStore.getState()
    const inside = store.openedFiles.filter(
      (f) => f.path === folder || f.path.startsWith(`${folder}/`)
    )
    setIsDeleting(true)
    try {
      const res = await fetch(`${API_BASE}/api/workspace/folders/${encodeURIComponent(folder)}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        toast.error(`Failed to delete folder: ${err.detail || res.statusText}`)
        return
      }
      for (const f of inside) {
        removeFile(f.path)
      }
      const current = useEditorStore.getState().currentFilePath
      if (current && (current === folder || current.startsWith(`${folder}/`))) {
        setContent('')
        setCurrentFilePath(null)
        setDiffBaseContent(null)
      }
      setFolderToDelete(null)
      refreshWorkspaceStatus(true)
    } catch (err) {
      toast.error(`Failed to delete folder: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsDeleting(false)
    }
  }, [folderToDelete, removeFile, setContent, setCurrentFilePath, setDiffBaseContent])

  const rootFiles = sidebarFiles.filter((f) => !f.path.includes('/'))
  const currentStatus = currentFilePath ? fileStatusMap[currentFilePath] : undefined
  const isStaged = ['staged', 'staged_modified', 'staged_renamed', 'staged_renamed_modified', 'staged_deleted'].includes(currentStatus ?? '')
  // The footer toggle shows the NEXT action: while unstaged edits remain
  // (incl. edits made after staging), offer Stage; Unstage only appears once
  // the staged content is clean (nothing left to stage).
  const showUnstage = isStaged && stageDisabled

  const [showCommitModal, setShowCommitModal] = useState(false)
  const [commitMessage, setCommitMessage] = useState('')
  const [commitScope, setCommitScope] = useState<'file' | 'all'>('file')
  const [isCommitting, setIsCommitting] = useState(false)
  const commitButtonRef = useRef<HTMLButtonElement>(null)
  const [commitPopupPos, setCommitPopupPos] = useState<{ left: number; bottom: number; width: number } | null>(null)

  const openCommitPopup = useCallback(() => {
    const rect = commitButtonRef.current?.getBoundingClientRect()
    if (rect) {
      const width = Math.min(340, window.innerWidth - 16)
      setCommitPopupPos({
        left: Math.min(Math.max(8, rect.left), window.innerWidth - width - 8),
        bottom: window.innerHeight - rect.top + 8,
        width,
      })
    }
    const st = useEditorStore.getState()
    const curStatus = st.currentFilePath ? st.fileStatusMap[st.currentFilePath] : undefined
    setCommitScope(curStatus && curStatus !== 'clean' ? 'file' : 'all')
    setShowCommitModal(true)
  }, [setCommitPopupPos, setShowCommitModal, setCommitScope])
  const canCommit = Boolean(currentFilePath) && currentStatus !== undefined && currentStatus !== 'clean'
  const anyChanges = Object.values(fileStatusMap).some((s) => s !== 'clean')

  const handleConfirmCommit = useCallback(async () => {
    const path = currentFilePath
    if (!path || isCommitting) return
    const fileName = path.split('/').pop() || path
    const message = commitMessage.trim() || (commitScope === 'all' ? 'Update workspace' : `Update ${fileName}`)
    if (refuseWhileAiBusy()) return
    setIsCommitting(true)
    try {
      if (onSaveCurrentFile) {
        const saveResult = await onSaveCurrentFile()
        if (saveResult === false) {
          toast.error('Could not save the file — commit cancelled.')
          return
        }
      }
      const res = commitScope === 'all'
        ? await fetch(`${API_BASE}/api/workspace/commit-all`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ message }),
            signal: AbortSignal.timeout(15000),
          })
        : await fetch(`${API_BASE}/api/workspace/commit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path, message }),
            signal: AbortSignal.timeout(15000),
          })
      if (!res.ok) {
        const err = await res.json().catch(() => null)
        toast.error(`Failed to commit: ${err?.detail || res.statusText}`)
        return
      }
      const data = await res.json().catch(() => ({}))
      toast.success(
        commitScope === 'all'
          ? (data.commit ? `Committed all changes · ${data.commit}` : 'Committed all changes')
          : (data.commit ? `Committed ${fileName} · ${data.commit}` : `Committed ${fileName}`)
      )
      const store = useEditorStore.getState()
      store.setOpenedFiles(
        store.openedFiles.map((f) => (f.path === path ? { ...f, tracked: true } : f))
      )
      setShowCommitModal(false)
      setCommitMessage('')
      await refreshDiffBase(path)
      refreshWorkspaceStatus(true)
    } catch (err) {
      toast.error(`Network error while committing: ${err instanceof Error ? err.message : 'Unknown error'}`)
    } finally {
      setIsCommitting(false)
    }
  }, [currentFilePath, commitMessage, commitScope, isCommitting, onSaveCurrentFile, setShowCommitModal, setCommitMessage])

  const profiles = settings?.workspace_profiles || []
  const activeName = (() => {
    const linked = settings?.linked_workspace_dir
    if (!linked) return 'sample-workspace'
    const match = profiles.find((p) => p.path === linked)
    if (match) return match.name
    const base = linked.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    return base || linked
  })()

  const handleSwitchWorkspace = useCallback(async (path: string | null) => {
    setShowSwitcher(false)
    // Save (and stop on failure) before the backend switches: a save landing after
    // the switch would resolve the open file's path inside the new workspace.
    if (!(await prepareWorkspaceSwitch())) return
    detachOpenFile()
    try {
      await updateSettings({ linked_workspace_dir: path })
      toast.success(path ? 'Workspace switched.' : 'Reset to default fallback workspace.')
    } catch {
      toast.error('Could not switch workspace.')
    }
  }, [updateSettings])

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    const folderEl = target.closest?.('[data-folderpath]')
    const fileEl = target.closest?.('[data-filepath]')
    const file = fileEl ? (fileEl as HTMLElement).dataset.filepath || null : null
    const folder = folderEl ? (folderEl as HTMLElement).dataset.folderpath || null : null
    // Blank space has no contextual actions — root creation lives in the
    // header. Let the native menu show rather than a redundant popup.
    if (!file && !folder) return
    e.preventDefault()
    // Select first so the active highlight marks the menu's target —
    // same save-then-load path as left-click, no divergent behavior.
    if (file) {
      const fileEntry = useEditorStore.getState().openedFiles.find((f) => f.path === file)
      const st = useEditorStore.getState().fileStatusMap[file]
      const isDel = Boolean(fileEntry?.deleted) || st === 'staged_deleted' || st === 'unstaged_deleted'
      if (isDel) return
      void handleFileClick(file)
    }
    setCtxMenu({
      x: Math.min(e.clientX, window.innerWidth - 180),
      y: Math.min(e.clientY, window.innerHeight - 140),
      folder,
      file,
    })
  }, [handleFileClick])

  // Open the same context menu from a row's hover "…" button,
  // anchored to the button instead of the cursor.
  const openRowMenu = useCallback((e: React.MouseEvent, target: { folder: string } | { file: string }) => {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const file = 'file' in target ? target.file : null
    if (file) {
      const fileEntry = useEditorStore.getState().openedFiles.find((f) => f.path === file)
      const st = useEditorStore.getState().fileStatusMap[file]
      const isDel = Boolean(fileEntry?.deleted) || st === 'staged_deleted' || st === 'unstaged_deleted'
      if (isDel) return
      void handleFileClick(file)
    }
    setCtxMenu({
      x: Math.min(rect.left, window.innerWidth - 180),
      y: Math.min(rect.bottom + 4, window.innerHeight - 160),
      folder: 'folder' in target ? target.folder : null,
      file,
    })
  }, [handleFileClick])

  return (
    <div
      ref={containerRef}
      onContextMenu={handleContextMenu}
      className="flex flex-col gap-3 w-full h-full overflow-y-auto select-none"
    >
      {/* Workspace switcher + layout row */}
      <div className="flex items-center gap-1.5 pb-2.5 shrink-0 select-none animate-fade-in">
        <div className="relative flex-1 min-w-0" ref={switcherRef}>
          <button
            onClick={toggleSwitcher}
            className={`flex items-center gap-1.5 min-w-0 max-w-full px-1.5 py-1 rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60 transition-all cursor-pointer active:scale-[0.98] ${showSwitcher ? 'bg-[var(--border-sidebar)]/60 text-[var(--text-heading)]' : ''}`}
          >
            <span className="truncate font-sans font-medium text-[12px]">{activeName}</span>
            <ChevronDown className="w-3 h-3 shrink-0" strokeWidth={2} />
          </button>
          {showSwitcher && switcherPos && createPortal(
            <div
              ref={switcherMenuRef}
              style={{ left: `${switcherPos.left}px`, top: `${switcherPos.top}px`, minWidth: `${switcherPos.minWidth}px` }}
              className="fixed z-50 w-52 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5 max-h-64 overflow-y-auto">
              <button
                onClick={() => handleSwitchWorkspace(null)}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
              >
                <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">sample-workspace</span>
                {!settings?.linked_workspace_dir && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
              </button>
              {profiles.map((p) => {
                const isActive = settings?.linked_workspace_dir === p.path
                return (
                  <button
                    key={p.id}
                    onClick={() => isActive || handleSwitchWorkspace(p.path)}
                    title={p.path}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                  >
                    <span className="flex-1 min-w-0 text-left font-sans font-medium text-[11px] text-[var(--text)] truncate">{p.name}</span>
                    {isActive && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
                  </button>
                )
              })}
              <div className="h-px bg-[var(--border-sidebar)]/60 my-0.5" />
              <button
                onClick={() => {
                  setShowSwitcher(false)
                  setSettingsTab('workspaces')
                  setShowSettings(true)
                }}
                className="w-full flex items-center px-2.5 py-1.5 rounded-[8px] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
              >
                <span className="font-sans font-medium">Manage workspaces</span>
              </button>
            </div>,
            document.body
          )}
        </div>
        {workspaceDir && (
          <div className="flex items-center gap-1.5 shrink-0">
            <div className={`relative shrink-0 ${diffMode ? 'hidden' : ''}`} ref={createMenuRef}>
              <button
                onClick={() => setShowCreateMenu((open) => !open)}
                aria-label="New file or folder"
                aria-expanded={showCreateMenu}
                className={`flex items-center justify-center w-7 h-7 shrink-0 rounded-[6px] transition-all cursor-pointer active:scale-[0.95] ${showCreateMenu
                  ? 'bg-[var(--border-sidebar)]/60 text-[var(--text-heading)]'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60'
                  }`}
                data-tip="New file or folder"
              >
                <Plus className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
              {showCreateMenu && (
                <div className="absolute right-0 top-full mt-1.5 z-50 w-36 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5">
                  <button
                    onClick={() => {
                      setShowCreateMenu(false)
                      handleCreateFile('')
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] text-[var(--text)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                    title="New file in workspace root"
                  >
                    <FilePlus className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.75} />
                    <span className="font-sans font-medium">New file</span>
                  </button>
                  <button
                    onClick={() => {
                      setShowCreateMenu(false)
                      handleCreateFolder(null)
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] text-[var(--text)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                    title="New folder in workspace root"
                  >
                    <FolderPlus className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" strokeWidth={1.75} />
                    <span className="font-sans font-medium">New folder</span>
                  </button>
                </div>
              )}
            </div>
            {/* Diff toggle: git-only. Non-git workspaces use shadow snapshots
                for restore, but there is no diff mode without a real baseline.
                Baseline selection lives in the pill under the search row
                (diff mode only) — no button pops in beside this. */}
            {isGitWorkspace && (
              <button
                data-testid="diff-toggle"
                onClick={() => {
                  setShowBaselineMenu(false)
                  void onToggleDiff?.()
                }}
                aria-label="Toggle diff mode"
                aria-pressed={diffMode}
                data-tip="Toggle diff mode"
                className={`flex items-center justify-center w-7 h-7 shrink-0 rounded-[6px] transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
                  diffMode
                    ? 'bg-[var(--border-sidebar)]/60 text-[var(--text-heading)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60'
                  }`}
              >
                <FileDiff className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
            )}
            <PanelsControl
              variant="sidebar"
              filesOpen={Boolean(filesPanelOpen)}
              aiOpen={Boolean(aiPanelOpen)}
              onToggleFiles={() => setFilesPanelOpen?.(!filesPanelOpen)}
              onToggleAi={setAiPanelOpen ? () => setAiPanelOpen(!aiPanelOpen) : undefined}
            />
          </div>
        )}
      </div>

      {/* Workspace search: one line under the header; the right-hand icon
          becomes a spinner while a search is running. In diff mode the same
          line carries the baseline dropdown (active baseline as its label) —
          no extra row and no header button popping in. */}
      {workspaceDir && (
        <div className="flex items-center gap-2 shrink-0 -mt-1.5">
          <div className="relative flex-1 min-w-0">
            <input
              data-testid="workspace-search"
              value={searchQuery}
              onChange={(e) => {
                const value = e.target.value
                setSearchQuery(value)
                if (!value.trim()) {
                  setSearchResults(null)
                  setSearchLoading(false)
                } else {
                  setSearchLoading(true)
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setSearchQuery('')
                  setSearchResults(null)
                  setSearchLoading(false)
                }
              }}
              placeholder="Search files and content…"
              aria-label="Search workspace"
              className="w-full h-7 rounded-[14px] bg-[var(--border-sidebar)]/40 border border-transparent pl-3 pr-8 text-[11px] font-sans text-[var(--text)] placeholder:text-[var(--text-secondary)] outline-none focus:border-[var(--border-sidebar)] focus:bg-[var(--border-sidebar)]/60 transition-colors"
            />
            <span className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-secondary)] pointer-events-none" aria-hidden="true">
              {searchLoading ? (
                <Loader className="w-3.5 h-3.5 animate-spin" strokeWidth={2} />
              ) : (
                <Search className="w-3.5 h-3.5" strokeWidth={1.75} />
              )}
            </span>
          </div>
          {diffMode && isGitWorkspace && diffBaseSource && (
            <div className="relative flex items-center shrink-0">
              <button
                aria-haspopup="menu"
                aria-expanded={showBaselineMenu}
                aria-label="Diff baseline"
                onClick={() => setShowBaselineMenu((open) => !open)}
                className="flex items-center gap-1 h-7 px-2 rounded-full bg-[var(--border-sidebar)]/50 text-[10px] font-medium text-[var(--text)] hover:bg-[var(--border-sidebar)]/70 transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)]"
              >
                <span className="max-w-[110px] truncate">
                  {diffBaseSource === 'branch' && diffBaseRef ? diffBaseRef : diffBaseSource === 'head' ? 'HEAD' : 'Staged'}
                </span>
                <ChevronDown className={`w-3 h-3 shrink-0 text-[var(--text-secondary)] transition-transform duration-150 ${showBaselineMenu ? 'rotate-180' : ''}`} strokeWidth={1.75} />
              </button>
              {showBaselineMenu && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowBaselineMenu(false)} />
                  <div className="absolute right-0 top-full mt-1.5 z-50 w-44 max-h-56 overflow-y-auto bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5" role="menu" aria-label="Diff baseline">
                    {([['head', 'HEAD'], ['index', 'Staged']] as const).map(([src, label]) => (
                      <button
                        key={src}
                        role="menuitemradio"
                        aria-checked={diffBaseSource === src}
                        onClick={() => {
                          onChangeDiffBase?.(src)
                          setShowBaselineMenu(false)
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] text-left text-[var(--text)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                      >
                        <span className="flex-1 min-w-0 truncate">{label}</span>
                        {diffBaseSource === src && <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />}
                      </button>
                    ))}
                    {branches.length > 0 && (
                      <>
                        <div className="h-px bg-[var(--border-sidebar)]/60 my-0.5" />
                        {branches.map((branch) => (
                          <button
                            key={branch}
                            role="menuitemradio"
                            aria-checked={diffBaseSource === 'branch' && diffBaseRef === branch}
                            onClick={() => {
                              onChangeDiffBase?.('branch', branch)
                              setShowBaselineMenu(false)
                            }}
                            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] text-left text-[var(--text)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                          >
                            <span className="flex-1 min-w-0 truncate">{branch}</span>
                            {diffBaseSource === 'branch' && diffBaseRef === branch && (
                              <Check size={13} className="shrink-0 text-[var(--accent-brown)]" />
                            )}
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Loading state */}
      {loading && (
        <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--text-secondary)]">
          <Loader className="w-4 h-4 animate-spin" strokeWidth={2} />
          <span>Loading files...</span>
        </div>
      )}

      {/* Empty state — only when there's truly no workspace at all */}
      {!loading && !workspaceDir && (
        <div className="flex flex-col items-center justify-center py-8 text-center select-none flex-1">
          <FileText className="w-8 h-8 text-[var(--text-muted)] mb-3" strokeWidth={1} />
          <p className="text-[11px] text-[var(--text-secondary)] font-medium">No folder opened</p>
          <p className="text-[10px] text-[var(--text-muted)] mt-1 max-w-[180px]">
            Open a folder to browse and tag reference files
          </p>
        </div>
      )}

      {/* Search results replace the tree while a query is active. */}
      {!loading && workspaceDir && searchQuery.trim() && (
        <div data-testid="workspace-search-results" className="flex flex-col">
          {searchResults && searchResults.folders.length === 0 && searchResults.files.length === 0 && !searchLoading && (
            <p className="px-2 py-2 text-[11px] text-[var(--text-muted)]">
              No results for “{searchQuery.trim()}”
            </p>
          )}
          {searchResults?.folders.map((folder) => (
            <button
              key={folder.path}
              onClick={() => {
                setExpandedFolders((prev) => {
                  const next = new Set(prev)
                  const parts = folder.path.split('/')
                  for (let i = 1; i <= parts.length; i++) next.add(parts.slice(0, i).join('/'))
                  return next
                })
                setSearchQuery('')
                setSearchResults(null)
                setSearchLoading(false)
              }}
              className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-[6px] text-left hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
            >
              <FolderClosedIcon className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" />
              <span className="truncate text-[11px] text-[var(--text)]">{folder.name}</span>
              <span className="flex-1 min-w-0 truncate text-[10px] text-[var(--text-muted)]">{folder.path}</span>
            </button>
          ))}
          {searchResults?.files.map((hit) => (
            <button
              key={hit.path}
              onClick={() => { void handleSelectFile(hit.path) }}
              className="w-full flex flex-col gap-0.5 px-2 py-1.5 rounded-[6px] text-left hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
            >
              <span className="w-full flex items-center gap-1.5 min-w-0">
                <FileIcon className="w-3.5 h-3.5 shrink-0 text-[var(--text-secondary)]" />
                <span className={`truncate text-[11px] ${hit.path === currentFilePath ? 'text-[var(--text-heading)] font-medium' : 'text-[var(--text)]'}`}>
                  {hit.name}
                </span>
                <span className="flex-1 min-w-0 truncate text-[10px] text-[var(--text-muted)]">{hit.path}</span>
              </span>
              {hit.snippet && (
                <span className="w-full truncate pl-5 text-[10px] text-[var(--text-muted)]">
                  {hit.line ? `L${hit.line} ` : ''}{hit.snippet}{hit.match_count > 1 ? ` · ×${hit.match_count}` : ''}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* File list — always show section headers once a workspace is linked */}
      {!loading && workspaceDir && !searchQuery.trim() && (
        <div className="flex flex-col gap-0">
          {rootFiles.length > 0 && (
            <div className="flex flex-col gap-0">
              {rootFiles.map((file) => (
                <FileRow
                  key={file.path}
                  file={file}
                  depth={0}
                  onSelect={handleSelectFile}
                  onRename={handleRenameFile}
                  onRowMenu={(e) => openRowMenu(e, { file: file.path })}
                  rename={inlineRenameProps}
                  diffCounts={diffMode ? diffCounts[file.path] ?? null : undefined}
                />
              ))}
            </div>
          )}

          {treeNodes.map((node, i) => (
            <TreeNodeComponent
              key={node.path}
              node={node}
              depth={0}
              expandedFolders={expandedFolders}
              toggleFolder={toggleFolder}
              handleFileClick={handleSelectFile}
              handleRenameFile={handleRenameFile}
              onRowMenu={openRowMenu}
              rename={inlineRenameProps}
              diffCounts={diffMode ? diffCounts : undefined}
              guides={[]}
              isLast={i === treeNodes.length - 1}
            />
          ))}



          {openedFiles.length === 0 && (
            <p className="text-[10px] text-[var(--text-muted)] px-2 pt-1 select-none">
              Empty workspace — use the buttons above to create your first file or folder.
            </p>
          )}
        </div>
      )}

      {/* Right-click menu: creation and file actions live here now */}
      {ctxMenu && createPortal(
        <div
          ref={ctxMenuRef}
          style={{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }}
          className="fixed z-50 w-40 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5"
        >
          {ctxMenu.file ? (
            <>
              <CtxItem
                icon={<Pencil className="w-3.5 h-3.5" strokeWidth={2} />}
                label="Rename"
                onClick={() => {
                  setCtxMenu(null)
                  handleRenameFile(ctxMenu.file as string)
                }}
              />
              <CtxItem
                icon={<Trash2 className="w-3.5 h-3.5" strokeWidth={2} />}
                label="Delete"
                danger
                onClick={() => {
                  setCtxMenu(null)
                  handleDeleteFile(ctxMenu.file as string)
                }}
              />
            </>
          ) : (
            <>
              <CtxItem
                icon={<FilePlus className="w-3.5 h-3.5" strokeWidth={2} />}
                label="New file"
                title={ctxMenu.folder ? `New file in ${ctxMenu.folder}` : undefined}
                onClick={() => {
                  setCtxMenu(null)
                  handleCreateFile(ctxMenu.folder as string)
                }}
              />
              <CtxItem
                icon={<FolderPlus className="w-3.5 h-3.5" strokeWidth={2} />}
                label="New folder"
                title={ctxMenu.folder ? `New folder inside ${ctxMenu.folder}` : undefined}
                onClick={() => {
                  setCtxMenu(null)
                  handleCreateFolder(ctxMenu.folder)
                }}
              />
              <CtxItem
                icon={<Pencil className="w-3.5 h-3.5" strokeWidth={2} />}
                label="Rename"
                title={ctxMenu.folder ? `Rename ${ctxMenu.folder}` : undefined}
                onClick={() => {
                  setCtxMenu(null)
                  handleRenameFolder(ctxMenu.folder as string)
                }}
              />
              <CtxItem
                icon={<Trash2 className="w-3.5 h-3.5" strokeWidth={2} />}
                label="Delete"
                title={ctxMenu.folder ? `Delete ${ctxMenu.folder} and everything inside it` : undefined}
                danger
                onClick={() => {
                  setCtxMenu(null)
                  handleDeleteFolder(ctxMenu.folder as string)
                }}
              />
            </>
          )}
        </div>,
        document.body
      )}
      {fileToDelete && (() => {
        const fileEntry = openedFiles.find((f) => f.path === fileToDelete)
        const status = fileStatusMap[fileToDelete] || ''
        const isTracked = status !== 'untracked' && (fileEntry?.tracked ?? true)
        const isModified = Boolean(
          ['unstaged_modified', 'staged_modified', 'staged_renamed_modified'].includes(status) ||
          isCurrentFileDiffModified ||
          (fileEntry && normalizeMarkdownText(fileEntry.content || '') !== normalizeMarkdownText(fileEntry.originalContent || '') && Boolean(fileEntry.originalContent))
        )
        const isStagedRename = ['staged_renamed', 'staged_renamed_modified'].includes(status)

        return (
          <DeleteConfirmModal
            isOpen={Boolean(fileToDelete)}
            onClose={() => setFileToDelete(null)}
            onConfirm={handleConfirmDelete}
            fileName={fileToDelete.split('/').pop() || fileToDelete}
            isGitWorkspace={isGitWorkspace}
            isTracked={isTracked}
            isModified={isModified}
            isStagedRename={isStagedRename}
            isDeleting={isDeleting}
          />
        )
      })()}

      {folderToDelete && (() => {
        const inside = openedFiles.filter(
          (f) => f.path === folderToDelete || f.path.startsWith(`${folderToDelete}/`)
        )
        return (
          <DeleteConfirmModal
            isOpen={Boolean(folderToDelete)}
            onClose={() => setFolderToDelete(null)}
            onConfirm={handleConfirmDeleteFolder}
            fileName={folderToDelete.split('/').pop() || folderToDelete}
            description={`Delete "${folderToDelete}"${inside.length > 0 ? ` and ${inside.length} file${inside.length > 1 ? 's' : ''} inside it` : ''}? This cannot be undone.`}
            isGitWorkspace={isGitWorkspace}
            isDeleting={isDeleting}
          />
        )
      })()}

      {/* File-scoped Git actions. Native sidebar chrome: a plain bordered row,
          shown only when there is an active document in the editor. */}
      {currentFilePath && (
        <div className="sticky bottom-0 z-10 mt-auto shrink-0 bg-[var(--bg-editor)]/95 backdrop-blur-[2px] px-1.5 py-2 select-none animate-fade-in">
          <div className="grid grid-cols-3 gap-1.5">
            <div ref={stageMenuRef} className="relative flex min-w-0 gap-0.5">
            <button
              data-testid="stage-action"
              data-stage-state={showUnstage ? 'unstage' : 'stage'}
              onClick={() => {
                setShowStageMenu(false)
                void (showUnstage ? onUnstage?.() : onStage?.())
              }}
              disabled={showUnstage ? unstageDisabled : stageDisabled}
              aria-label={showUnstage ? 'Unstage' : stageLabel}
              className={`flex flex-1 min-w-0 items-center justify-center gap-1.5 h-7 px-1.5 rounded-[6px] text-[11px] font-sans font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
                (showUnstage ? unstageDisabled : stageDisabled)
                  ? 'text-[var(--text-disabled)] cursor-not-allowed'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--border-sidebar)]/60 hover:text-[var(--text-heading)] cursor-pointer'
              }`}
            >
              {showUnstage ? (
                <Undo2 className="w-3 h-3 shrink-0" strokeWidth={2} />
              ) : (
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${stageDisabled ? 'bg-[var(--text-disabled)]' : 'bg-[var(--accent-brown)]'}`} />
              )}
              <span className="truncate">{showUnstage ? (isUnstaging ? 'Unstaging…' : 'Unstage') : (isStaging ? 'Staging…' : stageLabel)}</span>
            </button>
            {isGitWorkspace && onStageAll && (
              <>
                <button
                  data-testid="stage-menu-toggle"
                  onClick={() => setShowStageMenu((open) => !open)}
                  aria-label="Stage options"
                  aria-expanded={showStageMenu}
                  className="flex items-center justify-center w-5 h-7 shrink-0 rounded-[6px] text-[var(--text-secondary)] hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60 transition-all cursor-pointer active:scale-[0.95] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)]"
                >
                  <ChevronDown className={`w-3 h-3 transition-transform duration-150 ${showStageMenu ? 'rotate-180' : ''}`} strokeWidth={2} />
                </button>
                {showStageMenu && (
                  <div className="absolute left-0 bottom-full mb-1.5 z-50 w-44 bg-[var(--bg-elevated)] border border-[var(--border-sidebar)]/70 rounded-[12px] p-1 animate-scale-in flex flex-col gap-0.5">
                    <button
                      onClick={() => {
                        setShowStageMenu(false)
                        void onStageAll()
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[11px] text-left text-[var(--text)] hover:bg-[var(--border-sidebar)]/40 transition-colors cursor-pointer"
                    >
                      <span className="flex-1 min-w-0 font-sans font-medium truncate">Stage all changes</span>
                    </button>
                  </div>
                )}
              </>
            )}
            </div>
            <button
              data-testid="restore-action"
              onClick={() => { void onRestore?.() }}
              disabled={restoreDisabled}
              aria-label="Restore"
              className={`flex w-full min-w-0 items-center justify-center gap-1.5 h-7 px-1.5 rounded-[6px] text-[11px] font-sans font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
                restoreDisabled
                  ? 'text-[var(--text-disabled)] cursor-not-allowed'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--border-sidebar)]/60 hover:text-[var(--danger)] cursor-pointer'
              }`}
            >
              <RotateCcw className="w-3 h-3 shrink-0" strokeWidth={2} />
              <span className="truncate">{isRestoring ? 'Restoring…' : 'Restore'}</span>
            </button>
            {isGitWorkspace && (
              <button
                ref={commitButtonRef}
                data-testid="commit-action"
                onClick={openCommitPopup}
                disabled={!(canCommit || anyChanges) || isCommitting}
                aria-label="Commit this file"
                className={`flex w-full min-w-0 items-center justify-center gap-1.5 h-7 px-1.5 rounded-[6px] text-[11px] font-sans font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] ${
                  !(canCommit || anyChanges) || isCommitting
                    ? 'text-[var(--text-disabled)] cursor-not-allowed'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--border-sidebar)]/60 hover:text-[var(--text-heading)] cursor-pointer'
                }`}
              >
                <GitCommitHorizontal className="w-3 h-3 shrink-0" strokeWidth={2} />
                <span className="truncate">{isCommitting ? 'Committing…' : 'Commit'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Commit popup: composer-style card anchored above the Commit button. */}
      {showCommitModal && currentFilePath && commitPopupPos && createPortal(
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => {
              setShowCommitModal(false)
              setCommitMessage('')
            }}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void handleConfirmCommit()
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !isCommitting) {
                setShowCommitModal(false)
                setCommitMessage('')
              }
            }}
            style={{
              position: 'fixed',
              left: commitPopupPos.left,
              bottom: commitPopupPos.bottom,
              width: commitPopupPos.width,
            }}
            className="z-50 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[14px] pt-3 px-3 pb-2 flex flex-col shadow-[0_2px_8px_rgba(0,0,0,0.06)] animate-scale-in"
          >
            <div className="flex items-center gap-1.5 pb-2">
              <GitCommitHorizontal className="w-3.5 h-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={2} />
              <span className="min-w-0 truncate text-[11px] font-medium text-[var(--text-heading)]">
                {commitScope === 'all' ? 'Commit all changes' : `Commit ${currentFilePath.split('/').pop() || currentFilePath}`}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => {
                  setShowCommitModal(false)
                  setCommitMessage('')
                }}
                disabled={isCommitting}
                aria-label="Close commit popup"
                className="flex items-center justify-center w-5 h-5 rounded-[5px] text-[var(--text-muted)] hover:text-[var(--text-heading)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <X size={12} />
              </button>
            </div>
            <input
              autoFocus
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder={commitScope === 'all' ? 'Update workspace…' : `Update ${currentFilePath.split('/').pop() || currentFilePath}…`}
              aria-label="Commit message"
              disabled={isCommitting}
              className="w-full bg-transparent border-0 p-0 text-xs text-[var(--text)] outline-none placeholder:text-[var(--text-muted)]"
            />
            <div className="flex items-center justify-between pt-2 select-none">
              <span className="flex items-center rounded-[7px] bg-[var(--border-sidebar)]/50 p-0.5" role="group" aria-label="Commit scope">
                {(['file', 'all'] as const).map((scope) => (
                  <button
                    key={scope}
                    type="button"
                    aria-pressed={commitScope === scope}
                    onClick={() => setCommitScope(scope)}
                    disabled={isCommitting}
                    className={`rounded-[5px] px-2 py-0.5 text-[10px] font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                      commitScope === scope
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-heading)] shadow-sm'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                    }`}
                  >
                    {scope === 'file' ? 'This file' : 'All changes'}
                  </button>
                ))}
              </span>
              <button
                type="submit"
                disabled={isCommitting}
                aria-label="Commit"
                className="flex items-center justify-center w-6 h-6 shrink-0 rounded-full bg-[var(--accent-brown)] text-[var(--text-inverse)] hover:bg-[var(--accent-brown-hover)] transition-all cursor-pointer active:scale-[0.9] disabled:bg-[var(--bg-disabled)] disabled:text-[var(--text-disabled)] disabled:cursor-not-allowed ml-2"
              >
                <ArrowUp size={12} strokeWidth={2.5} />
              </button>
            </div>
          </form>
        </>,
        document.body
      )}

      {/* New file modal */}
      {createTargetFolder !== null && (
        <CreateFileModal
          isOpen
          onClose={() => setCreateTargetFolder(null)}
          onConfirm={handleConfirmCreateFile}
          folder={createTargetFolder}
          isFolder={false}
          isCreating={isCreatingFile}
        />
      )}

      {/* New folder modal */}
      {isNewFolderModalOpen && (
        <CreateFileModal
          isOpen
          onClose={() => {
            setIsNewFolderModalOpen(false)
            setCreateFolderParent(null)
          }}
          onConfirm={handleConfirmCreateFolder}
          folder=""
          isFolder
          isCreating={isCreatingFolder}
        />
      )}
    </div>
  )
}

function FolderRow({
  name,
  path,
  depth,
  isExpanded,
  hasChildren = false,
  hasModifiedChildren,
  onToggle,
  onRename,
  onRowMenu,
  rename,
  guides = [],
  isLast = true,
}: {
  name: string
  path: string
  depth: number
  isExpanded: boolean
  hasChildren?: boolean
  hasModifiedChildren?: boolean
  onToggle: () => void
  onRename?: (path: string) => void
  onRowMenu: (e: React.MouseEvent) => void
  rename: InlineRenameProps
  guides?: boolean[]
  isLast?: boolean
}) {
  const hoverInset = depth === 0 ? 0 : (depth - 1) * 12 + TREE_BASE_PADDING + TREE_GUIDE_OFFSET + TREE_HOVER_GAP
  const hoverPadding = depth * 12 + TREE_BASE_PADDING - hoverInset
  const isRenamingThis = rename.target?.path === path
  return (
    <div
      onClick={onToggle}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onToggle()
        }
      }}
      role="button"
      tabIndex={0}
      aria-expanded={isExpanded}
      data-folderpath={path}
      className="group relative select-none rounded-[6px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--assist-focus-ring)]"
      title={isExpanded ? 'Collapse folder' : 'Expand folder'}
    >
      <TreeGuides depth={depth} guides={guides} isLast={isLast} />
      <div
        style={{ marginLeft: `${hoverInset}px`, paddingLeft: `${hoverPadding}px` }}
        className="flex items-center gap-1 pr-2.5 py-2 rounded-[6px] text-xs text-[var(--text)] hover:bg-[var(--border-sidebar)]/30 transition-colors duration-150 cursor-pointer"
      >
        <div className="flex items-center gap-1.5 flex-1 min-w-0 text-left">
          <span className="relative w-4 h-4 shrink-0 flex items-center justify-center" aria-hidden="true">
            {isExpanded
              ? <FolderOpenIcon className="absolute w-4 h-4 text-[var(--text-secondary)] transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0" />
              : <FolderClosedIcon className="absolute w-4 h-4 text-[var(--text-secondary)] transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0" />}
            {hasChildren && (
              <ChevronDown className={`absolute w-3.5 h-3.5 text-[var(--text-secondary)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 ${isExpanded ? '' : '-rotate-90'}`} strokeWidth={2} />
            )}
          </span>
          {isRenamingThis ? (
            <InlineRenameInput rename={rename} label={`Rename folder ${name}`} />
          ) : (
            <span
              className="truncate font-sans font-medium"
              title="Double-click to rename"
              onDoubleClick={(e) => {
                if (!onRename) return
                e.stopPropagation()
                onRename(path)
              }}
            >
              {name}
            </span>
          )}
          {!isExpanded && hasModifiedChildren && (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-brown)] shrink-0 ml-1" data-tip="Contains modified files" />
          )}
        </div>
        <button
          onClick={onRowMenu}
          data-tip="Folder actions"
          aria-label={`Actions for folder ${name}`}
          className="flex items-center justify-center w-4 h-4 shrink-0 rounded-[4px] text-[var(--text-secondary)] opacity-0 transition-all cursor-pointer group-hover:opacity-100 group-focus-visible:opacity-100 focus-visible:opacity-100 hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] active:scale-[0.9]"
        >
          <MoreHorizontal className="w-3 h-3" strokeWidth={2.25} />
        </button>
      </div>
    </div>
  )
}

function TreeNodeComponent({
  node,
  depth,
  expandedFolders,
  toggleFolder,
  handleFileClick,
  handleRenameFile,
  onRowMenu,
  rename,
  diffCounts,
  guides = [],
  isLast = true,
}: {
  node: TreeNode
  depth: number
  expandedFolders: Set<string>
  toggleFolder: (path: string) => void
  handleFileClick: (path: string) => void
  handleRenameFile?: (path: string) => void
  onRowMenu: (e: React.MouseEvent, target: { folder: string } | { file: string }) => void
  rename: InlineRenameProps
  diffCounts?: Record<string, { added: number; removed: number }>
  guides?: boolean[]
  isLast?: boolean
}) {
  const fileStatusMap = useEditorStore((s) => s.fileStatusMap)

  const hasModifiedChildren = useMemo(() => {
    if (node.type !== 'folder') return false
    const prefix = `${node.path}/`
    return Object.entries(fileStatusMap).some(
      ([p, status]) =>
        p.startsWith(prefix) &&
        (status === 'staged' ||
          status === 'unstaged_modified' ||
          status === 'staged_modified' ||
          status === 'staged_renamed_modified' ||
          status === 'staged_renamed' ||
          status === 'staged_deleted' ||
          status === 'unstaged_deleted')
    )
  }, [fileStatusMap, node.type, node.path])

  if (node.type === 'file') {
    return (
      <FileRow
        file={node.file}
        depth={depth}
        onSelect={handleFileClick}
        onRename={handleRenameFile}
        onRowMenu={(e) => onRowMenu(e, { file: node.file.path })}
        rename={rename}
        diffCounts={diffCounts ? diffCounts[node.file.path] ?? null : undefined}
        guides={guides}
        isLast={isLast}
      />
    )
  }

  const isExpanded = expandedFolders.has(node.path)

  return (
    <div>
      <FolderRow
        name={node.name}
        path={node.path}
        depth={depth}
        isExpanded={isExpanded}
        hasChildren={node.children.length > 0}
        hasModifiedChildren={hasModifiedChildren}
        onToggle={() => toggleFolder(node.path)}
        onRename={handleRenameFile}
        onRowMenu={(e) => onRowMenu(e, { folder: node.path })}
        rename={rename}
        guides={guides}
        isLast={isLast}
      />
      {isExpanded && (
        <div className="flex flex-col gap-0">
          {node.children.map((child, i) => (
            <TreeNodeComponent
              key={child.path}
              node={child}
              depth={depth + 1}
              expandedFolders={expandedFolders}
              toggleFolder={toggleFolder}
              handleFileClick={handleFileClick}
              handleRenameFile={handleRenameFile}
              onRowMenu={onRowMenu}
              rename={rename}
              diffCounts={diffCounts}
              guides={[...guides, i < node.children.length - 1]}
              isLast={i === node.children.length - 1}
            />
          ))}
        </div>
      )}
      {isExpanded && node.children.length === 0 && (
        <div
          style={{ paddingLeft: `${(depth + 1) * 12 + TREE_BASE_PADDING}px` }}
          className="text-[10px] text-[var(--text-muted)] py-1 select-none italic"
        >
          Empty folder
        </div>
      )}
    </div>
  )
}

function FileRow({
  file,
  depth = 0,
  onSelect,
  onRename,
  onRowMenu,
  rename,
  diffCounts,
  guides = [],
  isLast = true,
}: {
  file: FileEntry
  depth?: number
  onSelect: (path: string) => void
  onRename?: (path: string) => void
  onRowMenu: (e: React.MouseEvent) => void
  rename: InlineRenameProps
  /** Diff mode only: +N/−M counts replace the status dot while loading (null). */
  diffCounts?: { added: number; removed: number } | null
  guides?: boolean[]
  isLast?: boolean
}) {
  const isActive = useEditorStore((s) => s.currentFilePath === file.path)
  const hoverInset = depth === 0 ? 0 : (depth - 1) * 12 + TREE_BASE_PADDING + TREE_GUIDE_OFFSET + TREE_HOVER_GAP
  const hoverPadding = depth * 12 + TREE_BASE_PADDING - hoverInset
  const status = useEditorStore((s) => s.fileStatusMap[file.path])
  const manifestIssues = useEditorStore((s) => s.manifestIssuesMap[file.path])
  const isDeleted = Boolean(file.deleted) || status === 'staged_deleted' || status === 'unstaged_deleted'
  const indicator = getStatusIndicator(status, isDeleted)
  const isRenamingThis = rename.target?.path === file.path

  return (
    <div
      onClick={() => onSelect(file.path)}
      data-filepath={file.path}
      className="group relative select-none"
    >
      <TreeGuides depth={depth} guides={guides} isLast={isLast} />
      <div
        style={{ marginLeft: `${hoverInset}px`, paddingLeft: `${hoverPadding}px` }}
        className={`flex items-center gap-1 pr-2.5 py-2 rounded-[6px] text-xs transition-colors duration-150 cursor-pointer ${isActive
          ? 'text-[var(--text)]'
          : 'text-[var(--text-secondary)] hover:bg-[var(--border-sidebar)]/30 hover:text-[var(--text)]'
          }`}
      >
        <div
          className="flex items-center gap-1.5 flex-1 min-w-0 text-left"
          title={file.path}
        >
          <FileIcon className={`w-3.5 h-3.5 shrink-0 ${isActive ? 'text-[var(--text)]' : 'text-[var(--text-secondary)]/60'}`} />
          {isRenamingThis ? (
            <InlineRenameInput rename={rename} label={`Rename file ${file.name}`} />
          ) : (
            <span
              className={`truncate font-sans font-medium ${isDeleted ? 'line-through text-[var(--danger)]/80 opacity-70' : ''}`}
              title="Double-click to rename"
              onDoubleClick={(e) => {
                if (!onRename) return
                e.stopPropagation()
                onRename(file.path)
              }}
            >
              {file.name}
            </span>
          )}
        </div>
        {manifestIssues && !manifestIssues.isValid && manifestIssues.totalCount > 0 && (
          <span
            className="flex items-center text-[var(--accent-brown)] hover:opacity-80 transition-opacity shrink-0"
            data-tip={formatManifestTooltip(manifestIssues)}
          >
            <AlertTriangle size={12} className="stroke-[2.2]" />
          </span>
        )}
        {diffCounts ? (
          <span
            className="shrink-0 font-mono text-[10px] leading-none"
            aria-label={`${diffCounts.added} additions, ${diffCounts.removed} deletions`}
          >
            <b className="font-medium text-[var(--dr-add-ink)]">+{diffCounts.added}</b>
            {' '}
            <b className="font-medium text-[var(--dr-del-ink)]">−{diffCounts.removed}</b>
          </span>
        ) : indicator && <StatusIndicatorBadge indicator={indicator} />}
        {!isDeleted && (
          <button
            onClick={onRowMenu}
            data-tip="File actions"
            aria-label={`Actions for ${file.name}`}
            className="flex items-center justify-center w-4 h-4 shrink-0 rounded-[4px] text-[var(--text-secondary)] opacity-0 transition-all cursor-pointer group-hover:opacity-100 group-focus-visible:opacity-100 focus-visible:opacity-100 hover:text-[var(--text-heading)] hover:bg-[var(--border-sidebar)]/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--assist-focus-ring)] active:scale-[0.9]"
          >
            <MoreHorizontal className="w-3 h-3" strokeWidth={2.25} />
          </button>
        )}
      </div>
    </div>
  )
}
