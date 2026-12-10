import { API_BASE } from './api'
import { useEditorStore } from '../stores/editorStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useReviewStore } from '../stores/reviewStore'
import {
  type DecisionMap,
  type ReviewSource,
  type ReviewState,
  browserReviewStorage,
  clearPersistedReview,
  countReview,
  diffHunks,
  hashContent,
  loadPersistedReview,
  matchesPersisted,
  rebuildDocument,
  reconcileDecisions,
  reviewKey,
  withDecision,
} from './diffReview'
import type { Editor } from '@tiptap/core'

// ─── Paragraph three-way merge ───────────────────────────────────────────────
// v1 scope: paragraph-oriented (blank-line separated), exact-match identity.
// Maps cleanly onto the existing single-range AiDiffHighlight.

type Tag = 'equal' | 'replace' | 'delete' | 'insert'
interface Opcode { tag: Tag; i1: number; i2: number; j1: number; j2: number }

export function splitParas(text: string): string[] {
  return text.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length > 0)
}

// LCS-based opcodes, difflib-style. Docs are small; O(n*m) is fine.
export function opcodes(a: string[], b: string[]): Opcode[] {
  const n = a.length, m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const ops: Opcode[] = []
  let i = 0, j = 0
  const push = (tag: Tag, i1: number, i2: number, j1: number, j2: number) => {
    const last = ops[ops.length - 1]
    if (last && last.tag === tag && last.i2 === i1 && last.j2 === j1) {
      last.i2 = i2; last.j2 = j2
    } else {
      ops.push({ tag, i1, i2, j1, j2 })
    }
  }
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      const i1 = i, j1 = j
      while (i < n && j < m && a[i] === b[j]) { i++; j++ }
      push('equal', i1, i, j1, j)
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push('delete', i, i + 1, j, j); i++
    } else {
      push('insert', i, i, j, j + 1); j++
    }
  }
  if (i < n) push('delete', i, n, j, j)
  if (j < m) push('insert', i, i, j, m)
  // Merge adjacent delete+insert pairs into replace
  const merged: Opcode[] = []
  for (const op of ops) {
    const last = merged[merged.length - 1]
    if (last && ((last.tag === 'delete' && op.tag === 'insert') || (last.tag === 'insert' && op.tag === 'delete')) && last.i2 === op.i1) {
      last.tag = 'replace'
      last.i2 = Math.max(last.i2, op.i2); last.j2 = Math.max(last.j2, op.j2)
    } else merged.push({ ...op })
  }
  return merged
}

export interface MergeResult {
  merged: string[]
  conflicts: number
  aiChangedIdx: Set<number> // merged indices owned by AI-only changes
}

// Three-way merge: base + ai-side + user-side → merged.
// Groups overlapping non-equal base ranges; within a group:
// AI-only → take AI, user-only → take user, both → keep user + conflict.
// Pure inserts at the same position from both sides are all kept (no conflict).
export function threeWayMerge(base: string[], ai: string[], current: string[]): MergeResult {
  const opsA = opcodes(base, ai).filter(o => o.tag !== 'equal')
  const opsB = opcodes(base, current).filter(o => o.tag !== 'equal')
  const merged: string[] = []
  const aiChangedIdx = new Set<number>()
  let conflicts = 0

  interface Group { s: number; e: number; a: Opcode[]; b: Opcode[] }
  const groups: Group[] = []
  const all = [
    ...opsA.map(o => ({ o, side: 'a' as const })),
    ...opsB.map(o => ({ o, side: 'b' as const })),
  ].sort((x, y) => x.o.i1 - y.o.i1 || x.o.i2 - y.o.i2)
  for (const { o, side } of all) {
    const last = groups[groups.length - 1]
    // Strict overlap only: adjacent ranges (e.g. B→B2 by AI, C→C2 by user)
    // are disjoint paragraphs, not conflicts. Same-position pure inserts
    // still work as separate groups (stable sort emits AI side first).
    if (last && o.i1 < last.e) {
      last.e = Math.max(last.e, o.i2)
      if (side === 'a') last.a.push(o); else last.b.push(o)
    } else {
      groups.push({ s: o.i1, e: o.i2, a: side === 'a' ? [o] : [], b: side === 'b' ? [o] : [] })
    }
  }

  const pushAi = (paras: string[]) => {
    for (const p of paras) { aiChangedIdx.add(merged.length); merged.push(p) }
  }

  let pos = 0
  for (const g of groups) {
    for (let k = pos; k < g.s && k < base.length; k++) merged.push(base[k])
    const aInsertsOnly = g.a.length > 0 && g.a.every(o => o.i1 === o.i2)
    const bInsertsOnly = g.b.length > 0 && g.b.every(o => o.i1 === o.i2)
    if (g.a.length > 0 && g.b.length === 0) {
      for (const o of g.a) pushAi(ai.slice(o.j1, Math.min(o.j2, ai.length)))
    } else if (g.b.length > 0 && g.a.length === 0) {
      for (const o of g.b) merged.push(...current.slice(o.j1, Math.min(o.j2, current.length)))
    } else if (aInsertsOnly && bInsertsOnly) {
      for (const o of g.a) pushAi(ai.slice(o.j1, Math.min(o.j2, ai.length)))
      for (const o of g.b) merged.push(...current.slice(o.j1, Math.min(o.j2, current.length)))
    } else {
      // Both sides touched overlapping ranges → keep user's, count conflict
      conflicts++
      // Emit the user side covering the group span
      const j1 = Math.min(...g.b.map(o => o.j1))
      const j2 = Math.max(...g.b.map(o => o.j2))
      merged.push(...current.slice(j1, Math.min(j2, current.length)))
    }
    pos = g.e
  }
  for (let k = pos; k < base.length; k++) merged.push(base[k])

  return { merged, conflicts, aiChangedIdx }
}

