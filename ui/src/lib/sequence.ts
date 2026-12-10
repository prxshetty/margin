/**
 * Shared sequence diff (LCS, difflib-style opcodes) for paragraphs, lines,
 * and word tokens. Pure and deterministic: on ties, deletion is emitted
 * before insertion, and adjacent delete+insert pairs merge into `replace`.
 * Documents are small; O(n*m) is acceptable (callers trim equal prefixes
 * and suffixes first when sequences can be large).
 */

export type SequenceTag = 'equal' | 'replace' | 'delete' | 'insert'

export interface SequenceOpcode {
  tag: SequenceTag
  i1: number
  i2: number
  j1: number
  j2: number
}

export function diffSequences<T>(a: readonly T[], b: readonly T[]): SequenceOpcode[] {
  const n = a.length
  const m = b.length
  if (n === 0 && m === 0) return []
  if (n === 0) return [{ tag: 'insert', i1: 0, i2: 0, j1: 0, j2: m }]
  if (m === 0) return [{ tag: 'delete', i1: 0, i2: n, j1: 0, j2: 0 }]

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }

  const ops: SequenceOpcode[] = []
  const push = (tag: SequenceTag, i1: number, i2: number, j1: number, j2: number) => {
    const last = ops[ops.length - 1]
    if (last && last.tag === tag && last.i2 === i1 && last.j2 === j1) {
      last.i2 = i2
      last.j2 = j2
    } else {
      ops.push({ tag, i1, i2, j1, j2 })
    }
  }

  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      const i1 = i
      const j1 = j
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

  // Merge adjacent delete+insert pairs into replace (either order).
  const merged: SequenceOpcode[] = []
  for (const op of ops) {
    const last = merged[merged.length - 1]
    if (last && ((last.tag === 'delete' && op.tag === 'insert') || (last.tag === 'insert' && op.tag === 'delete')) && last.i2 === op.i1) {
      last.tag = 'replace'
      last.i2 = Math.max(last.i2, op.i2)
      last.j2 = Math.max(last.j2, op.j2)
    } else {
      merged.push({ ...op })
    }
  }
  return merged
}
