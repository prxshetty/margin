import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { applyHarnessResult, applyHunkDecision, openReviewFor, resolveHarnessReview } from '../applyHarnessResult'
import { refuseWhileAiBusy, savableContent } from '../aiRunGuard'
import { useEditorStore, type FileEntry } from '../../stores/editorStore'
import { useReviewStore } from '../../stores/reviewStore'
import { countReview } from '../diffReview'
import { normalizeMarkdownText } from '../workspaceStatus'

const A = 'chapters/a.md'
const entry = (path: string, content: string): FileEntry => ({ name: path, path, content, originalContent: content })

let puts: string[] = []
const originalFetch = globalThis.fetch

function installFetch(diskContent: string) {
  puts = []
  globalThis.fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') puts.push(String(init.body))
    return {
      ok: true,
      status: 200,
      json: async () => ({ content: diskContent }),
    } as Response
  }) as typeof fetch
}

beforeEach(() => {
  useEditorStore.setState({
    currentFilePath: A,
    content: 'a\nb\nc\nd',
    aiPendingEdit: null,
    aiRun: null,
    editor: null,
    openedFiles: [entry(A, 'a\nb\nc\nd')],
    saveActiveFile: null,
  })
  useReviewStore.setState({ reviews: {}, activeKey: null, lastReviewed: null })
})

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('hunk-level harness review', () => {
  it('opens a review, keeps the guard during partial decisions, then writes the result', async () => {
    installFetch('a\nB\nc\nD')
    await applyHarnessResult('a\nb\nc\nd', 'claude', A)

    const review = Object.values(useReviewStore.getState().reviews)[0]
    expect(review).toBeDefined()
    expect(review.hunks).toHaveLength(2)
    expect(refuseWhileAiBusy()).toBe(true)
    expect(savableContent(A)).toBeNull()

    // One decision: document changes, but the pending edit stays for the guard.
    const committed = await applyHunkDecision(review.key, review.hunks[0].id, 'accepted')
    expect(committed).toBe(false)
    // Undecided hunks keep their current text; only the decided hunk changed.
    expect(useEditorStore.getState().content).toBe('a\nB\nc\nD')
    expect(useEditorStore.getState().aiPendingEdit).not.toBeNull()
    expect(refuseWhileAiBusy()).toBe(true)
    expect(puts).toHaveLength(0)

    const next = useReviewStore.getState().reviews[review.key]
    expect(countReview(next.hunks, next.decisions)).toMatchObject({ total: 2, decided: 1 })

    // Final decision: write through the existing save path, then release guard.
    const last = next.hunks.find((h) => !next.decisions[h.id])!
    expect(await applyHunkDecision(review.key, last.id, 'rejected')).toBe(true)
    expect(puts).toEqual([JSON.stringify({ content: 'a\nB\nc\nd' })])
    expect(useEditorStore.getState().aiPendingEdit).toBeNull()
    expect(refuseWhileAiBusy()).toBe(false)
    expect(useReviewStore.getState().reviews[review.key]).toBeUndefined()
  })

  it('accepts every hunk when the inline widget resolves the review', async () => {
    installFetch('a\nB\nc\nD')
    await applyHarnessResult('a\nb\nc\nd', 'claude', A)
    const review = Object.values(useReviewStore.getState().reviews)[0]

    expect(await resolveHarnessReview(true)).toBe(true)
    expect(puts).toEqual([JSON.stringify({ content: 'a\nB\nc\nD' })])
    expect(useEditorStore.getState().aiPendingEdit).toBeNull()
    expect(useReviewStore.getState().reviews[review.key]).toBeUndefined()
  })

  it('writing an edited hunk is reflected in the document and the next diff', async () => {
    installFetch('a\nB\nc\nD')
    await applyHarnessResult('a\nb\nc\nd', 'claude', A)
    const review = Object.values(useReviewStore.getState().reviews)[0]

    await applyHunkDecision(review.key, review.hunks[0].id, 'edited', { editedContent: 'X' })
    expect(useEditorStore.getState().content).toBe('a\nX\nc\nD')

    const next = useReviewStore.getState().reviews[review.key]
    expect(next.decisions[review.hunks[0].id]).toMatchObject({ decision: 'edited', editedContent: 'X' })
    expect(next.hunks).toHaveLength(2)
    expect(useEditorStore.getState().aiPendingEdit).not.toBeNull()
  })

  it('rejecting a manual review against an empty base never deletes authored text', async () => {
    // New file with no staged/committed version: the empty base is synthetic,
    // so "restore to before" must not clear the page.
    useEditorStore.setState({ content: '# Hero\n\nfix this' })
    const review = openReviewFor(A, '', '# Hero\n\nfix this', 'manual')
    expect(review).not.toBeNull()
    expect(review!.hunks.length).toBeGreaterThan(0)

    for (const hunk of [...review!.hunks]) {
      await applyHunkDecision(review!.key, hunk.id, 'rejected')
    }
    expect(useEditorStore.getState().content).toBe('# Hero\n\nfix this')
  })
})

