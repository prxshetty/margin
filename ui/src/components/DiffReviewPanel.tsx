import { Fragment, useEffect, useMemo, useState } from 'react'
import { Check, ChevronRight, Pencil, X } from 'lucide-react'
import { useEditorStore } from '../stores/editorStore'
import { useSettingsStore } from '../stores/settingsStore'
import { useReviewStore } from '../stores/reviewStore'
import { toast } from '../stores/toastStore'
import {
  type DecisionMap,
  type DiffHunk,
  type ReviewCounts,
  countReview,
  decisionFor,
  diffHunks,
  reviewKey,
} from '../lib/diffReview'
import {
  applyHunkDecision,
  openReviewFor,
  refreshReviewHunks,
} from '../lib/applyHarnessResult'

interface RenderLine {
  key: string
  kind: 'ctx' | 'del' | 'add'
  text: string
  oldNo: number | null
  newNo: number | null
}

function hunkLines(hunk: DiffHunk): RenderLine[] {
  const lines: RenderLine[] = []
  hunk.contextBefore.forEach((text, i) => lines.push({
    key: `cb-${i}`, kind: 'ctx', text,
    oldNo: hunk.oldStart - hunk.contextBefore.length + i,
    newNo: hunk.newStart - hunk.contextBefore.length + i,
  }))
  hunk.baseLines.forEach((text, i) => lines.push({
    key: `b-${i}`, kind: 'del', text, oldNo: hunk.oldStart + i, newNo: null,
  }))
  hunk.currentLines.forEach((text, i) => lines.push({
    key: `c-${i}`, kind: 'add', text, oldNo: null, newNo: hunk.newStart + i,
  }))
  hunk.contextAfter.forEach((text, i) => lines.push({
    key: `ca-${i}`, kind: 'ctx', text,
    oldNo: hunk.oldStart + hunk.baseLines.length + i,
    newNo: hunk.newStart + hunk.currentLines.length + i,
  }))
  return lines
}

const DECISION_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  edited: 'Edited',
}