async function putFileContent(path: string, content: string): Promise<void> {
  const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`Failed to save ${path}: ${res.status}`)
  useEditorStore.getState().markFileClean(path)
}

function setEditorContent(content: string) {
  const s = useEditorStore.getState()
  s.setContent(content)
  if (s.currentFilePath) s.loadFileContent(s.currentFilePath, content)
  s.editor?.commands.setContent(content)
}

// (Re)apply the diff highlight for a pending harness review. Runs after the
// merge AND after NovelEditor's content-sync rebuild: that rebuild replaces
// EditorState (to reset undo history), which re-initializes plugin state and
// wipes the decorations set moments earlier.
export function reapplyHarnessHighlight(editor: Editor): void {
  const pending = useEditorStore.getState().aiPendingEdit
  if (!pending?.harness || !pending.aiChangedIdx?.length) return
  const blocks: { from: number; to: number }[] = []
  editor.state.doc.forEach((node, offset) => {
    if (node.isBlock) blocks.push({ from: offset, to: offset + node.nodeSize })
  })
  const idx = pending.aiChangedIdx.filter(k => k < blocks.length)
  if (idx.length > 0) {
    editor.commands.setAiHighlight(blocks[Math.min(...idx)].from, blocks[Math.max(...idx)].to)
  }
}

// Called on `harness_done`. Never overwrites the user's newer edits:
// merges AI disk changes with current editor content (3-way, base = snapshot).
export interface HarnessApplyResult {
  conflicts: number
  deleted: boolean
  /** The run's file is no longer open: its changes stay on disk, the editor is untouched. */
  skipped: boolean
}

// Drop the cached text of a file changed on disk so opening it re-fetches,
// unless it holds unsaved text.
function markUnloaded(path: string | null): void {
  if (!path) return
  useEditorStore.setState((state) => ({
    openedFiles: state.openedFiles.map((f) =>
      f.path === path && f.content === f.originalContent ? { ...f, content: '', originalContent: '' } : f
    ),
  }))
}

/**
 * `runPath` is the file the run started on, and `baseContent` that file's text then.
 * If another file is open by now, merging would mix two files' text and attach the
 * run's base to the wrong file, so the result is left on disk instead.
 */