describe('hunk-level manual review', () => {
  const EDITED = 'a\nB\nc\nd'
  const BASE = 'a\nb\nc\nd'

  const openFile = () => useEditorStore.getState().openedFiles.find((f) => f.path === A)!
  const activeReview = (key: string) => useReviewStore.getState().reviews[key]

  /** Same contract as SimpleEditor's registered save: skip when clean, report failure as false. */
  async function saveIfDirty(): Promise<boolean> {
    const { content, markFileClean } = useEditorStore.getState()
    if (normalizeMarkdownText(content) === normalizeMarkdownText(openFile().originalContent ?? '')) return true
    const res = await fetch(`/api/workspace/files/${encodeURIComponent(A)}`, {
      method: 'PUT',
      body: JSON.stringify({ content }),
    })
    if (!res.ok) return false
    markFileClean(A, content)
    return true
  }

  /** The edited text is already saved; the review compares it with an older base. */
  function openManualReview(base: string, saved: string) {
    installFetch(saved)
    useEditorStore.setState({ content: saved, openedFiles: [entry(A, saved)], saveActiveFile: saveIfDirty })
    return openReviewFor(A, base, saved, 'manual')!
  }

  function failPuts() {
    globalThis.fetch = vi.fn(async () => ({ ok: false, status: 500 }) as Response) as typeof fetch
  }

  it('saves the restored text once when the only hunk is rejected', async () => {
    const review = openManualReview(BASE, EDITED)
    expect(review.hunks).toHaveLength(1)

    expect(await applyHunkDecision(review.key, review.hunks[0].id, 'rejected')).toBe(true)

    expect(puts).toEqual([JSON.stringify({ content: BASE })])
    expect(openFile()).toMatchObject({ content: BASE, originalContent: BASE })
    expect(activeReview(review.key)).toBeUndefined()
    expect(useReviewStore.getState().lastReviewed?.counts).toMatchObject({ total: 1, rejected: 1 })
  })

  it('does not write when every hunk is accepted and the text was already saved', async () => {
    const review = openManualReview(BASE, EDITED)
    expect(await applyHunkDecision(review.key, review.hunks[0].id, 'accepted')).toBe(true)
    expect(puts).toHaveLength(0)
  })

  it('keeps a partial decision dirty so any save before the last decision writes it', async () => {
    const review = openManualReview(BASE, 'a\nB\nc\nD')
    expect(review.hunks).toHaveLength(2)

    expect(await applyHunkDecision(review.key, review.hunks[0].id, 'rejected')).toBe(false)
    expect(openFile()).toMatchObject({ content: 'a\nb\nc\nD', originalContent: 'a\nB\nc\nD' })

    await saveIfDirty()
    expect(puts).toEqual([JSON.stringify({ content: 'a\nb\nc\nD' })])
  })

  it('keeps the review open and the text dirty when the save fails, and can be retried', async () => {
    // The restored region has more lines than the edit, so replaying a stale hunk would duplicate text.
    const base = 'a\nb1\nb2\nb3\nc'
    const edited = 'a\nB\nc'
    const review = openManualReview(base, edited)
    failPuts()

    await expect(applyHunkDecision(review.key, review.hunks[0].id, 'rejected')).rejects.toThrow('Failed to save')
    expect(useEditorStore.getState().content).toBe(base)
    expect(openFile().originalContent).toBe(edited)
    expect(activeReview(review.key)).toBeDefined()
    expect(useReviewStore.getState().lastReviewed).toBeNull()

    installFetch(edited)
    expect(await applyHunkDecision(review.key, review.hunks[0].id, 'rejected')).toBe(true)
    expect(puts).toEqual([JSON.stringify({ content: base })])
    expect(activeReview(review.key)).toBeUndefined()
  })
})