function HunkRow({ hunk, decisions, busy, onDecide, onComment }: {
  hunk: DiffHunk
  decisions: DecisionMap
  busy: boolean
  onDecide: (hunk: DiffHunk, decision: 'accepted' | 'rejected' | 'edited', editedContent?: string) => void
  onComment: (hunkId: string, comment: string) => void
}) {
  const decision = decisionFor(decisions, hunk.id)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => hunk.currentLines.join('\n'))
  const lines = hunkLines(hunk)
  const threadAfter = lines.findIndex((line) => line.kind !== 'ctx')

  return (
    <section
      className="dr-hunk"
      tabIndex={0}
      aria-label={`Hunk ${hunk.header}${hunk.section ? `, ${hunk.section}` : ''}: ${hunk.removed} lines removed, ${hunk.added} lines added. ${DECISION_LABEL[decision] || 'Pending'}`}
    >
      <div className="dr-hunk-head">
        <span>{hunk.header}</span>
        {hunk.section && <em className="dr-sig">{hunk.section}</em>}
      </div>
      <div className="dr-lines">
        {lines.map((line, i) => (
          <Fragment key={`${hunk.id}-${line.key}`}>
            <div className={`dr-line is-${line.kind}`}>
              <i aria-hidden="true">{line.oldNo ?? ''}</i>
              <i aria-hidden="true">{line.newNo ?? ''}</i>
              <span className="dr-code">{line.text || '\u00a0'}</span>
            </div>
            {i === threadAfter && (
              <div className="dr-thread">
                <div className="dr-by">
                  <span className="dr-avatar" aria-hidden="true">AI</span>
                  <span className="dr-name">AI suggestion</span>
                  <span className="dr-time">now</span>
                  <span className="dr-spacer" />
                  <span className="dr-act">
                    {decision === 'pending' ? (
                      <>
                        <button
                          type="button"
                          className="dr-action dr-accept"
                          disabled={busy}
                          aria-label={`Accept suggestion for hunk ${hunk.header}`}
                          onClick={() => onDecide(hunk, 'accepted')}
                        >
                          <Check size={11} strokeWidth={2.5} aria-hidden="true" />
                          Accept suggestion
                        </button>
                        <button
                          type="button"
                          className="dr-action dr-reject"
                          disabled={busy}
                          aria-label={`Reject suggestion for hunk ${hunk.header}`}
                          onClick={() => onDecide(hunk, 'rejected')}
                          title="Reject"
                        >
                          <X size={12} strokeWidth={2.5} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="dr-action dr-edit-toggle"
                          disabled={busy}
                          aria-label={`Edit suggestion for hunk ${hunk.header}`}
                          aria-expanded={editing}
                          onClick={() => { setDraft(decisions[hunk.id]?.editedContent ?? hunk.currentLines.join('\n')); setEditing((v) => !v) }}
                          title="Edit suggestion"
                        >
                          <Pencil size={11} strokeWidth={2} aria-hidden="true" />
                        </button>
                      </>
                    ) : (
                      <span className={`dr-chip is-${decision}`}>
                        {decision === 'accepted' && <Check size={11} strokeWidth={2.5} aria-hidden="true" />}
                        {decision === 'rejected' && <X size={11} strokeWidth={2.5} aria-hidden="true" />}
                        {decision === 'edited' && <Pencil size={10} strokeWidth={2} aria-hidden="true" />}
                        {DECISION_LABEL[decision]}
                      </span>
                    )}
                  </span>
                </div>
                {editing ? (
                  <div className="dr-edit">
                    <textarea
                      className="dr-edit-input"
                      aria-label={`Edited text for hunk ${hunk.header}`}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={Math.max(2, Math.min(8, draft.split('\n').length))}
                    />
                    <div className="dr-edit-actions">
                      <button
                        type="button"
                        className="dr-action dr-accept"
                        disabled={busy}
                        onClick={() => { setEditing(false); onDecide(hunk, 'edited', draft) }}
                      >
                        Save edit
                      </button>
                      <button type="button" className="dr-action dr-quiet" onClick={() => setEditing(false)}>Cancel</button>
                    </div>
                  </div>
                ) : (
                  <input
                    className="dr-comment"
                    type="text"
                    placeholder="Add a review comment…"
                    aria-label={`Comment on hunk ${hunk.header}`}
                    defaultValue={decisions[hunk.id]?.comment ?? ''}
                    disabled={decision !== 'pending' || busy}
                    onChange={(e) => onComment(hunk.id, e.target.value)}
                  />
                )}
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </section>
  )
}

function StatBar({ added, removed }: { added: number; removed: number }) {
  const total = added + removed
  const addBlocks = total === 0 ? 3 : Math.max(1, Math.min(4, Math.round((added / total) * 5)))
  return (
    <span className="dr-bar" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => <i key={i} className={i < addBlocks ? 'is-add' : 'is-del'} />)}
    </span>
  )
}

export function DiffReviewPanel() {
  const currentFilePath = useEditorStore((s) => s.currentFilePath)
  const content = useEditorStore((s) => s.content)
  const diffBaseContent = useEditorStore((s) => s.diffBaseContent)
  const aiPendingEdit = useEditorStore((s) => s.aiPendingEdit)
  const workspace = useSettingsStore((s) => s.settings?.linked_workspace_dir ?? null)
  const reviews = useReviewStore((s) => s.reviews)
  const activeKey = useReviewStore((s) => s.activeKey)
  const lastReviewed = useReviewStore((s) => s.lastReviewed)
  const closeReview = useReviewStore((s) => s.closeReview)

  // A review opens expanded; collapsing is remembered per review key. Deriving
  // `open` avoids an effect that sets state during render's commit phase.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)

  const belongsHere = aiPendingEdit && aiPendingEdit.filePath === currentFilePath
  const baseContent = belongsHere ? aiPendingEdit!.previousContent : diffBaseContent
  const key = currentFilePath && baseContent !== null && baseContent !== undefined
    ? reviewKey(workspace, currentFilePath, baseContent)
    : null
  const review = key ? reviews[key] : null

  const previewHunks = useMemo(
    () => baseContent !== null && baseContent !== undefined ? diffHunks(baseContent, content) : [],
    [baseContent, content],
  )
  const counts: ReviewCounts = review
    ? countReview(review.hunks, review.decisions)
    : countReview(previewHunks, {})
  const hunks = review?.hunks ?? previewHunks
  const reviewedForBase = Boolean(key && lastReviewed?.key === key)
  const shownCounts = reviewedForBase && !review ? lastReviewed!.counts : counts
  const open = Boolean(review && !collapsed[review.key])

  // A different file, workspace, or base means a different review. Never let
  // decisions from the old context follow the user to the new one.
  useEffect(() => {
    if (!activeKey) return
    const active = reviews[activeKey]
    if (active && (!key || active.key !== key)) closeReview(active.key)
  }, [activeKey, reviews, key, closeReview])

  // The document can be edited while a review is open. Re-diff against the
  // fixed base and drop decisions for hunks that no longer exist.
  useEffect(() => {
    if (!review || baseContent === null || baseContent === undefined) return
    refreshReviewHunks(review.key, baseContent, content)
  }, [review, baseContent, content])

  const decide = async (hunk: DiffHunk, decision: 'accepted' | 'rejected' | 'edited', editedContent?: string) => {
    if (!review || busy) return
    setBusy(true)
    try {
      await applyHunkDecision(review.key, hunk.id, decision, editedContent !== undefined ? { editedContent } : {})
    } catch (err) {
      console.error('Failed to apply review decision:', err)
      toast.error('Could not save the reviewed changes — nothing was lost.')
    } finally {
      setBusy(false)
    }
  }

  const comment = (hunkId: string, text: string) => {
    if (!review) return
    useReviewStore.getState().updateReview(review.key, {
      decisions: { ...review.decisions, [hunkId]: { id: hunkId, decision: decisionFor(review.decisions, hunkId), comment: text } },
    })
  }

  const startManual = () => {
    if (!currentFilePath || baseContent === null || baseContent === undefined) return
    openReviewFor(currentFilePath, baseContent, content, 'manual')
  }

  const path = currentFilePath ?? ''
  const dir = path.includes('/') ? `${path.slice(0, path.lastIndexOf('/') + 1)}` : ''
  const file = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path

  return (
    <div className="dr-root">
      {(review || hunks.length > 0 || reviewedForBase) && (
        <div className="dr-affordance">
          <button
            type="button"
            className="dr-toggle"
            aria-expanded={open && Boolean(review)}
            aria-controls="diff-review-panel"
            onClick={() => review
              ? setCollapsed((c) => ({ ...c, [review.key]: !c[review.key] }))
              : startManual()}
          >
            <ChevronRight size={12} className={`dr-chevron ${open && review ? 'is-open' : ''}`} aria-hidden="true" />
            <span className="dr-title">Review diff</span>
            <span className="dr-stat" aria-label={`${shownCounts.added} additions, ${shownCounts.removed} deletions`}>
              <b className="is-add">+{shownCounts.added}</b>
              <b className="is-del">−{shownCounts.removed}</b>
              <StatBar added={shownCounts.added} removed={shownCounts.removed} />
            </span>
            <span className="dr-hunk-count">{shownCounts.decided}/{shownCounts.total} hunks</span>
          </button>
          {reviewedForBase && !review && <span className="dr-reviewed">Reviewed</span>}
          {review?.source === 'harness' && <span className="dr-pending">AI edit pending</span>}
        </div>
      )}

      {review && open && (
        <div id="diff-review-panel" className="dr-card">
          <div className="dr-head">
            <span className="dr-repo">margin</span>
            <span className="dr-slash" aria-hidden="true">/</span>
            <span className="dr-path" title={path}>
              {dir && <span className="dr-dir">{dir}</span>}
              <b>{file}</b>
            </span>
            <span className="dr-spacer" />
            <span className="dr-stat" aria-label={`${counts.added} additions, ${counts.removed} deletions`}>
              <b className="is-add">+{counts.added}</b>
              <b className="is-del">−{counts.removed}</b>
              <StatBar added={counts.added} removed={counts.removed} />
            </span>
          </div>
          <div className="dr-scroll">
            {hunks.map((hunk) => (
              <HunkRow
                key={hunk.id}
                hunk={hunk}
                decisions={review.decisions}
                busy={busy}
                onDecide={decide}
                onComment={comment}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