export async function applyHarnessResult(baseContent: string, harness: string, runPath: string | null): Promise<HarnessApplyResult> {
  const notApplied = { conflicts: 0, deleted: false, skipped: true }
  const s = useEditorStore.getState()
  if (!runPath) return { conflicts: 0, deleted: false, skipped: false }
  if (s.currentFilePath !== runPath) {
    markUnloaded(runPath)
    return notApplied
  }
  const deletedPath = runPath
  const res = await fetch(`${API_BASE}/api/workspace/files/${encodeURIComponent(deletedPath)}`, {
    signal: AbortSignal.timeout(10000),
  })
  if (useEditorStore.getState().currentFilePath !== runPath) {
    markUnloaded(runPath)
    return notApplied
  }
  if (res.status === 404) {
    // The agent deleted the open file: drop it from the sidebar, blank the
    // editor, and report back instead of erroring — there is nothing to merge.
    const st = useEditorStore.getState()
    st.removeFile(deletedPath)
    st.setCurrentFilePath(null)
    st.setContent('')
    st.setAiPendingEdit(null)
    st.editor?.commands.setContent('')
    st.editor?.commands.clearAiHighlight()
    return { conflicts: 0, deleted: true, skipped: false }
  }
  if (!res.ok) throw new Error(`Failed to reload ${deletedPath}: ${res.status}`)
  const { content: aiContent } = await res.json()
  // Re-read after the awaits: the editor stays editable during a run, so text typed
  // while the reload was in flight must be in the merge, and the file must still be open.
  const latest = useEditorStore.getState()
  if (latest.currentFilePath !== runPath) {
    markUnloaded(runPath)
    return notApplied
  }

  const base = splitParas(baseContent)
  const ai = splitParas(aiContent)
  const current = splitParas(latest.content)
  const { merged, conflicts, aiChangedIdx } = threeWayMerge(base, ai, current)
  // The merge equals the editor (agent left this file alone, or the user's overlapping
  // edits won): no review to hold open. Compared as text, since aiChangedIdx does not
  // record paragraphs the agent deleted.
  if (merged.join('\n\n') === current.join('\n\n')) return { conflicts, deleted: false, skipped: false }

  const mergedText = merged.join('\n\n')
  setEditorContent(mergedText)
  useEditorStore.getState().setAiPendingEdit({
    filePath: runPath,
    previousContent: baseContent,
    aiContent,
    harness,
    // Merged indices owned by AI-only changes. Reject drops exactly these.
    // (Attribution can't be recomputed later: once AI text is in `current`,
    // diffing base→current makes it look user-made.)
    aiChangedIdx: [...aiChangedIdx],
  })
  // The inline highlight is a hint; the structured review is the real decision
  // surface. Keep aiPendingEdit set until every hunk is decided and written.
  openReviewFor(runPath, baseContent, mergedText, 'harness')

  // Highlight AI-owned ranges (single span min→max; limitation documented)
  const editor = useEditorStore.getState().editor
  if (editor) reapplyHarnessHighlight(editor)
  return { conflicts, deleted: false, skipped: false }
}

// ─── Hunk-level review lifecycle ──────────────────────────────────────────────

function currentWorkspace(): string {
  return useSettingsStore.getState().settings?.linked_workspace_dir ?? ''
}

/**
 * Start (or rehydrate) a review from a fixed base and the document text.
 * Stored decisions are only reused when their hunk ids match exactly, so a
 * file switch, workspace switch or base mismatch cannot resurrect stale ones.
 */
export function openReviewFor(
  filePath: string,
  baseContent: string,
  currentContent: string,
  source: ReviewSource,
): ReviewState | null {
  const workspace = currentWorkspace()
  const key = reviewKey(workspace, filePath, baseContent)
  const baseHash = hashContent(baseContent)
  const hunks = diffHunks(baseContent, currentContent)
  const storage = browserReviewStorage()
  if (hunks.length === 0) return null

  let decisions: DecisionMap = {}
  const persisted = storage ? loadPersistedReview(storage, key) : null
  if (persisted) {
    if (persisted.filePath === filePath && persisted.baseHash === baseHash && matchesPersisted(persisted, hunks)) {
      decisions = reconcileDecisions(hunks, persisted.decisions)
    } else {
      if (storage) clearPersistedReview(storage, key)
    }
  }
  const review: ReviewState = {
    key,
    workspace,
    filePath,
    baseContent,
    baseHash,
    source,
    hunks,
    decisions,
  }
  useReviewStore.getState().openReview(review)
  return review
}

/** Re-diff the fixed base after an edit; keep only decisions that still apply. */
export function refreshReviewHunks(key: string, baseContent: string, currentContent: string): void {
  const review = useReviewStore.getState().reviews[key]
  if (!review) return
  const hunks = diffHunks(baseContent, currentContent)
  if (hunks.length === review.hunks.length && hunks.every((h, i) => h.id === review.hunks[i].id)) return
  useReviewStore.getState().updateReview(key, {
    hunks,
    decisions: reconcileDecisions(hunks, review.decisions),
  })
}

/** Push text into the store + live editor without triggering a save echo. */
export function writeToEditor(text: string): void {
  const s = useEditorStore.getState()
  s.setContent(text)
  if (s.currentFilePath) s.loadFileContent(s.currentFilePath, text)
  // Avoid echoing this programmatic change through onUpdate (which would
  // schedule a save while a harness review still holds the disk version).
  s.editor?.commands.setContent(text, { emitUpdate: false })
}

