import { useMemo } from 'react'
import { X } from 'lucide-react'
import { countReview, diffHunks } from '../lib/diffReview'

interface DiffViewProps {
  filePath: string
  baseContent: string
  baseLabel: string
  content: string
  onClose: () => void
  onOpenReview?: () => void
}

/** Read-only, discoverable diff of the open document against its baseline. */
export function DiffView({ filePath, baseContent, baseLabel, content, onClose, onOpenReview }: DiffViewProps) {
  const hunks = useMemo(() => diffHunks(baseContent, content), [baseContent, content])
  const counts = useMemo(() => countReview(hunks, {}), [hunks])
  const dir = filePath.includes('/') ? `${filePath.slice(0, filePath.lastIndexOf('/') + 1)}` : ''
  const name = filePath.includes('/') ? filePath.slice(filePath.lastIndexOf('/') + 1) : filePath

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-[var(--bg-editor)]/70 backdrop-blur-[2px] animate-fade-in">
      <div className="w-full max-w-[760px] max-h-full flex flex-col overflow-hidden rounded-[14px] border border-[var(--border-subtle)] bg-[var(--bg)] select-text">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-[var(--border-subtle)] shrink-0">
          <span className="text-[11px] text-[var(--text-muted)]">margin</span>
          <span className="text-[11px] text-[var(--text-muted)]">/</span>
          <span className="min-w-0 truncate font-mono text-[11px] text-[var(--text-secondary)]" title={filePath}>
            <span>{dir}</span><b className="font-medium text-[var(--text)]">{name}</b>
          </span>
          <span className="ml-1 rounded-[6px] bg-[var(--bg-hover)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)]">
            {baseLabel}
          </span>
          <span className="flex-1" />
          <span className="font-mono text-[11px]">
            <b className="text-[var(--dr-add-ink)]">+{counts.added}</b>
            <span className="mx-1 text-[var(--text-muted)]">·</span>
            <b className="text-[var(--dr-del-ink)]">−{counts.removed}</b>
          </span>
          <span className="text-[10px] text-[var(--text-muted)]">{counts.total} hunks</span>
          <button
            onClick={onClose}
            aria-label="Close diff view"
            data-tip="Close diff view"
            className="ml-1 flex h-6 w-6 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>

        <div className="dr-scroll flex-1 min-h-0 overflow-y-auto">
          {hunks.length === 0 ? (
            <p className="px-4 py-8 text-center text-[11px] text-[var(--text-muted)]">
              No differences against {baseLabel.toLowerCase()}.
            </p>
          ) : (
            hunks.map((hunk) => {
              const ctxBefore = Math.max(1, hunk.oldStart - hunk.contextBefore.length)
              const ctxAfterOld = hunk.oldStart + hunk.baseLines.length
              const ctxAfterNew = hunk.newStart + hunk.currentLines.length
              return (
                <div key={hunk.id} className="dr-hunk">
                  <div className="dr-hunk-head">
                    <span>{hunk.header}</span>
                    <em className="dr-sig">{hunk.section}</em>
                  </div>
                  {hunk.contextBefore.map((line, i) => (
                    <div key={`cb-${i}`} className="dr-line is-ctx">
                      <i>{ctxBefore + i}</i><i>{ctxBefore + i}</i>
                      <span className="dr-code">{line}</span>
                    </div>
                  ))}
                  {hunk.baseLines.map((line, i) => (
                    <div key={`del-${i}`} className="dr-line is-del">
                      <i>{hunk.oldStart + i}</i><i />
                      <span className="dr-code">{line}</span>
                    </div>
                  ))}
                  {hunk.currentLines.map((line, i) => (
                    <div key={`add-${i}`} className="dr-line is-add">
                      <i /><i>{hunk.newStart + i}</i>
                      <span className="dr-code">{line}</span>
                    </div>
                  ))}
                  {hunk.contextAfter.map((line, i) => (
                    <div key={`ca-${i}`} className="dr-line is-ctx">
                      <i>{ctxAfterOld + i}</i><i>{ctxAfterNew + i}</i>
                      <span className="dr-code">{line}</span>
                    </div>
                  ))}
                </div>
              )
            })
          )}
        </div>

        <div className="flex items-center gap-2 px-4 py-2.5 border-t border-[var(--border-subtle)] shrink-0 text-[10px] text-[var(--text-muted)]">
          <span className="flex-1">Read-only comparison. Use Stage / Unstage / Restore in the file sidebar to act.</span>
          {onOpenReview && (
            <button
              onClick={onOpenReview}
              data-tip="Open hunk-by-hunk review in the AI panel"
              className="rounded-[6px] border border-[var(--border-subtle)] px-2 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-heading)] cursor-pointer"
            >
              Open in review
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
