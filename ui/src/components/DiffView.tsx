import { useEffect, useMemo, useState } from 'react'
import { Check, Pencil, X } from 'lucide-react'
import {
  type DiffHunk,
  countReview,
  decisionFor,
  diffHunks,
  reviewKey,
  splitLines,
} from '../lib/diffReview'
import { applyHunkDecision } from '../lib/applyHarnessResult'
import { useReviewStore } from '../stores/reviewStore'
import { useSettingsStore } from '../stores/settingsStore'
import { toast } from '../stores/toastStore'

interface DiffViewProps {
  filePath: string
  baseContent: string
  baseLabel: string
  content: string
  onClose: () => void
  onOpenReview?: () => void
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
 * removed struck through), instead of detached hunk snippets. When an AI
 * review is active for this file, Accept / Reject / Edit sit inline at each
 * change; a manual diff is read-only.
 */
export function DiffView({ filePath, baseContent, baseLabel, content, onClose, onOpenReview }: DiffViewProps) {
  const previewHunks = useMemo(() => diffHunks(baseContent, content), [baseContent, content])
  const name = filePath.includes('/') ? filePath.slice(filePath.lastIndexOf('/') + 1) : filePath

  const workspace = useSettingsStore((s) => s.settings?.linked_workspace_dir ?? null)
  const key = useMemo(
    () => reviewKey(workspace, filePath, baseContent),
    [workspace, filePath, baseContent]
  )
  const review = useReviewStore((s) => s.reviews[key])
  const [busy, setBusy] = useState(false)

  const hunks = review?.hunks ?? previewHunks
  const counts = review
    ? countReview(review.hunks, review.decisions)
    : countReview(previewHunks, {})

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
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-[var(--bg)] animate-fade-in">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-[var(--border-subtle)] shrink-0">
        <button
          onClick={onClose}
          aria-label="Back to editing"
          className="flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] cursor-pointer"
        >
          <X size={13} />
        </button>
        <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-secondary)]" title={filePath}>
          <b className="font-medium text-[var(--text)]">{name}</b>
        </span>
        <span className="rounded-[6px] bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
          vs {baseLabel}
        </span>
        <span className="flex-1" />
        <span className="font-mono text-[11px]" aria-label={`${counts.added} additions, ${counts.removed} deletions`}>
          <b className="text-[var(--dr-add-ink)]">+{counts.added}</b>
          <span className="mx-1 text-[var(--text-muted)]">·</span>
          <b className="text-[var(--dr-del-ink)]">−{counts.removed}</b>
        </span>
        {review ? (
          <span className="text-[10px] text-[var(--text-muted)]">
            {counts.decided}/{counts.total} decided
          </span>
        ) : onOpenReview && (
          <button
            onClick={onOpenReview}
            aria-label="Review these changes hunk by hunk"
            className="rounded-[6px] border border-[var(--border-subtle)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] cursor-pointer"
          >
            Review changes
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="dv-prose">
          {segments.length === 0 ? (
            <p className="dv-empty">No differences against {baseLabel.toLowerCase()}.</p>
          ) : (
            segments.map((seg, i) => seg.kind === 'equal' ? (
              <div key={`eq-${i}`}>
                {seg.lines.map((line, j) => (
                  <p key={j} className="dv-line is-ctx">{line || '\u00a0'}</p>
                ))}
              </div>
            ) : (
              <div key={seg.hunk.id} className="dv-change">
                {seg.hunk.baseLines.map((line, j) => (
                  <p key={`del-${j}`} className="dv-line is-del">{line || '\u00a0'}</p>
                ))}
                {seg.hunk.currentLines.map((line, j) => (
                  <p key={`add-${j}`} className="dv-line is-add">{line || '\u00a0'}</p>
                ))}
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
