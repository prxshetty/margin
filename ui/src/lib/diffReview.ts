// Hunk-level diff review, kept pure so it can be tested without the editor,
// the store, or the network. The base is the AI suggestion's own baseline
// (`aiPendingEdit.previousContent`, otherwise the staged/snapshot diff base);
// the other side is the text currently in the document.

export type ReviewDecision = 'pending' | 'accepted' | 'rejected' | 'edited'
export type ReviewSource = 'harness' | 'manual'

export interface HunkDecision {
  id: string
  decision: ReviewDecision
  /** Text the reviewer typed in place of the suggestion (decision 'edited'). */
  editedContent?: string
  comment?: string
}

export type DecisionMap = Record<string, HunkDecision>

export interface DiffHunk {
  /** Stable across re-renders: derived from base content + base position. */
  id: string
  tag: 'replace' | 'delete' | 'insert'
  baseStart: number
  baseEnd: number
  currentStart: number
  currentEnd: number
  baseLines: string[]
  currentLines: string[]
  contextBefore: string[]
  contextAfter: string[]
  oldStart: number
  newStart: number
  section: string
  header: string
  added: number
  removed: number
}

export interface ReviewState {
  key: string
  workspace: string
  filePath: string
  /** The fixed baseline. In-memory only; persistence stores just its hash. */
  baseContent: string
  baseHash: string
  source: ReviewSource
  hunks: DiffHunk[]
  decisions: DecisionMap
}

export interface ReviewCounts {
  total: number
  decided: number
  remaining: number
  added: number
  removed: number
  accepted: number
  rejected: number
  edited: number
}

/** Small, deterministic FNV-1a hash — enough to key a review, not for security. */
export function hashContent(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export const REVIEW_STORAGE_PREFIX = 'margin.review.v1.'

/** One key per workspace + file + exact base text: a base mismatch can never reuse old decisions. */
export function reviewKey(workspace: string | null | undefined, filePath: string, baseContent: string): string {
  return `${REVIEW_STORAGE_PREFIX}${workspace || ''}\u0000${filePath}\u0000${hashContent(baseContent)}`
}

export function splitLines(text: string): string[] {
  return text.replace(/\r\n/g, '\n').split('\n')
}

type Tag = 'equal' | 'delete' | 'insert'
interface Opcode { tag: Tag; i1: number; i2: number; j1: number; j2: number }

/** Line-granularity LCS opcodes (documents are small; O(n*m) is fine). */
function lineOpcodes(a: string[], b: string[]): Opcode[] {
  const n = a.length, m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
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
      last.i2 = i2
      last.j2 = j2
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
      push('delete', i, i + 1, j, j)
      i++
    } else {
      push('insert', i, i, j, j + 1)
      j++
    }
  }
  if (i < n) push('delete', i, n, j, j)
  if (j < m) push('insert', i, i, j, m)
  return ops
}

function sectionAt(baseLines: string[], baseStart: number): string {
  for (let i = Math.min(baseStart, baseLines.length - 1); i >= 0; i--) {
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(baseLines[i])
    if (heading) {
      const title = heading[1].trim()
      return title.length > 48 ? `${title.slice(0, 47)}…` : title
    }
  }
  return ''
}

/**
 * Structured diff. Equal lines are used as surrounding context; every run of
 * adjacent changes becomes one hunk. IDs are base hash + base position (plus
 * an ordinal for multiple insertions at the same position), so editing the
 * document never renames a hunk and its decision survives re-renders.
 */
export function diffHunks(baseContent: string, currentContent: string): DiffHunk[] {
  const base = splitLines(baseContent)
  const current = splitLines(currentContent)
  const baseHash = hashContent(baseContent)
  const hunks: DiffHunk[] = []
  const seenAt = new Map<number, number>()
  let group: Opcode[] = []

  const flush = () => {
    if (group.length === 0) return
    const baseStart = group[0].i1
    const baseEnd = group[group.length - 1].i2
    const currentStart = group[0].j1
    const currentEnd = group[group.length - 1].j2
    const baseLines = base.slice(baseStart, baseEnd)
    const currentLines = current.slice(currentStart, currentEnd)
    const ordinal = seenAt.get(baseStart) ?? 0
    seenAt.set(baseStart, ordinal + 1)
    const oldStart = baseStart + 1
    const newStart = currentStart + 1
    hunks.push({
      id: `h-${baseHash}-${baseStart}-${ordinal}`,
      tag: baseLines.length === 0 ? 'insert' : currentLines.length === 0 ? 'delete' : 'replace',
      baseStart,
      baseEnd,
      currentStart,
      currentEnd,
      baseLines,
      currentLines,
      contextBefore: base.slice(Math.max(0, baseStart - 2), baseStart),
      contextAfter: base.slice(baseEnd, Math.min(base.length, baseEnd + 2)),
      oldStart,
      newStart,
      section: sectionAt(base, baseStart),
      header: `@@ -${oldStart}${baseLines.length === 1 ? '' : `,${baseLines.length}`} +${newStart}${currentLines.length === 1 ? '' : `,${currentLines.length}`} @@`,
      added: currentLines.length,
      removed: baseLines.length,
    })
    group = []
  }

  for (const op of lineOpcodes(base, current)) {
    if (op.tag === 'equal') flush()
    else group.push(op)
  }
  flush()
  return hunks
}

