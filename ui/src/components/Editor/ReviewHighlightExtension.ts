import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { DecorationSet } from '@tiptap/pm/view'
import type { ReviewState } from '../../lib/diffReview'
import { applyHunkDecision, refreshReviewHunks } from '../../lib/applyHarnessResult'
import { buildReviewDecorations, findHunkIdByGroupKey } from '../../lib/reviewDecorations'
import { useEditorStore } from '../../stores/editorStore'
import { useReviewStore } from '../../stores/reviewStore'
import { toast } from '../../stores/toastStore'

export const reviewHighlightPluginKey = new PluginKey('reviewHighlights')

interface MarkdownStorageLike {
  markdown: { getMarkdown: () => string }
}

function activeReview(): ReviewState | null {
  const editorState = useEditorStore.getState()
  if (!editorState.diffMode || !editorState.currentFilePath) return null
  const reviews = useReviewStore.getState()
  const review = reviews.activeKey ? reviews.reviews[reviews.activeKey] : null
  return review && review.filePath === editorState.currentFilePath ? review : null
}

async function handleDecide(hunkId: string, decision: 'accepted' | 'rejected'): Promise<void> {
  const review = activeReview()
  const editor = useEditorStore.getState().editor
  if (!review || !editor || editor.isDestroyed) return
  const storage = editor.storage as unknown as MarkdownStorageLike
  // Reconcile hunks against the live document first (manual edits may have
  // shifted lines); hunk ids are base-stable, so the clicked id stays valid.
  const markdown = storage.markdown ? storage.markdown.getMarkdown() : useEditorStore.getState().content
  refreshReviewHunks(review.key, review.baseContent, markdown)
  try {
    await applyHunkDecision(review.key, hunkId, decision)
  } catch (err) {
    console.error('Failed to apply review decision:', err)
    toast.error('Could not save the reviewed changes — nothing was lost.')
  }
}

/** Fallback for groups whose hunk only exists after re-diffing the live doc
 *  (e.g. a paragraph edited mid-review): refresh, resolve by content, decide. */
async function handleDecideGroup(groupKey: string, decision: 'accepted' | 'rejected'): Promise<void> {
  const review = activeReview()
  const editor = useEditorStore.getState().editor
  if (!review || !editor || editor.isDestroyed) return
  const storage = editor.storage as unknown as MarkdownStorageLike
  const markdown = storage.markdown ? storage.markdown.getMarkdown() : useEditorStore.getState().content
  refreshReviewHunks(review.key, review.baseContent, markdown)
  const fresh = useReviewStore.getState().reviews[review.key]
  if (!fresh) return
  const hunkId = findHunkIdByGroupKey(fresh, groupKey)
  if (!hunkId) return
  await handleDecide(hunkId, decision)
}

/**
 * Track-changes presentation layer over the live editor. Decorations are
 * mapped through every transaction (never lagging behind typing) and fully
 * recomputed on document changes and on explicit `refresh` meta actions
 * (baseline/review switches). Ghosts and actions are widgets — never part
 * of the document, selection, or serialization.
 */
export const ReviewHighlightExtension = Extension.create({
  name: 'reviewHighlights',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: reviewHighlightPluginKey,
        state: {
          init() {
            return DecorationSet.empty
          },
          apply(tr, oldState) {
            const meta = tr.getMeta(reviewHighlightPluginKey) as { action?: string } | undefined
            if (!tr.docChanged && meta?.action !== 'refresh') {
              return oldState.map(tr.mapping, tr.doc)
            }
            const review = activeReview()
            if (!review) return DecorationSet.empty
            return buildReviewDecorations(tr.doc, review, { onDecide: handleDecide, onDecideGroup: handleDecideGroup })
          },
        },
        props: {
          decorations(state) {
            return this.getState(state)
          },
        },
      }),
    ]
  },
})
