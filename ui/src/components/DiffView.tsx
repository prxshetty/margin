import { useEffect, useMemo, useState } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import {
  type DiffHunk,
  decisionFor,
  diffHunks,
  reviewKey,
  splitLines,
} from '../lib/diffReview'
import { applyHunkDecision, refreshReviewHunks, writeToEditor } from '../lib/applyHarnessResult'
import { useReviewStore } from '../stores/reviewStore'
import { useSettingsStore } from '../stores/settingsStore'
import { toast } from '../stores/toastStore'

interface DiffViewProps {
  filePath: string
  baseContent: string
  loading?: boolean
  content: string
  onClose: () => void
}

const DECISION_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  rejected: 'Rejected',
  edited: 'Edited',
}

type Segment =
  | { kind: 'equal'; lines: string[] }
  | { kind: 'change'; hunk: DiffHunk }

/**
 * Full-pane diff mode, VS Code style for prose: the whole manuscript stays in
 * place and changes are colored passages inside it (added highlighted,
 * removed struck through). Unchanged/added passages are click-to-edit so a
 * writer can keep writing here; removed passages are read-only ghosts. When
 * an AI review is active, Accept / Reject / Edit sit inline at each change
 * instead of paragraph editing.
 */
export function DiffView({ filePath, baseContent, loading, content, onClose }: DiffViewProps) {
  const previewHunks = useMemo(() => diffHunks(baseContent, content), [baseContent, content])

  const workspace = useSettingsStore((s) => s.settings?.linked_workspace_dir ?? null)
  const key = useMemo(
    () => reviewKey(workspace, filePath, baseContent),
    [workspace, filePath, baseContent]
  )
  const review = useReviewStore((s) => s.reviews[key])
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ curIdx: number; draft: string } | null>(null)

  const hunks = review?.hunks ?? previewHunks
  // Walk the baseline once, interleaving unchanged stretches with changes, so
  // the reader keeps their place in the document between hunks.
  const segments = useMemo<Segment[]>(() => {
    const baseLines = splitLines(baseContent)
    const out: Segment[] = []
    let cursor = 0
    for (const hunk of hunks) {
      if (hunk.baseStart > cursor) {
        out.push({ kind: 'equal', lines: baseLines.slice(cursor, hunk.baseStart) })
      }
      out.push({ kind: 'change', hunk })
      cursor = hunk.baseEnd
    }
    if (cursor < baseLines.length) {
      out.push({ kind: 'equal', lines: baseLines.slice(cursor) })
    }
    return out
  }, [baseContent, hunks])

  const commitEdit = (curIdx: number, draft: string) => {
    const lines = splitLines(content)
    lines.splice(curIdx, 1, ...draft.split('\n'))
    const next = lines.join('\n')
    writeToEditor(next)
    // Editing an unchanged passage creates a change: re-diff so the review
    // gains a pending hunk for it instead of silently diverging.
    if (review) refreshReviewHunks(review.key, review.baseContent, next)
    setEditing(null)
  }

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // The commit popup consumes the first Escape; diff exits on the next.
      if ((e.target as HTMLElement | null)?.closest?.('input[aria-label="Commit message"]')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  // Index into the current document lines, in render order. Unchanged and
  // added lines consume an index; removed (ghost) lines do not.
  let curIdx = 0
  const renderLine = (kind: 'ctx' | 'add' | 'del', text: string, lineKey: string) => {
    const idx = kind === 'del' ? null : curIdx++
    // Unchanged passages stay editable even in review mode; added passages
    // go through the hunk Edit button while a review is active.
    const lineEditable = !loading && idx !== null && (kind === 'ctx' || !review)
    if (lineEditable && editing?.curIdx === idx) {
      return (
        <div key={lineKey} className="dv-edit">
          <textarea
            className="dv-edit-input"
            aria-label="Edit this passage"
            value={editing.draft}
            autoFocus
            onChange={(e) => setEditing({ curIdx: idx, draft: e.target.value })}
            rows={Math.max(2, Math.min(8, editing.draft.split('\n').length))}
          />
          <div className="dv-edit-actions">
            <button type="button" className="dv-btn dv-btn-accept" onClick={() => commitEdit(idx, editing.draft)}>
              Done
            </button>
            <button type="button" className="dv-btn" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </div>
      )
    }
    return (
      <p
        key={lineKey}
        className={`dv-line is-${kind}${lineEditable ? ' is-editable' : ''}`}
        onClick={lineEditable ? () => setEditing({ curIdx: idx, draft: text }) : undefined}
        title={lineEditable ? 'Click to edit in diff view' : undefined}
      >
        {text || '\u00a0'}
      </p>
    )
  }

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-[var(--bg)] animate-fade-in">
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="dv-prose">
          {segments.length === 0 ? (
            <p className="dv-empty">No differences.</p>
          ) : (
            segments.map((seg, i) => seg.kind === 'equal' ? (
              <div key={`eq-${i}`}>
                {seg.lines.map((line, j) => renderLine('ctx', line, `eq-${i}-${j}`))}
              </div>
            ) : (
              <div key={seg.hunk.id} className="dv-change">
                {seg.hunk.baseLines.map((line, j) => renderLine('del', line, `del-${j}`))}
                {seg.hunk.currentLines.map((line, j) => renderLine('add', line, `add-${j}`))}
                {review && (
                  <HunkDecisionRow
                    hunk={seg.hunk}
                    decision={decisionFor(review.decisions, seg.hunk.id)}
                    busy={busy}
                    onDecide={decide}
                  />
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function HunkDecisionRow({ hunk, decision, busy, onDecide }: {
  hunk: DiffHunk
  decision: string
  busy: boolean
  onDecide: (hunk: DiffHunk, decision: 'accepted' | 'rejected' | 'edited', editedContent?: string) => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => hunk.currentLines.join('\n'))

  return (
    <div className="dv-actions">
      {decision === 'pending' ? (
        <>
          <button
            type="button"
            className="dv-btn dv-btn-accept"
            disabled={busy}
            aria-label={`Accept these changes (${hunk.header})`}
            onClick={() => { void onDecide(hunk, 'accepted') }}
          >
            <Check size={11} strokeWidth={2.5} aria-hidden="true" />
            Accept
          </button>
          <button
            type="button"
            className="dv-btn dv-btn-reject"
            disabled={busy}
            aria-label={`Reject these changes (${hunk.header})`}
            onClick={() => { void onDecide(hunk, 'rejected') }}
          >
            <X size={11} strokeWidth={2.5} aria-hidden="true" />
            Reject
          </button>
          <button
            type="button"
            className="dv-btn"
            disabled={busy}
            aria-label={`Edit these changes (${hunk.header})`}
            aria-expanded={editing}
            onClick={() => { setDraft(hunk.currentLines.join('\n')); setEditing((v) => !v) }}
          >
            <Pencil size={11} strokeWidth={2} aria-hidden="true" />
            Edit
          </button>
        </>
      ) : (
        <span className="dv-chip">{DECISION_LABEL[decision] ?? decision}</span>
      )}
      {editing && decision === 'pending' && (
        <div className="dv-edit">
          <textarea
            className="dv-edit-input"
            aria-label={`Edited text (${hunk.header})`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={Math.max(2, Math.min(8, draft.split('\n').length))}
          />
          <div className="dv-edit-actions">
            <button
              type="button"
              className="dv-btn dv-btn-accept"
              disabled={busy}
              onClick={() => { setEditing(false); void onDecide(hunk, 'edited', draft) }}
            >
              Save edit
            </button>
            <button type="button" className="dv-btn" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}