/** Decision for a hunk, defaulting to 'pending'. */
export function decisionFor(decisions: DecisionMap, id: string): ReviewDecision {
  return decisions[id]?.decision ?? 'pending'
}

/**
 * Rebuild the full document from the current text, replacing only the region
 * each hunk owns. Equal regions (including edits the reviewer made outside a
 * hunk) come from the current text, so deciding a hunk never drops other work.
 */
export function rebuildDocument(currentContent: string, hunks: DiffHunk[], decisions: DecisionMap): string {
  const lines = splitLines(currentContent)
  const out: string[] = []
  let cursor = 0
  for (const hunk of hunks) {
    if (hunk.currentStart < cursor) continue // stale hunk after an edit; its region is already covered
    out.push(...lines.slice(cursor, hunk.currentStart))
    const decision = decisionFor(decisions, hunk.id)
    if (decision === 'rejected') {
      out.push(...hunk.baseLines)
    } else if (decision === 'edited') {
      const edited = decisions[hunk.id]?.editedContent
      out.push(...splitLines(edited === undefined ? hunk.currentLines.join('\n') : edited))
    } else {
      // Pending and accepted both keep the suggestion currently on screen.
      out.push(...hunk.currentLines)
    }
    cursor = hunk.currentEnd
  }
  out.push(...lines.slice(cursor))
  return out.join('\n')
}

export function countReview(hunks: DiffHunk[], decisions: DecisionMap): ReviewCounts {
  let added = 0, removed = 0, accepted = 0, rejected = 0, edited = 0
  for (const hunk of hunks) {
    const decision = decisionFor(decisions, hunk.id)
    if (decision === 'rejected') rejected++
    else if (decision === 'accepted') accepted++
    else if (decision === 'edited') edited++
    if (decision === 'pending' || decision === 'edited') {
      added += hunk.added
      removed += hunk.removed
    }
  }
  const decided = accepted + rejected + edited
  return { total: hunks.length, decided, remaining: hunks.length - decided, added, removed, accepted, rejected, edited }
}

/**
 * Reviewed means every hunk was decided *and* the pending AI edit was cleared.
 * A run that merely finished, or a diff with no hunks, is not a review.
 */
export function deriveReviewed(
  hunks: DiffHunk[],
  decisions: DecisionMap,
  pendingEditActive: boolean,
): boolean {
  return hunks.length > 0 && !pendingEditActive && hunks.every((h) => decisionFor(decisions, h.id) !== 'pending')
}

/** Drop decisions for hunks that no longer exist and default new hunks to pending. */
export function reconcileDecisions(hunks: DiffHunk[], decisions: DecisionMap): DecisionMap {
  const next: DecisionMap = {}
  for (const hunk of hunks) {
    const existing = decisions[hunk.id]
    if (existing && (existing.decision !== 'pending' || existing.comment)) next[hunk.id] = existing
  }
  // Orphaned entries are intentionally dropped so an old edit can never
  // resurface when a hunk happens to get the same id in a later review.
  return next
}

export function withDecision(
  decisions: DecisionMap,
  id: string,
  patch: Partial<Omit<HunkDecision, 'id'>>,
): DecisionMap {
  const base: HunkDecision = decisions[id] ?? { id, decision: 'pending' }
  return { ...decisions, [id]: { ...base, ...patch, id } }
}

// ─── Persistence ─────────────────────────────────────────────────────────────
// Only the key material and the decisions are stored. Hunks are recomputed
// from base + current text on load and their ids must match exactly.

export interface PersistedReview {
  version: 1
  key: string
  workspace: string
  filePath: string
  baseHash: string
  hunkIds: string[]
  decisions: DecisionMap
  savedAt: number
}

export type ReviewStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function toPersistedReview(review: ReviewState, savedAt = Date.now()): PersistedReview {
  return {
    version: 1,
    key: review.key,
    workspace: review.workspace,
    filePath: review.filePath,
    baseHash: review.baseHash,
    hunkIds: review.hunks.map((h) => h.id),
    decisions: review.decisions,
    savedAt,
  }
}

export function persistReview(storage: ReviewStorage, review: PersistedReview): void {
  try {
    storage.setItem(review.key, JSON.stringify(review))
  } catch {
    // Storage can be unavailable or full; the in-memory review still works.
  }
}

export function loadPersistedReview(storage: ReviewStorage, key: string): PersistedReview | null {
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<PersistedReview>
    if (
      value.version !== 1 ||
      value.key !== key ||
      typeof value.filePath !== 'string' ||
      typeof value.baseHash !== 'string' ||
      !Array.isArray(value.hunkIds) ||
      !value.hunkIds.every((id) => typeof id === 'string') ||
      typeof value.decisions !== 'object' ||
      value.decisions === null
    ) return null
    return value as PersistedReview
  } catch {
    return null
  }
}

export function clearPersistedReview(storage: ReviewStorage, key: string): void {
  try {
    storage.removeItem(key)
  } catch {
    // ignore
  }
}

/** A saved decision set is only valid for the exact hunk list it was made for. */
export function matchesPersisted(persisted: PersistedReview, hunks: DiffHunk[]): boolean {
  const ids = hunks.map((h) => h.id)
  return persisted.hunkIds.length === ids.length && persisted.hunkIds.every((id, i) => id === ids[i])
}

export function browserReviewStorage(): ReviewStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}