/**
 * Write a fully decided review through the existing save path, then clear the
 * review and (for harness runs) the pending edit that guarded file switching.
 */
export async function commitReview(review: ReviewState): Promise<boolean> {
  const s = useEditorStore.getState()
  if (s.currentFilePath !== review.filePath) {
    useReviewStore.getState().closeReview(review.key)
    return false
  }
  const rebuilt = rebuildDocument(s.content, review.hunks, review.decisions)
  writeToEditor(rebuilt)
  if (review.source === 'harness') {
    // Disk still holds the agent's version, so write the reviewed text there.
    await putFileContent(review.filePath, rebuilt)
    s.editor?.commands.clearAiHighlight()
    s.setAiPendingEdit(null)
  } else {
    // Manual review: the store already has the new text; use SimpleEditor's
    // registered save path (it knows prompts vs workspace files). A legacy
    // non-harness preview belongs to the old text and would be saved instead,
    // so clear it before saving the reviewed version.
    const pending = s.aiPendingEdit
    if (pending && pending.filePath === review.filePath && !pending.harness) {
      s.setAiPendingEdit(null)
      s.editor?.commands.clearAiHighlight()
    }
    const save = s.saveActiveFile
    if (save) await save()
  }
  useReviewStore.getState().closeReview(review.key)
  useReviewStore.getState().markReviewed(review.key, countReview(review.hunks, review.decisions))
  return true
}

/** Decide one hunk. The document is rebuilt on every decision; the write happens when none remain. */
export async function applyHunkDecision(
  key: string,
  hunkId: string,
  decision: DecisionMap[string]['decision'],
  extras: { editedContent?: string; comment?: string } = {},
): Promise<boolean> {
  const review = useReviewStore.getState().reviews[key]
  if (!review || review.filePath !== useEditorStore.getState().currentFilePath) return false
  const decisions = withDecision(review.decisions, hunkId, { decision, ...extras })
  const next = { ...review, decisions }
  useReviewStore.getState().updateReview(key, { decisions })
  if (countReview(review.hunks, decisions).remaining === 0) {
    return await commitReview(next)
  }
  const rebuilt = rebuildDocument(useEditorStore.getState().content, review.hunks, decisions)
  writeToEditor(rebuilt)
  // Hunk regions are positions in the current text; after a decision they
  // move. Re-diff against the fixed base so the next decision targets the
  // right lines. Hunk ids stay stable, so earlier decisions survive.
  const hunks = diffHunks(review.baseContent, rebuilt)
  useReviewStore.getState().updateReview(key, { hunks, decisions: reconcileDecisions(hunks, decisions) })
  return false
}

// Accept / Reject for harness runs. Returns true if handled (harness pending
// edit present), false to fall back to the legacy API-mode path.
export async function resolveHarnessReview(accept: boolean): Promise<boolean> {
  const s = useEditorStore.getState()
  const pending = s.aiPendingEdit
  if (!pending?.harness || !s.currentFilePath) return false
  if (pending.filePath !== s.currentFilePath) {
    // Belongs to another file: never write its text here.
    s.editor?.commands.clearAiHighlight()
    s.setAiPendingEdit(null)
    useReviewStore.getState().discardReviewForPath(pending.filePath)
    return true
  }

  const key = reviewKey(currentWorkspace(), pending.filePath, pending.previousContent)
  const review = useReviewStore.getState().reviews[key]
  if (review && review.hunks.length > 0) {
    const decisions: DecisionMap = {}
    for (const hunk of review.hunks) {
      decisions[hunk.id] = { id: hunk.id, decision: accept ? 'accepted' : 'rejected' }
    }
    await commitReview({ ...review, decisions })
    return true
  }

  // Legacy fallback (no structured review, e.g. an agent left the file
  // unchanged): keep the original whole-run accept/reject semantics.
  if (accept) {
    await putFileContent(s.currentFilePath, s.content)
  } else {
    const dropped = new Set(pending.aiChangedIdx || [])
    const current = splitParas(s.content)
    const rejected = current.filter((_, i) => !dropped.has(i)).join('\n\n')
    setEditorContent(rejected)
    await putFileContent(s.currentFilePath, rejected)
  }
  s.editor?.commands.clearAiHighlight()
  s.setAiPendingEdit(null)
  return true
}
