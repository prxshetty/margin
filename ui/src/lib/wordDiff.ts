/**
 * Word-level diff for prose review marks. Tokens preserve everything —
 * words, whitespace, and punctuation are all tokens, never discarded — so
 * a punctuation-only change marks just the punctuation, and whitespace-only
 * changes produce no marks at all.
 */

import { diffSequences } from './sequence'

export type TokenKind = 'word' | 'space' | 'punct'

export interface WordToken {
  text: string
  kind: TokenKind
  /** Char offset of this token in the source string. */
  start: number
}

export interface CharRange {
  start: number
  end: number
}

export interface WordDiff {
  /** Added word/punct ranges over the current text (whitespace excluded). */
  added: CharRange[]
  /** Removed word/punct ranges over the base text (whitespace excluded). */
  removed: CharRange[]
}

function classify(segment: string): TokenKind {
  if (/^\s+$/u.test(segment)) return 'space'
  if (/[\p{L}\p{N}]/u.test(segment)) return 'word'
  return 'punct'
}

const FALLBACK_TOKEN = /\s+|[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu

/** Re-join `well-known` / `don’t` pieces Segmenter split apart. */
function mergeCompoundWords(tokens: WordToken[]): WordToken[] {
  const merged: WordToken[] = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    const next = tokens[i + 1]
    if (
      tok.kind === 'punct' && (tok.text === '-' || tok.text === '’' || tok.text === "'")
      && merged.length > 0 && merged[merged.length - 1].kind === 'word'
      && next?.kind === 'word' && next.start === tok.start + tok.text.length
    ) {
      const prev = merged[merged.length - 1]
      prev.text += tok.text + next.text
      i++ // consumed the following word token
    } else {
      merged.push({ ...tok })
    }
  }
  return merged
}

export function tokenizeWords(text: string): WordToken[] {
  const tokens: WordToken[] = []
  const push = (segment: string, start: number) => {
    if (segment.length === 0) return
    tokens.push({ text: segment, kind: classify(segment), start })
  }

  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  if (SegmenterCtor) {
    try {
      const segmenter = new SegmenterCtor(undefined, { granularity: 'word' })
      for (const part of segmenter.segment(text)) {
        push(part.segment, part.index)
      }
      return mergeCompoundWords(tokens)
    } catch {
      // fall through to regex tokenization
    }
  }

  FALLBACK_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = FALLBACK_TOKEN.exec(text)) !== null) {
    push(match[0], match.index)
    if (match[0].length === 0) FALLBACK_TOKEN.lastIndex++
  }
  return mergeCompoundWords(tokens)
}

function rangesFromOps(
  ops: ReturnType<typeof diffSequences<string>>,
  tokens: WordToken[],
  fromIndex: 'i' | 'j'
): CharRange[] {
  const ranges: CharRange[] = []
  for (const op of ops) {
    const isInsertSide = fromIndex === 'j'
    if (isInsertSide && op.tag !== 'insert' && op.tag !== 'replace') continue
    if (!isInsertSide && op.tag !== 'delete' && op.tag !== 'replace') continue
    const startIdx = isInsertSide ? op.j1 : op.i1
    const endIdx = isInsertSide ? op.j2 : op.i2
    for (let k = startIdx; k < endIdx; k++) {
      const tok = tokens[k]
      if (!tok || tok.kind === 'space') continue
      ranges.push({ start: tok.start, end: tok.start + tok.text.length })
    }
  }
  return ranges
}

/** Merge ranges separated only by whitespace (e.g. two added words). */
function mergeWhitespaceGaps(ranges: CharRange[], text: string): CharRange[] {
  const merged: CharRange[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start >= last.end && /^\s*$/u.test(text.slice(last.end, range.start))) {
      last.end = range.end
    } else {
      merged.push({ ...range })
    }
  }
  return merged
}

export function wordDiff(baseText: string, currentText: string): WordDiff {
  const baseTokens = tokenizeWords(baseText)
  const currentTokens = tokenizeWords(currentText)
  // Whitespace tokens compare equal to each other regardless of length, so
  // reflow never shifts word alignment or produces marks.
  const keyOf = (t: WordToken) => (t.kind === 'space' ? ' ' : t.text)
  const ops = diffSequences(baseTokens.map(keyOf), currentTokens.map(keyOf))
  return {
    added: mergeWhitespaceGaps(rangesFromOps(ops, currentTokens, 'j'), currentText),
    removed: mergeWhitespaceGaps(rangesFromOps(ops, baseTokens, 'i'), baseText),
  }
}
